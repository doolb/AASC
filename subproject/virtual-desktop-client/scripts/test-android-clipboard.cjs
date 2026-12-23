'use strict';
// 真机仅用独立包的私有 ClipData，宿主用临时内存剪贴板。双方都不访问用户剪贴板。
// 插件测试凭据仅由本进程持有，手机只收一次性挑战，桥上不开放其他业务。
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const {once}=require('node:events');
const {WebSocket,WebSocketServer}=require('ws');
const {adb,shell,target,app,until,ensureApp}=require('./test-android-validation.cjs');
const {idle,current,launcher}=require('./test-android-idle.cjs');
const local=cmd=>shell("run-as "+app+" sh -c '"+cmd+"'");
const inbound=new Set(['clipboard.get','clipboard.image.get','clipboard.set','clipboard.subscribe',
  'session.ping','input.release','video.stop','audio.stop']);
module.exports=async function clipboard({first,second,peer,max,exact}){
  assert.equal(target,'192.168.1.6:5555');
  assert.equal(process.env.VD_PHONE_CLIPBOARD,target);
  assert.equal(process.env.VD_IDLE_PHONE,target);
  for(const [key,value] of Object.entries({'ro.kernel.qemu':'0','ro.build.version.sdk':'28','ro.product.cpu.abi':'arm64-v8a',
    'ro.product.model':'SM-N9500','sys.boot_completed':'1'}))
    assert.equal(await shell('getprop',key),value,'真机校验失败 '+key);
  await idle({preflight:true});
  // 已有图片缓存时退出，避免测试替换旧 URI 指向的图片。
  assert.equal(await local('test ! -d cache/vd-clipboard || test -z "$(ls -A cache/vd-clipboard)" || echo busy'),'','独立包已有图片缓存');
  assert.equal(await shell('pidof '+app+' || true'),'');
  assert.equal(await local('test ! -e files/vd-idle-port && echo ok'),'ok');
  const digest=data=>createHash('sha256').update(data).digest('hex');
  const sample=exact(max),allowedHashes=new Set([digest(sample)]);
  // 独立包初始没有剪贴板缓存。只清理本轮已核对来源和摘要的随机 PNG，不触及其他缓存。
  async function releaseImage(){
    assert.equal(await shell('pidof '+app+' || true'),'','独立包仍在运行，保留缓存');
    const folder='cache/vd-clipboard';
    const listing=await local('if test -d '+folder+'; then test ! -L '+folder+' && ls -A '+folder+' || exit 1;fi');
    if(!listing)return;
    for(const file of listing.split(/\r?\n/)){
      assert(/^[0-9a-f]{32}\.png$/.test(file),'测试缓存中出现未知文件，保留');
      const path=folder+'/'+file;
      const guard='test ! -L '+folder+' && test ! -L '+path+' && test -f '+path;
      const sha=(await local(guard+' && sha256sum '+path)).split(' ')[0];
      assert(allowedHashes.has(sha),'图片与测试样本不符，保留');
      await local(guard+' && test "$(sha256sum '+path+' | cut -c1-64)" = '+sha+' && rm '+path);
    }
    assert.equal(await local('ls -A '+folder),'','本轮测试图片未清除');
    console.log('已按私有路径及摘要核销测试图片');
  }
  const server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/session',maxPayload:max+1});
  await once(server,'listening');
  const port=server.address().port,name='tcp:'+port,challenge=randomBytes(16).toString('hex');
  const marker='private-clipboard '+port+' '+challenge,clients=new Set(),text=[],images=[],controls=[];
  const began=performance.now();
  let issue='',count=0,forwarded=false,seeded=false,started=false,source,observer,pid='';
  server.on('connection',phone=>{
    const round=++count;
    let real;
    const fail=stage=>{issue=issue||stage;phone.terminate();};
    phone.on('error',()=>fail('真机连接异常'));
    phone.on('close',()=>{if(real?.readyState===WebSocket.OPEN)real.close();});
    phone.on('message',(body,binary)=>{
      try{
        if(!real){
          if(round>4||binary)return fail('认证格式');
          const message=JSON.parse(body);
          if(message.type!=='session.authenticate'||message.protocol!==2||message.token!==challenge)return fail('认证身份');
          const host=round===2?second:first;
          real=new WebSocket('ws://127.0.0.1:'+host.port+'/session',{perMessageDeflate:false});
          clients.add(real);
          real.on('error',()=>fail('宿主连接异常'));
          real.on('open',()=>real.send(JSON.stringify({type:'session.authenticate',protocol:2,token:round===4?host.ticket:host.management})));
          real.on('close',()=>{if(phone.readyState===WebSocket.OPEN)phone.close();});
          real.on('message',(data,isBinary)=>{
            if(phone.readyState!==WebSocket.OPEN)return;
            try{
              if(!isBinary){
                const response=JSON.parse(data);
                if(response.type==='session.ready'){
                  if(Boolean(response.clipboardImage)!==(round!==4))return fail('宿主能力');
                  // 隔离宿主的权限校验仍在真实插件。桥只委派剪贴板，不能用于其他操作。
                  const allowed=round!==4;
                  phone.send(JSON.stringify({type:'session.ready',protocol:2,clipboard:allowed,clipboardImage:allowed,input:false,video:false}));
                  return;
                }
              }
              phone.send(data,{binary:isBinary});
            }catch{fail('宿主响应');}
          });
          return;
        }
        if(real.readyState!==WebSocket.OPEN)return fail('早退后转发');
        if(binary){
          if(body[0]!==4||body.length<34||body.length>max+1)return fail('图片类型或长度');
          images.push(round);
          // 只允许首个临时宿主收到本轮样图。换端时出现的回送作为错误计数，绝不传给另一个宿主。
          if(round!==1)return;
          allowedHashes.add(digest(body.subarray(1)));
        }else{
          const message=JSON.parse(body);
          if(!inbound.has(message.type))return fail('非剪贴板操作');
          if(message.type==='clipboard.set'){
            const index=['只在隔离端往返·中文🙂','本轮自动文本'].indexOf(message.data);
            text.push([round,index]);if(round!==1||index<0)return;
          }
          if(message.type==='clipboard.subscribe')controls.push([round,message.enabled]);
        }
        real.send(body,{binary});
      }catch{fail('消息检查');}
    });
  });
  try{
    source=await peer(first);
    source.image(sample);await source.wait('clipboard.image.accepted');
    source.ws.terminate();source=null;
    await idle();
    await adb('reverse','--no-rebind',name,name);forwarded=true;
    await local('mkdir -p files && set -C; umask 077; echo '+marker+' > files/vd-idle-port');seeded=true;
    assert((await current()).includes(launcher),'离开桌面，停止');
    // 启动命令超时时系统仍可能已经创建活动，清理阶段也要关闭这一次独立包。
    started=true;await shell('am start -W --display 0 -n '+app+'/crc6476820796901764d1.UnifiedActivity');
    pid=await shell('pidof '+app);assert(/^\d+$/.test(pid));
    let stage='';
    await until(async()=>{
      await ensureApp();
      const result=await adb('logcat','-d','--pid='+pid,'-s','VDIdle:I');
      const marks=Array.from(result.matchAll(/VDIdle\s*:\s*clip ([a-z]+)/g),m=>m[1]);
      if(marks.length&&marks.at(-1)!==stage){
        stage=marks.at(-1);
        console.log('剪贴板测试阶段',stage);
      }
      const failed=result.match(/failed clipboard (\w+)/);
      if(issue||failed){
        console.log('校验行号',result.match(/clip check (\d+)/)?.[1]??'无','各次图片轮号',images,'文本样本号',text,'开关',controls);
        throw new Error('真机自测中止 '+(issue||failed[1])+'，上一步 '+stage);
      }
      if(stage!=='passed')return false;
      assert(marks.includes('rejected')&&marks.includes('received')&&marks.includes('denied'));
      return true;
    },'未取得剪贴板测试结果',115000);
    console.log('各次图片发送轮号',images,'文本发送轮号和样本号',text);
    assert.equal(count,4);assert.equal(issue,'');
    // 只应在第一个宿主收到一次明确手动回送的图片。切换时两个方向均不可泄漏旧内容。
    assert.deepEqual(images,[1],'重复图片或换端图片');
    assert.deepEqual(text,[[1,0],[1,1]],'重复文本、非文本或换端文本');
    assert.deepEqual(controls,[[1,true],[1,false],[2,true],[2,false],[3,true],[3,false]]);
    // 校验时才连接读回端，避免把等待真机启动期间闲置的控制连接当成数据来源。
    source=await peer(first);observer=await peer(second);
    source.send('clipboard.get',{id:'verify'});
    assert.equal((await source.wait('clipboard.text')).data,'本轮自动文本');
    source.send('clipboard.image.get',{id:'image'});
    const info=await source.wait('clipboard.image');
    const image=await until(()=>source.received.find(Buffer.isBuffer),'缺手动回送的图片');
    assert.equal(info.size,image.length-1);assert.equal(image[0],4);
    assert.equal(image.readUInt32BE(17),1);assert.equal(image.readUInt32BE(21),1);
    observer.send('clipboard.get',{id:'other'});
    assert.equal((await observer.wait('clipboard.text')).data,'初始剪贴板');
    observer.send('clipboard.image.get',{id:'empty'});
    assert.equal((await observer.wait('clipboard.image')).size||0,0);
    console.log('ADB 真机私有 ClipData、原生中文、8 MiB PNG、重选开关、拒绝和换端隔离通过，手动回送 B',info.size,
      '耗时 ms',Math.round(performance.now()-began));
  }finally{
    try{
      if(started&&(!pid||await shell('pidof '+app+' || true')===pid))await shell('am force-stop '+app);
      if(seeded)await local('if test -f files/vd-idle-port && grep -Fqx "'+marker+'" files/vd-idle-port;then rm files/vd-idle-port;fi');
      if(started)await releaseImage();
    }finally{
      source?.ws.terminate();observer?.ws.terminate();
      for(const socket of server.clients)socket.terminate();
      for(const socket of clients)socket.terminate();
      await new Promise(resolve=>server.close(resolve));
      if(forwarded)await adb('reverse','--remove',name);
      if(started)console.log('已移除本次测试端口，回到原桌面 '+(await current()).includes(launcher));
    }
  }
};
