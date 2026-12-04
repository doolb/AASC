const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');

// 使用产品中的实际FFmpeg参数，输入有节奏变化和静态空档的真实H264，检查输出时间轴与解码。
(async()=>{
 const source=await fs.readFile(path.join(__dirname,'../src/Client.Core/Program.cs'),'utf8');
 const argumentsText=source.match(/if \(directH264\) \{[\s\S]*?ffargs\.AddRange\(new\[\] \{([^}]+)\}/)?.[1];
 assert.ok(argumentsText,'找不到网页H264封装参数');
 const args=['-hide_banner','-loglevel','warning','-probesize','32','-analyzeduration','0','-fflags','+genpts',...JSON.parse('['+argumentsText+']')];
 const generated=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=320x180:rate=30','-frames:v','100','-c:v','libx264','-preset','ultrafast','-tune','zerolatency','-x264-params','keyint=30:bframes=0:aud=1:repeat-headers=1','-f','h264','pipe:1'],{maxBuffer:20*1024*1024});
 assert.equal(generated.status,0,generated.stderr?.toString());
 const data=generated.stdout,starts=[];
 for(let i=0;i+5<data.length;i++)if(data[i]===0&&data[i+1]===0&&data[i+2]===0&&data[i+3]===1&&(data[i+4]&31)===9)starts.push(i);
 const frames=starts.map((offset,i)=>data.subarray(offset,starts[i+1]??data.length));assert.equal(frames.length,100);
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'vd-variable-time-'));
 try{
  const output=path.join(directory,'variable.mp4'),chunks=[];let errors='',firstOutput=null;
  const ff=spawn('ffmpeg',args);const ended=new Promise((resolve,reject)=>{ff.once('error',reject);ff.once('close',resolve);});
  ff.stdout.on('data',bytes=>{firstOutput??=performance.now()/1000;chunks.push(bytes);});ff.stderr.on('data',bytes=>errors+=bytes);
  // 测试进程异常也有最长存活时间，防止管道挂起遗留子进程。
  const timeout=setTimeout(()=>ff.kill('SIGKILL'),30000);const sent=[];
  try{
   for(let i=0;i<frames.length;i++){
    await new Promise(resolve=>setTimeout(resolve,i<30?33:i===30?2000:i<50?200:17));
    sent.push(performance.now()/1000);
    if(!ff.stdin.write(frames[i]))await new Promise((resolve,reject)=>{ff.stdin.once('drain',resolve);ff.stdin.once('error',reject);});
   }
   ff.stdin.end();assert.equal(await ended,0,errors);
  }finally{clearTimeout(timeout);if(ff.exitCode===null)ff.kill('SIGKILL');}
  await fs.writeFile(output,Buffer.concat(chunks));
  const probe=spawnSync('ffprobe',['-v','error','-select_streams','v','-show_packets','-show_entries','packet=pts_time,dts_time','-of','json',output],{maxBuffer:4*1024*1024});
  assert.equal(probe.status,0,probe.stderr?.toString());
  const packets=JSON.parse(probe.stdout).packets,times=packets.map(value=>Number(value.dts_time));assert.equal(times.length,100);
  assert.ok(Math.abs(times[0])<.001,'新会话从零基准开始');
  assert.ok(times.every((time,i)=>i===0||time>times[i-1]),'所有输出DTS严格递增');
  const gaps=times.slice(1).map((time,i)=>time-times[i]);
  const median=values=>values.toSorted((a,b)=>a-b)[Math.floor(values.length/2)];
  const thirty=median(gaps.slice(4,28)),five=median(gaps.slice(31,48)),sixty=median(gaps.slice(52,97));
  assert.ok(thirty>.025&&thirty<.065,'约30FPS时间间隔');
  assert.ok(five>.17&&five<.3,'低更新率约5FPS时间间隔');
  assert.ok(sixty>.01&&sixty<.03,'约60FPS时间间隔');
  assert.ok(gaps[29]>1.9&&gaps[29]<2.3,'两秒空档完整保留');
  const wallSpan=sent.at(-1)-sent[0],mediaSpan=times.at(-1)-times[0];
  // 初始格式探测受进程启动和系统负载影响，可能批处理多帧；输出就绪后单独校验持续时钟。
  assert.notEqual(firstOutput,null,'必须实际输出封装数据');
  const steadyIndex=sent.findIndex(time=>time>=firstOutput+.3);
  assert.ok(steadyIndex>=0&&steadyIndex<70,'输出就绪后仍须有足够的后续采样');
  const steadyWallSpan=sent.at(-1)-sent[steadyIndex],steadyMediaSpan=times.at(-1)-times[steadyIndex];
  assert.ok(Math.abs(steadyWallSpan-steadyMediaSpan)<.2,JSON.stringify({steadyIndex,steadyWallSpan,steadyMediaSpan}));
  const decoded=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-xerror','-i',output,'-f','null','-'],{timeout:15000});
  assert.equal(decoded.status,0,decoded.stderr?.toString());
  console.log(JSON.stringify({passed:true,frames:times.length,intervals:{thirty,five,sixty,staticGap:gaps[29]},wallSpan,mediaSpan,startupSpanDifference:wallSpan-mediaSpan,steadyIndex,steadyWallSpan,steadyMediaSpan,clock:'relay-demux-arrival-estimate',startupProbeMayBatch:true}));
 }finally{await fs.rm(directory,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
