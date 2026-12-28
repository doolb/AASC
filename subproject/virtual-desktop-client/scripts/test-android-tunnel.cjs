'use strict';

// 由 Relay 的 test:android:original 提供本轮临时身份和隔离网络工具，测试包不接受 Intent 传来的目标地址。
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const net=require('node:net');
const path=require('node:path');
const {once}=require('node:events');
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {adb,shell,app,ensureApp,until,target}=require('./test-android-validation.cjs');
const {idle,current,launcher}=require('./test-android-idle.cjs');
const [directory,assembly,worker]=process.argv.slice(3);
const lab=path.resolve(__dirname,'../../virtual-desktop-relay/scripts/phone-lab.py');
const marker='files/vd-idle-port';
const route=process.env.VD_PHONE_TURN||'';
const modes=new Map([['',['direct','reverse']],['udp',['reverse','relay','restored']],['tcp',['fallback']]]);
const local=cmd=>shell("run-as "+app+" sh -c '"+cmd+"'");
const file=name=>path.join(directory,name);
const pin=name=>crypto.createHash('sha256').update(new crypto.X509Certificate(fs.readFileSync(file(name+'.crt'))).raw).digest();
const exists=name=>fs.existsSync(file(name));

async function testPhone(alive){
  await idle();
  const header=Buffer.alloc(74),identity=fs.readFileSync(file('allowed.pfx'));
  const values=fs.readFileSync(file('ports'),'ascii').split(' ').map(Number);
  assert(values.length===3&&values.every(v=>Number.isInteger(v)&&v>=1024&&v<=65535));
  values.forEach((v,i)=>header.writeUInt16LE(v,2*i));
  pin('server').copy(header,6);pin('host').copy(header,38);header.writeUInt32LE(identity.length,70);
  const proof=crypto.randomBytes(16).toString('hex');
  let sent=false,name,seeded=false,started=false,pid='',line='';
  const server=net.createServer(socket=>{
    socket.on('error',()=>{});socket.setTimeout(4500,()=>socket.destroy());
    let data=Buffer.alloc(0);
    socket.on('data',chunk=>{
      if(sent||data.length+chunk.length>32){socket.destroy();return;}
      data=Buffer.concat([data,chunk]);
      if(data.length<32)return;
      if(!crypto.timingSafeEqual(data,Buffer.from(proof))){socket.destroy();return;}
      sent=true;socket.write(header);socket.end(identity);
    });
  });
  server.maxConnections=3;
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const port=server.address().port;
    await adb('reverse','--no-rebind','tcp:'+port,'tcp:'+port);name='tcp:'+port;
    line=port+' '+(route?'turn'+route:'tunnel')+' '+proof;
    await local('set -C; mkdir -p files && echo '+line+' > '+marker);seeded=true;
    assert((await current()).includes(launcher),'未停在桌面');
    assert(alive(),'隔离环境退出');
    await shell('am start -W --display 0 -n '+app+'/crc6476820796901764d1.UnifiedActivity');started=true;
    await delay(800);await ensureApp();
    pid=await shell('pidof '+app);assert(/^\d+$/.test(pid));
    let shown=0;
    const logs=await until(async()=>{
      const text=await adb('logcat','-d','--pid='+pid,'-s','VDIdle:I');
      const stages=Array.from(text.matchAll(/VDIdle\s*:\s*(tunnel (?:[\w \u4e00-\u9fff·]+)|failed tunnel \w+)/g),m=>m[1]);
      for(const value of stages.slice(shown))console.log(value);
      shown=stages.length;
      if(stages.some(value=>value.startsWith('failed')))throw new Error('手机聚合验收未通过');
      assert(alive(),'测试环境已结束');await ensureApp();
      return stages.includes('tunnel passed')&&stages;
    },'真机未完成五通道验收',96000);
    assert(sent&&logs.includes('tunnel rejected')&&modes.get(route).every((_,i)=>exists('echo'+(i+1))));
    for(const round of modes.get(route)){
      const found=logs.filter(value=>value.startsWith('tunnel '+round+' '));
      assert.equal(found.length,1);
      const [connect,elapsed,bytes]=found[0].split(' ').slice(2).map(Number);
      assert(connect>0&&elapsed>=connect&&bytes===131076);
    }
    console.log('真机错误指纹拒绝，以下路径分别完成 UDP 发现、hello、四路 TCP 及半关闭',modes.get(route));
  }finally{
    identity.fill(0);server.close();
    try{
      if(started&&(!pid||await shell('pidof '+app+' || true')===pid))await shell('am force-stop '+app);
      if(seeded&&!await shell('pidof '+app+' || true')){
        await local('if test -f '+marker+' && grep -Fqx "'+line+'" '+marker+'; then rm '+marker+'; fi');
      }
    }finally{
      if(name)await adb('reverse','--remove',name);
      await delay(450);
      console.log('已回原桌面 '+(await current()).includes(launcher));
    }
  }
}

async function run(){
  const checking=target==='--check';
  assert(modes.has(route),'中转模式无效');
  if(!checking){
    assert.equal(target,'192.168.1.6:5555');assert.equal(process.env.VD_IDLE_PHONE,target);
    await idle({preflight:true});
  }
  assert(path.basename(directory).startsWith('aasc-original-tls-test-'));
  assert((fs.statSync(directory).mode&0o077)===0&&fs.existsSync(assembly)&&fs.existsSync(worker));
  const id=name=>pin(name).toString('hex');
  const host=id('host'),controller=id('allowed');
  fs.writeFileSync(file('relay-state.json'),JSON.stringify({
    version:5,devices:[{id:host,owner:'turn-lab',name:'host',role:'host'},{id:controller,owner:'turn-lab',name:'controller',role:'controller'}],
    grants:[{host,controller,access:'original.control'}]
  }),{mode:0o600,flag:'wx'});
  if(route){
    fs.writeFileSync(file('turn-mode'),route,{flag:'wx',mode:0o600});
    fs.writeFileSync(file('turn.key'),crypto.randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});
  }
  const child=spawn('python3',[lab,checking?'check':'phone',directory,assembly,worker,id('denied')],{stdio:'inherit'});
  const alive=()=>child.exitCode===null&&child.signalCode===null;
  const exit=once(child,'exit');
  const shutdown=()=>{if(alive())child.kill('SIGKILL');};
  process.once('exit',shutdown);
  try{
    await until(async()=>{
      if(!alive())throw new Error('隔离环境提前结束');
      return exists('ready')&&exists('bridged');
    },'未启动隔离目录或网关',39000);
    if(checking)console.log('独立网络空间、临时证书、设备目录、插件网关与反向代理就绪，未连接手机');
    else await testPhone(alive);
    fs.writeFileSync(file('complete'),'ok',{flag:'wx'});
    const [code]=await exit;
    assert.equal(code,0,'隔离环境校验或回收失败');
  }finally{
    shutdown();await exit;process.off('exit',shutdown);
  }
}
run().catch(error=>{
  // 系统错误可能含命令和一次性挑战。仅显示短的中文阶段，避免将命令及参数写入日志。
  console.error('隔离聚合未完成',error.name,/^[\u4e00-\u9fff、 ]{2,58}$/.test(error.message)?error.message:'请核对上一步');
  process.exitCode=1;
});
