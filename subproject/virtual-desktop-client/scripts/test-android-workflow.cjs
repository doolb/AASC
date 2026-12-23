'use strict';
// 在开发机创建两个只监听回环的临时服务。授权票据只由内存桥发给同一进程启动的假驱动宿主。
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {promisify}=require('node:util');
const execute=promisify(require('node:child_process').execFile);
const {once}=require('node:events');
const {randomBytes}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {WebSocket,WebSocketServer}=require('ws');
const {withFixture}=require('./test-files.cjs');
const {adb,target,app,shell}=require('./test-android-validation.cjs');
const {idle,run}=require('./test-android-idle.cjs');
async function workflow(host){
  assert.equal(target,'192.168.1.6:5555');assert.equal(process.env.VD_IDLE_PHONE,target);
  await idle({preflight:true});
  const data=Buffer.alloc(1048576);for(let i=0;i<data.length;i++)data[i]=i%251;
  const outbox=path.join(path.dirname(host.displayInbox),'outbox');
  await fs.mkdir(outbox,{recursive:true});await fs.writeFile(path.join(outbox,'loopback.bin'),data,{flag:'wx'});
  // 只生成本轮合成测试源。宿主通过授权目录发送，手机从私有提供器多选后原样传回。
  const downloads=['loopback.bin','photo.png','clip.mp4','empty.txt'];
  await execute('ffmpeg',['-nostdin','-v','error','-n','-f','lavfi','-i','testsrc2=size=320x180:rate=8',
    '-frames:v','1','-threads','1',path.join(outbox,'photo.png'),
    '-frames:v','12','-threads','1','-an','-c:v','mpeg4',path.join(outbox,'clip.mp4')],{timeout:30000});
  await fs.writeFile(path.join(outbox,'empty.txt'),'',{flag:'wx'});
  const originals=await Promise.all(downloads.map(name=>fs.readFile(path.join(outbox,name))));
  assert.equal(originals[1].toString('hex',0,8),'89504e470d0a1a0a');
  assert.equal(originals[2].toString('ascii',4,8),'ftyp');
  const server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/session',maxPayload:2*1024*1024});
  await once(server,'listening');
  const port=server.address().port,name='tcp:'+port,challenge=randomBytes(16).toString('hex');
  const seen=[],faults=[],sessions=new Set();
  const staging=path.join(path.dirname(host.displayInbox),'staging');
  let admitted=0,trial=0,interrupted=false,forwarded=false,problem=false;
  async function cleared(){
    for(let i=0;i<60;i++){
      if(!(await fs.readdir(staging)).length)return;
      await delay(50);
    }
    throw new Error('上一轮临时文件未清完');
  }
  const digest=()=>shell('run-as '+app+' sh -c "if test -f files/mapping-library.json; then sha256sum files/mapping-library.json; else echo none; fi"');
  const before=await digest();
  server.on('connection',phone=>{
    // 每次接入保有独立对端，旧回调不能引用后来重连的套接字。
    let real;
    const abort=(stage='处理')=>{
      problem=true;
      console.log('本地转发中止，阶段',typeof stage==='string'?stage:'连接异常','轮次',phone.round||0,'传输尝试',trial);
      phone.terminate();
    };
    phone.on('error',abort);
    phone.on('close',()=>{if(phone.verified&&real?.readyState===WebSocket.OPEN)real.close();});
    phone.on('message',(bytes,binary)=>{
      try{
        if(binary)return abort();
        const message=JSON.parse(bytes);
        if(!phone.verified){
          if(message.type!=='session.authenticate'||message.token!==challenge||message.protocol!==2||
            admitted>=2||admitted===1&&!interrupted)return abort();
          phone.verified=true;phone.round=++admitted;
          real=new WebSocket('ws://127.0.0.1:'+host.port+'/session');
          sessions.add(real);
          real.on('open',async()=>{
            try{
              if(phone.round===2){
                await cleared();
                assert(!(await fs.readdir(host.displayInbox)).includes('recovery.bin'));
              }
              if(phone.readyState!==WebSocket.OPEN||real.readyState!==WebSocket.OPEN)return abort();
              real.send(JSON.stringify({type:'session.authenticate',protocol:2,token:host.display}));
            }catch{abort();}
          });
          real.on('error',abort);
          real.on('close',()=>{if(phone.readyState===WebSocket.OPEN)phone.close();});
          real.on('message',async(data,isBinary)=>{
            try{
              if(isBinary)return abort();
              const response=JSON.parse(data);
              // 给上传留出可复现的暂停窗口；不更改应答或模拟哈希。
              if(seen.at(-1)==='file.write')await delay(60);
              if(phone.readyState===WebSocket.OPEN)phone.send(data,{binary:false});
            }catch{abort();}
          });
          return;
        }
        if(!phone.verified||!['file.','monitor.session.','session.ping','input.release','audio.stop','video.stop'].some(p=>message.type.startsWith(p)))return abort();
        seen.push(message.type);
        if(real.readyState!==WebSocket.OPEN){
          const kind=['input.release','video.stop','audio.stop','file.cancel','session.ping'].includes(message.type)?message.type:'其他';
          console.log('转发已关闭时到达的消息',kind,'轮次',phone.round,'宿主连接状态',real.readyState);
          return abort('已关闭');
        }
        // 只干预测试源 recovery.bin 的三次指定操作。每次真实首块已确认，重新认证后完整传送。
        if(message.type==='file.put'&&message.fileName==='recovery.bin'){
          trial++;
          if((trial===4)!==(phone.round===2))return abort();
        }
        const second=message.type==='file.write'&&message.fileOffset===65536;
        const fail=code=>{
          faults.push(code);
          phone.send(JSON.stringify({type:'file.error',id:message.id,error:code}));
        };
        if(trial===1&&second)return fail('file_space');
        if(trial===2&&message.type==='file.resume')return fail('file_missing');
        if(trial===3&&second){
          interrupted=true;faults.push('close');real.close();phone.close();return;
        }
        real.send(bytes,{binary:false});
      }catch{abort();}
    });
  });
  try{
    await adb('reverse','--no-rebind',name,name);forwarded=true;
    await run(0,{port,challenge});
    assert.equal(admitted,2,'接入次数不符');assert.equal(trial,4,'重试申请次数不符');
    assert.equal(problem,false,'转发出现额外异常');
    assert.deepEqual(faults,['file_space','file_missing','close']);await cleared();
    assert((await fs.readFile(path.join(host.displayInbox,'recovery.bin'))).equals(data),'重传内容不一致');
    const order=['file.put','file.write','file.pause','monitor.session.add','monitor.session.mode','monitor.session.end','file.resume','file.finish','file.get'];
    let index=-1;for(const type of order){index=seen.indexOf(type,index+1);assert(index>=0,'未确认事件 '+type);}
    assert((await fs.readFile(path.join(host.displayInbox,'device-test.bin'))).equals(data),'首个上传内容不一致');
    const sent=await fs.readdir(host.displayInbox);
    assert.deepEqual(sent.sort(),[...downloads,'device-test.bin','recovery.bin'].sort());
    for(const [index,filename] of downloads.entries()){
      assert((await fs.readFile(path.join(host.displayInbox,filename))).equals(originals[index]),'第 '+index+' 项内容不一致');
    }
    assert.equal(seen.filter(t=>t==='file.pause').length,4);
    assert.equal(seen.filter(t=>t==='file.resume').length,3);
    assert.equal(seen.filter(t=>t==='file.cancel').length,3);
    console.log('确认首块后空间不足、暂停后续传失效、确认首块后断线、重连并重选上传通过，暂存已清空');
    assert.equal(await digest(),before);
    console.log('四份文档双向字节比对通过，取消项和失效文档均未保存，总计',originals.reduce((n,b)=>n+b.length,0),'B');
    console.log('真机映射库保持原样，隔离插件暂停、临时屏、恢复、双向 1 MiB 字节校验及私有缓存回收通过');
  }finally{
    if(forwarded)await adb('reverse','--remove',name);
    for(const socket of server.clients)socket.terminate();
    for(const socket of sessions)socket.terminate();
    await new Promise(resolve=>server.close(resolve));
  }
}
withFixture(workflow).catch(error=>{
  console.error('真机联验停止',error.name,error.message.split('\n')[0].replace(/[A-Za-z0-9._-]{24,}/g,'[已隐藏]').slice(0,130));process.exitCode=1;
});
