'use strict';
// 真机只作申请端。通过 ADB 新建独占转发，只把一次性标识换成本次临时回环插件的协助票据。
// 临时插件进程、Chromium 管理页及接收范围均在开发机内，不显示票据或转发真实输入、文件与媒体。
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {WebSocket,WebSocketServer}=require('ws');
const {withFixture}=require('./test-files.cjs');
const {check}=require('./test-assistance.cjs');
const {adb,target,app,shell,until}=require('./test-android-validation.cjs');
const {idle,current,launcher}=require('./test-android-idle.cjs');
const local=cmd=>shell("run-as "+app+" sh -c '"+cmd+"'");
const state=()=>local('for p in files/devices.json shared_prefs/devices.xml;do if test -f "$p";then sha256sum "$p";else echo none;fi;done');

async function exercise(host,{owner,text,click,empty}){
  const before=await state(),key=randomBytes(16).toString('hex');
  const peers=[],waiting=[],results=[],held=new Set(),pending=new Map();
  const closing=[],releases=new Set(['input.release','video.stop','audio.stop']);
  let count=0,authorized=0,problem='',pid='',started=false,forwarded=false,seeded=false;
  const service=new WebSocketServer({host:'127.0.0.1',port:0,path:'/session',maxPayload:65536,
    verifyClient:(info,accept)=>{
      if(++count!==1){accept(count<=7);return;}
      // 首轮只接 TCP，不作协议升级，下一轮只认证不应答，再进入正常插件。
      const socket=info.req.socket;held.add(socket);socket.once('close',()=>held.delete(socket));
    }});
  await once(service,'listening');
  const port=service.address().port,name='tcp:'+port,marker='assist '+port+' '+key;
  service.on('connection',phone=>{
    const round=count;
    let real=null,verified=false,approved=false;
    const fail=reason=>{problem||=round+'-'+reason;phone.terminate();};
    phone.on('error',()=>fail('phone'));
    phone.on('close',()=>{if(real?.readyState===WebSocket.OPEN)real.close();});
    phone.on('message',async(raw,binary)=>{
      try{
        if(binary)return fail('binary');
        const msg=JSON.parse(raw);
        if(verified){
          if(!approved&&msg.type!=='assist.wait')return fail('early');
          if(!['assist.wait','session.ping'].includes(msg.type)&&!releases.has(msg.type))return fail('scope');
          if(msg.type==='assist.wait'){
            if(approved||!pending.has(round)||msg.id!==pending.get(round))return fail('poll');
            waiting.push(round);
          }
          // 两段 WebSocket 分开关闭。已批准的连接可能在手机收到关闭前归还输入，绝不能向下一轮转发。
          if(real?.readyState!==WebSocket.OPEN){
            const state=real?.readyState;
            if(round!==6||!approved||!releases.has(msg.type)||![WebSocket.CLOSING,WebSocket.CLOSED].includes(state))
              return fail('unexpected-'+msg.type+'-'+state);
            closing.push([round,msg.type,state]);return;
          }
          real.send(raw,{binary:false});return;
        }
        if(msg.type!=='session.authenticate'||msg.protocol!==2||msg.token!==key)return fail('identity');
        verified=true;
        if(round===2)return;
        // 本地撤回后让上一轮插件真正处理关闭，不能靠页面消失判断已经回收。
        const prior=peers.at(-1);
        if(prior)await until(()=>prior.readyState===WebSocket.CLOSED,'上次申请未释放',4000);
        if(phone.readyState!==WebSocket.OPEN)return fail('closed');
        real=new WebSocket('ws://127.0.0.1:'+host.port+'/session');peers.push(real);
        real.on('open',()=>real.send(JSON.stringify({type:'session.authenticate',protocol:2,token:host.assistance})));
        real.on('error',()=>fail('host'));
        real.on('close',()=>{if(phone.readyState===WebSocket.OPEN)phone.close();});
        real.on('message',(data,isBinary)=>{
          try{
            if(phone.readyState!==WebSocket.OPEN)return;
            if(isBinary)return fail('media');
            const reply=JSON.parse(data);
            if(reply.type==='session.pending'){
              if(!/^[0-9a-f]{32}$/.test(reply.id)||pending.has(round)&&pending.get(round)!==reply.id)return fail('request');
              pending.set(round,reply.id);
            }
            if(reply.type==='session.error')results.push([round,reply.error]);
            if(reply.type==='session.ready'){
              if(round!==6||approved||!reply.assisted||reply.controllerCount!==1)return fail('grant');
              approved=true;authorized++;
            }
            phone.send(data,{binary:false});
          }catch{fail('response');}
        });
      }catch{fail('bridge');}
    });
  });
  // 接待页按心跳更新。前次取消的按钮可能仍在 DOM 内，只对当前回执里的编号执行一次操作。
  const decide=async(round,label)=>{
    const id=pending.get(round);
    assert(id&&new Set(pending.values()).size===pending.size,'申请编号缺失或复用');
    await until(()=>owner.evaluate((prefix,label)=>{
      const list=document.getElementById('assistPending');
      const matching=[...list.children].filter(n=>n.textContent.includes('helper · '+prefix));
      if(matching.length!==1||document.hidden)return false;
      const button=[...matching[0].querySelectorAll('button')].find(b=>b.textContent===label&&!b.disabled);
      if(!button)return false;
      button.click();return true;
    },id.slice(0,8),label),'接待页没有当前申请',5500);
    console.log('接待页已按当前申请编号操作',round,label);
  };
  const wait=async(phase,timeout=12000)=>until(async()=>{
    const lines=await adb('logcat','-d','--pid='+pid,'-s','VDIdle:I');
    const stages=Array.from(lines.matchAll(/\bassist ([a-z]+)\b/g),m=>m[1]);
    const failure=lines.match(/failed assist (\w+)/);
    if(problem||failure)throw new Error('协助检查中止 '+(problem||failure[1])+'，阶段 '+stages.slice(-4).join('/')+'，第 '+count+' 轮，等待 '+waiting.length+' 回执 '+results.map(row=>row[1]).join('/'));
    return stages.includes(phase)&&lines;
  },'未收到本轮 '+phase+' 状态',timeout);
  try{
    await adb('reverse','--no-rebind',name,name);forwarded=true;
    await idle();
    await local('set -C; umask 077; mkdir -p files && echo '+marker+' > files/vd-idle-port');seeded=true;
    assert((await current()).includes(launcher));
    started=true;
    await shell('am start -W --display 0 -n '+app+'/crc6476820796901764d1.UnifiedActivity');
    pid=await shell('pidof '+app);assert(/^\d+$/.test(pid));
    await wait('deny',36000);
    await decide(4,'拒绝');
    await wait('allow',47000);
    await decide(6,'同意本次');
    await wait('approved');await text(owner,'assistAlert','正在共享给 helper');
    await click(owner,'assistStop');await empty(owner,'assistPeers');
    const summary=await wait('passed',18000);
    const times=Array.from(summary.matchAll(/assist (port|auth|wait)ms (\d+)/g),m=>Number(m[2]));
    assert.equal(times.length,3);assert(times[0]>=9550&&times[1]>=7550&&times[2]>=29550);
    assert.equal(count,7);assert.equal(peers.length,5);assert.equal(authorized,1);
    assert.deepEqual([...new Set(waiting)],[3,4,5,6]);
    assert.deepEqual(results,[[4,'assistance_denied'],[5,'assistance_timeout'],[7,'assistance_offline']]);
    assert.equal(problem,'');assert.equal(await state(),before);
    for(const [n,type,state] of closing)console.log('已关闭桥仅计数，不跨轮转发',n,type,state);
    console.log('真机端口、认证、现场确认超时 ms',...times);
    console.log('7 次连接，5 次临时宿主协助，1 次明确批准。取消、拒绝、等待时仅认证与轮询、人数、只读文件、终止和未接待重试通过');
  }finally{
    try{
      if(started&&(!pid||await shell('pidof '+app+' || true')===pid))await shell('am force-stop '+app);
      if(seeded&&!await shell('pidof '+app+' || true')){
        await local('if test -f files/vd-idle-port && grep -Fqx "'+marker+'" files/vd-idle-port;then rm files/vd-idle-port;fi');
      }
    }finally{
      for(const socket of peers)socket.terminate();
      for(const socket of held)socket.destroy();
      for(const socket of service.clients)socket.terminate();
      await new Promise(resolve=>service.close(resolve));
      if(forwarded)await adb('reverse','--remove',name);
      await delay(450);assert.equal(await state(),before);
      assert((await current()).includes(launcher));
      console.log('原设备记录和首选项不变，临时端口已关闭，已回桌面');
    }
  }
}
async function main(){
  assert.equal(target,'192.168.1.6:5555');
  await idle({preflight:true});
  await withFixture(host=>check(host,tools=>exercise(host,tools)));
}
main().catch(error=>{
  console.error(error.name,error.message.split('\n')[0].replace(/[A-Za-z0-9._-]{24,}/g,'[隐藏]').slice(0,134));
  process.exitCode=1;
});
