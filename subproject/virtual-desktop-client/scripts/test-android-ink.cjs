'use strict';

// 只和临时插件交换批注。测试手机能取得的只有一次性挑战，不能取得插件票据或借此控制真实桌面。
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {WebSocket}=require('ws');
const {withFixture}=require('./test-files.cjs');
const {test}=require('./test-annotations.cjs');
const {idle,run}=require('./test-android-idle.cjs');
const {target,until}=require('./test-android-validation.cjs');
const allowed=new Set(['annotation.join','annotation.stroke','annotation.clear','annotation.leave']);

async function testPhone(host){
  assert.equal(target,'192.168.1.6:5555');assert.equal(process.env.VD_IDLE_PHONE,target);
  await idle({preflight:true});
  await test(host,async(code,exchange)=>{
    const challenge=randomBytes(16).toString('hex');
    let owner,real,ready=false,problem=false,stopped=false,strokes=0;
    const phases=[];
    const receive=(phone,message,send,reply)=>{
      const abort=()=>{problem=true;phone.terminate();return true;};
      try{
        if(!owner){
          if(message.type!=='session.authenticate'||message.token!==challenge||message.protocol!==2)return abort();
          owner=phone;
          real=new WebSocket('ws://127.0.0.1:'+host.port+'/session',{maxPayload:65536});
          real.on('open',()=>real.send(JSON.stringify({type:'session.authenticate',protocol:2,token:host.ink})));
          real.on('error',abort);
          real.on('message',(data,binary)=>{
            try{
              if(binary)return abort();
              const response=JSON.parse(data);
              if(response.type==='session.ready'&&!ready&&response.annotations===true){
                ready=true;reply('session.ready',{protocol:2,audio:true,video:true,input:true,annotations:true});return;
              }
              if(response.type.startsWith('annotation.')||response.type==='operation.error'){
                phases.push('←'+response.type);send(data.toString());
              }
            }catch{abort();}
          });
          return true;
        }
        if(phone!==owner||!ready||message.type==='session.authenticate')return abort();
        // 音画、回环输入与心跳留在合成测试源。只接受当前组码，真实插件仍逐条进行成员权限校验。
        if(!message.type.startsWith('annotation.'))return false;
        if(!allowed.has(message.type)||real.readyState!==WebSocket.OPEN)return abort();
        if(message.type==='annotation.join'&&message.inkRoom!==code)return abort();
        if(message.type==='annotation.stroke')strokes++;
        phases.push('→'+message.type);real.send(JSON.stringify(message));return true;
      }catch{return abort();}
    };
    try{
      // 任一侧报错仍须等待手机清理完毕，避免浏览器或插件结束过早导致设备停留在前台。
      const observe=async()=>{
        await until(()=>strokes>=2||stopped||problem,'未收到手机的有效笔迹',60000);
        assert(!problem&&strokes===2);
        await exchange();
      };
      const results=await Promise.allSettled([run(0,null,{challenge,code,receive}).finally(()=>{stopped=true;}),observe()]);
      if(results.some(r=>r.status==='rejected')){
        console.log('仅批注消息类型与失败阶段',phases.join(' '),results.map(r=>r.reason?.name||'完成'));
        throw results.find(r=>r.status==='rejected').reason;
      }
      assert(ready&&!problem&&strokes===2);
    }finally{real?.terminate();}
  });
}
withFixture(testPhone).catch(error=>{
  console.error(error.name,error.message.split('\n')[0].replace(/vda1\.[\w-]+|\b[A-F0-9]{12,}\b/gi,'[已隐藏]').slice(0,180));
  process.exitCode=1;
});
