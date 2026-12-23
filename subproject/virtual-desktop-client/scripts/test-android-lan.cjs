'use strict';
// 仅用于本次明确获准的测试组合。真实主机无需部署，不请求投影、麦克风、剪贴板或任何系统改动。
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {randomBytes,timingSafeEqual}=require('node:crypto');
const {once}=require('node:events');
const {createServer}=require('node:net');
const {createInterface}=require('node:readline');
const {setTimeout:delay}=require('node:timers/promises');
const {adb,shell,app,target,ensureApp,until}=require('./test-android-validation.cjs');
const {playbackOutput,idle,current,launcher,samples,presentationTimes,freshPresentations,screenBoundaryDelay}=require('./test-android-idle.cjs');
const activity=app+'/crc6476820796901764d1.MainActivity',marker='files/vd-lan-probe';
const local=cmd=>shell("run-as "+app+" sh -c '"+cmd+"'");
const host='192.168.1.61';

function windowOpen(until,now,minimum=0){
  const left=until-now;
  return Number.isSafeInteger(until)&&left>minimum&&left<=30*60*1000;
}
// 首帧前中断也消耗一次已获准连接。在首轮已关闭时，只有尚有额度才主动发出重连。
function roundsFor(mode,value){
  if(value===undefined||value==='2')return 2;
  if(value==='1'&&mode==='watch')return 1;
  throw new Error('只接收测试可指定一轮或两轮');
}
async function credential(){
  // 元数据行号会因追加自测变化。只认可已记录的同目标直连探针，候选不唯一直接停止。
  const text=await fs.readFile(new URL('../docs/self-test.md','file://'+__filename),'utf8');
  const values=new Set(Array.from(text.matchAll(/--direct-test\s+192\.168\.1\.61\s+([A-Za-z0-9._@-]{1,64})\s+/g),x=>x[1]));
  if(values.size!==1)throw new Error('无法唯一确认现有直连测试账号');
  return values.values().next().value;
}
function parseResult(line,n,allowed){
  const match=line.match(/^result ([12]) (video\/(?:avc|hevc|av01)) (\d+) (\d+) (\d+) (?:(\d+) )?(\d+) (\d+) ([01])(?: tcp (na|\d+) (\d+) (\d+)(?: route ([a-z]+))?)? ([02])$/);
  if(!match||Number(match[1])!==n)throw new Error('直连统计无效');
  // 两种历史回执缺少通道或 PCM 接收计数，不能按 0 补齐。内核不支持的 na 也保留为未知。
  const output=playbackOutput(match[13]);
  const values=[...match.slice(3,13),match[14]].map(value=>value==null||value==='na'?null:Number(value));
  assert(values.every(value=>value===null||Number.isSafeInteger(value)));
  const [width,height,frames,received,bytes,head,nonzero,tcpBytes,callbacks,rejected,moves]=values;
  assert(width>0&&height>0&&frames>1&&(received==null||received>=bytes)&&bytes>=0&&head>=0);
  assert(!nonzero||bytes>0);
  if(callbacks!==null){
    assert(received!==null&&callbacks>=rejected);
    assert(received===0||callbacks>rejected);
  }
  assert.equal(moves,allowed?2:0);
  return {round:n,codec:match[2],width,height,frames,tcpBytes,callbacks,rejected,received,bytes,head,nonzero,output,moves};
}
// 只读本轮独立包进程的数字与输出类别快照。没有结果、出现矛盾或重复回执时不猜测。
function stoppedAudio(lines,round){
  const found=Array.from(lines.matchAll(/VDLanTest\s*:\s*stopped ([12]) (na|\d+) (\d+) (\d+) (\d+) (\d+) (na|\d+)(?: route ([a-z]+))?[ \t]*\r?$/gm))
    .filter(match=>Number(match[1])===round);
  if(found.length!==1)return null;
  let output;
  try{output=playbackOutput(found[0][8]);}catch{return null;}
  const values=found[0].slice(2,8).map(value=>value==='na'?null:Number(value));
  if(!values.every(n=>n===null||Number.isSafeInteger(n)))return null;
  const [tcpBytes,callbacks,rejected,received,bytes,head]=values;
  if(rejected>callbacks||bytes>received||(received>0&&callbacks===rejected))return null;
  return {round,tcpBytes,callbacks,rejected,received,bytes,head,output};
}
async function check(){
  const now=Date.now();
  const stopped='I VDLanTest: stopped 1 na 2 1 48 24 na';
  assert.deepEqual(stoppedAudio(stopped,1),{round:1,tcpBytes:null,callbacks:2,rejected:1,received:48,bytes:24,head:null,output:null});
  assert.equal(stoppedAudio(stopped+' route hdmi',1).output,'hdmi');
  assert.equal(stoppedAudio(stopped+' route na',1).output,null);
  assert.equal(stoppedAudio(stopped+' route secret',1),null);
  assert.equal(stoppedAudio(stopped+' route speaker route usb',1),null);
  assert.equal(stoppedAudio(stopped,2),null);
  assert.equal(stoppedAudio(stopped+'\n'+stopped,1),null);
  assert.equal(stoppedAudio(stopped.replace('48','16'),1),null);
  assert.equal(stoppedAudio(stopped+' extra',1),null);
  assert.equal(roundsFor('watch','1'),1);assert.equal(roundsFor('watch'),2);
  assert.throws(()=>roundsFor('watch','3'));assert.throws(()=>roundsFor('motion','1'));
  assert(!windowOpen(now,now)&&!windowOpen(now+1800001,now)&&!windowOpen(NaN,now));
  assert(windowOpen(now+120000,now,110000));
  const sample='result 1 video/avc 1280 800 222 96 64 5 1 2';
  assert.throws(()=>parseResult(sample.replace('96 64','32 64'),1,true));
  assert.equal(parseResult('result 2 video/avc 1280 800 75 0 0 0 0',2,false).received,null);
  const lines='16666667\n0 100 0\n0 900 0\n0 100 0\n0 0 0\n0 9223372036854775807 0\n0 300 0';
  assert.deepEqual(freshPresentations(lines,100),[300,900]);
  assert.deepEqual(freshPresentations(lines,900),[]);
  const power='mScreenOffTimeoutSetting=600000';
  assert.equal(screenBoundaryDelay(power,599000),1800);
  assert.equal(screenBoundaryDelay(power,585000),15800);
  assert.equal(screenBoundaryDelay(power,120000),0);
  assert.equal(screenBoundaryDelay(power,625000),0);
  assert.equal(screenBoundaryDelay('',599000),0);
  assert.equal(parseResult(sample,1,true).moves,2);
  assert.equal(parseResult(sample,1,true).tcpBytes,null);
  const row='result 1 video/avc 1280 800 79 0 0 0 0 tcp 0 0 0 0';
  assert.equal(parseResult(row,1,false).tcpBytes,0);
  assert.equal(parseResult(row,1,false).output,null);
  const routed=output=>sample.slice(0,-1)+'tcp 120 2 0 route '+output+' 2';
  for(const value of ['speaker','earpiece','wired','bluetooth','hdmi','usb','other'])
    assert.equal(parseResult(routed(value),1,true).output,value);
  assert.equal(parseResult(routed('na'),1,true).output,null);
  for(const value of ['id','0','speaker route usb'])assert.throws(()=>parseResult(routed(value),1,true));
  const lost=parseResult(row.replace('tcp 0 0 0','tcp 81 2 2'),1,false);
  assert.equal(lost.tcpBytes,81);assert.equal(lost.callbacks,2);assert.equal(lost.rejected,2);
  assert.equal(parseResult(row.replace('tcp 0','tcp na'),1,false).tcpBytes,null);
  assert.equal(parseResult(sample.slice(0,-1)+'tcp 120 2 0 2',1,true).received,96);
  assert.throws(()=>parseResult(row.replace('tcp 0 0 0','tcp 81 1 2'),1,false));
  assert.throws(()=>parseResult(row.replace('tcp 0','tcp 9007199254740992'),1,false));
  assert.throws(()=>parseResult(sample.slice(0,-1)+'tcp 125 2 2 2',1,true));
  assert.throws(()=>parseResult(sample,1,false));
  assert.throws(()=>parseResult(sample+' extra',1,true));
  assert(await credential());
  console.log('无需设备的时段限制、熄屏临界值、现有账号定位、分轮音频、输出类型与历史回执校验通过');
}
async function run(){
  const mode=process.env.VD_LAN_TEST_MODE,expiry=Number(process.env.VD_LAN_UNTIL);
  const rounds=roundsFor(mode,process.env.VD_LAN_ROUNDS);
  function authorized(minimum=0){
    if(target!=='192.168.1.6:5555'||process.env.VD_LAN_IDLE_HOST!==host||!['watch','motion'].includes(mode)||
       !windowOpen(expiry,Date.now(),minimum))throw new Error('未明确指定近期的空闲宿主、授权模式或足够的有效时段');
  }
  authorized(115000);
  const account=await credential();
  await idle({preflight:true});
  assert.equal(await local('test ! -e '+marker+' && echo fresh'),'fresh');
  const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=server.address().port,name='tcp:'+port,nonce=randomBytes(16).toString('hex');
  const accepted=once(server,'connection',{signal:AbortSignal.timeout(40000)});accepted.catch(()=>{});
  let activeRound=0;
  let seeded=false,forwarded=false,started=false,stream,pid='',phase='启动',timer;
  try{
    await adb('reverse','--no-rebind',name,name);forwarded=true;
    await idle();
    authorized(105000);
    await local('set -C; umask 077; mkdir -p files && echo '+port+' '+nonce+' > '+marker);seeded=true;
    assert((await current()).includes(launcher));
    await shell('am start -W --display 0 -n '+activity);started=true;
    [stream]=await accepted;server.close();stream.on('error',()=>{});
    timer=setTimeout(()=>stream.destroy(),Math.min(100000,expiry-Date.now()));
    const reader=createInterface({input:stream,crlfDelay:Infinity})[Symbol.asyncIterator]();
    const next=async()=>{
      const {value,done}=await reader.next();
      if(done||!value||value.length>160)throw new Error('验收回环连接已关闭');
      return value;
    };
    const challenge=await next();
    if(!/^[a-f0-9]{32}$/.test(challenge)||!timingSafeEqual(Buffer.from(challenge),Buffer.from(nonce)))throw new Error('验收挑战不符');
    phase='核对前台';
    pid=await shell('pidof '+app);assert(/^\d+$/.test(pid));
    async function safe(){
      authorized();await ensureApp();
      assert.equal(await shell('pidof '+app),pid);
      assert.match(await shell('dumpsys telephony.registry | grep mCallState='),/^(\s*mCallState=0\s*)+$/);
      assert((await shell('dumpsys media_projection')).trim().endsWith('null'));
      assert((await shell('dumpsys power | grep "Display Power:"')).includes('state=ON'));
      assert(!(await shell('dumpsys window |grep isStatusBarKeyguard')).includes('isStatusBarKeyguard=true'));
    }
    await safe();
    // 验收账号只有在两端身份核对后才由匿名回环传递。避免命令行、Intent、日志与持久文件。
    stream.write(host+' '+account+' '+mode+'\n');
    let after=0;
    for(let n=1;n<=rounds;n++){
      activeRound=n;phase='第'+n+'轮首帧';
      const first=(await next()).match(/^first ([12]) (\d+)$/);
      if(!first||Number(first[1])!==n)throw new Error('首帧未到');
      console.log(phase+' MediaCodec 首次提交上界 '+Number(first[2])+' ms');
      phase='第'+n+'轮实际呈现';
      if((await next())!=='sample '+n)throw new Error('未进入统计阶段');
      await safe();
      let latest=after;
      const count=await samples(after,last=>{latest=last;});
      assert(count>=4,'未取得独立窗口实际呈现');
      await safe();
      const move=mode==='motion'&&n===1;
      phase='第'+n+'轮统计';
      stream.write(move?'motion\n':'watch\n');
      const report=parseResult(await next(),n,move);
      console.log('直连安全统计',JSON.stringify(report));
      if(await next()!=='closed '+n)throw new Error('原连接未完全释放');
      if(n<rounds){
        phase='重连';await safe();
        // 图层销毁时保留最近一次采样的上界，再现的旧记录不进入下一轮。
        after=Math.max(latest,(await presentationTimes()).at(-1)||0);
        stream.write('reconnect\n');
      }
    }
    if(rounds===1){
      stream.write('finish\n');
      if(await next()!=='finished')throw new Error('单轮结束未确认');
    }
    console.log(rounds===1?'单轮只接收已确认释放，未发重连':'真实直连、四路、视频输出、释放和重连通过，音频和位移按上述实际统计另验');
  }catch(error){
    if(pid){
      const lines=await adb('logcat','-d','--pid='+pid,'-s','VDLanTest:I').catch(()=>'');
      const stopped=stoppedAudio(lines,activeRound);
      if(stopped)console.log('提前断开时的音频计数',JSON.stringify(stopped));
      const stages=lines.matchAll(/VDLanTest\s*:\s*(通道388[1-4]0|FormatChanged|FrameReceived|SliceReceived|SampleReceived|视频断开|接收|依赖|发现|四路|媒体|标记|桌面与焦点|建立直连|视频首帧|统计与输入|退出) ([A-Za-z]+Exception)(?: ([A-Za-z]+))?\s*$/gm);
      for(const detail of stages)console.log('独立测试阶段',detail[1],detail[2],detail[3]||'');
    }
    throw new Error(phase+' 未通过，类型 '+error.name);
  }finally{
    clearTimeout(timer);stream?.destroy();if(server.listening)server.close();
    try{
      const own=async()=>shell('pidof '+app+' || true');
      if(started&&(!pid||await own()===pid))await shell('am force-stop '+app);
      if(seeded&&!await own())await local('if test -f '+marker+' && grep -Fqx "'+port+' '+nonce+'" '+marker+'; then rm '+marker+'; fi');
    }finally{
      if(forwarded)await adb('reverse','--remove',name);
      if(started){
        await until(async()=>(await current()).includes(launcher),'本轮结束，未确认原桌面',5000);
        console.log('本轮回环端口已关闭，已回原桌面');
      }
    }
  }
}
(process.argv[2]==='--check'?check():run()).catch(error=>{console.error(error.message.split('\n')[0].slice(0,136));process.exitCode=1;});
