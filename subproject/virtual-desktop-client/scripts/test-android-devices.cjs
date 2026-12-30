'use strict';

// 仅向临时插件委派快捷目录的读取和顺序保存。宿主凭据留在内存，手机仅收到本次一次性随机串。
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const fs=require('node:fs/promises');
const {setTimeout:delay}=require('node:timers/promises');
const {WebSocket,WebSocketServer}=require('ws');
const {withFixture}=require('./test-files.cjs');
const {adb,target,app,shell,until}=require('./test-android-validation.cjs');
const {idle,current,launcher}=require('./test-android-idle.cjs');
const local=cmd=>shell("run-as "+app+" sh -c '"+cmd+"'");
const state=()=>local('for p in files/devices.json shared_prefs/devices.xml;do if test -f "$p";then sha256sum "$p";else echo none;fi;done');

async function devices(host){
  assert.equal(target,'192.168.1.6:5555');
  await idle({preflight:true});
  assert.equal(await local('test ! -e files/vd-card-test.json && echo clean'),'clean');
  const before=await state(),key=randomBytes(16).toString('hex');
  const servers=[],peers=[],forwards=[],sessions=[0,0],received=[],probes=[0,0];
  let marker='',pid='',started=false,seeded=false,problem=false;
  async function busy(){
    // 在同一回环测试宿主新增一个独立的占用者，只完成认证，禁止任何系统操作。
    const owner=new WebSocket('ws://127.0.0.1:'+host.port+'/session');peers.push(owner);
    owner.on('error',()=>{problem=true;});
    const ready=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('等待占用者超时')),4000);
      owner.on('message',data=>{
        try{if(JSON.parse(data).type==='session.ready'){clearTimeout(timer);resolve();}}
        catch(error){clearTimeout(timer);reject(error);}
      });
    });
    owner.on('open',()=>owner.send(JSON.stringify({type:'session.authenticate',protocol:2,token:host.management})));
    await ready;
  }
  async function listen(index){
    const server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/session',maxPayload:65536,
      verifyClient:()=>index===0||++probes[1]>2});
    servers.push(server);
    await once(server,'listening');
    server.on('connection',phone=>{
      let real=null,verified=false;
      const fail=()=>{problem=true;phone.terminate();};
      phone.on('error',fail);
      phone.on('close',()=>{
        if(!verified&&index===0)probes[0]++;
        if(real?.readyState===WebSocket.OPEN)real.close();
      });
      phone.on('message',async(data,binary)=>{
        try{
          if(binary)return fail();
          const msg=JSON.parse(data);
          if(!verified){
            if(msg.type!=='session.authenticate'||msg.token!==key||msg.protocol!==2)return fail();
            verified=true;sessions[index]++;
            if(index===1){
              phone.send(JSON.stringify({type:'session.ready',protocol:2,input:false,video:false,clipboard:false}));
              return;
            }
            real=new WebSocket('ws://127.0.0.1:'+host.port+'/session');peers.push(real);
            real.on('error',fail);
            real.on('close',()=>{if(phone.readyState===WebSocket.OPEN)phone.close();});
            real.on('open',()=>real.send(JSON.stringify({type:'session.authenticate',protocol:2,token:host.quick})));
            real.on('message',(reply,blob)=>{
              try{
                const parsed=JSON.parse(reply);
                if(blob||parsed.type==='session.ready'&&(parsed.clipboard||parsed.input))return fail();
                if(phone.readyState===WebSocket.OPEN)phone.send(reply,{binary:false});
              }catch{fail();}
            });
            return;
          }
          if(['session.ping','input.release','audio.stop','video.stop'].includes(msg.type)){
            if(msg.type==='session.ping')phone.send(JSON.stringify({type:'session.pong',id:msg.id}));
            return;
          }
          if(!real||msg.scope!=='access.shortcuts'||!['config.set','shortcut.list'].includes(msg.type))return fail();
          if(msg.type==='config.set')assert.deepEqual(JSON.parse(msg.data),['desk','test']);
          if(msg.type==='shortcut.list'&&sessions[0]===2)await busy();
          received.push(msg.type);real.send(data,{binary:false});
        }catch{fail();}
      });
    });
    const port=server.address().port,name='tcp:'+port;
    await adb('reverse','--no-rebind',name,name);forwards.push(name);
    return port;
  }
  try{
    const first=await listen(0),second=await listen(1);
    await idle();
    marker='cards '+first+' '+second+' '+key;
    await local('set -C; mkdir -p files && test ! -e files/vd-card-test.json && echo '+marker+' > files/vd-idle-port');
    seeded=true;
    assert((await current()).includes(launcher));
    const start=performance.now();
    started=true;await shell('am start -W --display 0 -n '+app+'/crc6476820796901764d1.UnifiedActivity');
    pid=await shell('pidof '+app);assert(/^\d+$/.test(pid));
    const stages=await until(async()=>{
      const log=await adb('logcat','-d','--pid='+pid,'-s','VDIdle:I');
      const phases=Array.from(log.matchAll(/cards ([a-z]+)\b/g),m=>m[1]);
      const failure=log.match(/failed cards (\w+)/);
      if(problem||failure)throw new Error('卡片测试停止 '+(failure?.[1]||'桥接拒绝')+'，最近阶段 '+phases.slice(-3).join(' ')+'，会话 '+sessions.join('/')+'，目录请求 '+received.join('/'));
      if(!phases.includes('passed'))return false;
      assert(log.includes('workspace orientation passed'),'缺少工作台横竖屏与连接保持验证');
      return phases;
    },'未收到卡片完成状态',42000);
    assert.deepEqual(stages,['tabs','stored','groups','connected','sorted','discard','reconnected','busy','legacy','passed']);
    assert.deepEqual(sessions,[2,1]);assert.deepEqual(probes,[1,4]);
    assert.deepEqual(received,['config.set','shortcut.list','shortcut.list']);
    assert.equal(await fs.stat(host.actions).then(s=>s.size,e=>{if(e.code==='ENOENT')return 0;throw e;}),0);
    assert.equal(await local('test ! -e files/vd-card-test.json && echo clean'),'clean');
    assert.equal(await state(),before);
    console.log('设备和转发两个页签、同端点保留账号、切换地址清空凭据、转发表单保留、横竖屏布局、断开返回、重复刷新、筛选和旧插件通过');
    console.log('真实插件快捷搜索、重排、移除、取消和放弃、重连、占用通过，无启动或唤醒，耗时 ms',Math.round(performance.now()-start));
  }finally{
    try{
      if(started&&(!pid||await shell('pidof '+app+' || true')===pid))await shell('am force-stop '+app);
      if(seeded&&!await shell('pidof '+app+' || true')){
        await local('if test -f files/vd-idle-port && grep -Fqx "'+marker+'" files/vd-idle-port;then rm files/vd-idle-port;fi');
      }
    }finally{
      for(const socket of peers)socket.terminate();
      for(const server of servers){
        for(const phone of server.clients)phone.terminate();
        await new Promise(resolve=>server.close(resolve));
      }
      for(const name of forwards)await adb('reverse','--remove',name);
      await delay(450);
      assert.equal(await state(),before);
      assert((await current()).includes(launcher));
      console.log('原设备库和配置保持不变，测试端口已关闭，已回桌面');
    }
  }
}
withFixture(devices).catch(error=>{
  console.error(error.name,error.message.split('\n')[0].replace(/[A-Za-z0-9._-]{24,}/g,'[隐藏]').slice(0,125));
  process.exitCode=1;
});
