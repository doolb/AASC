const fs = require('node:fs');
const {spawn} = require('node:child_process');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

// 实机测试只把媒体写入解码器stdin；磁盘只记录统计与错误文本。
async function main() {
  const [url, tokenPath, reportPath, ffmpeg] = process.argv.slice(2);
  if (!ffmpeg) throw new Error('url token-file report-file ffmpeg required');
  const source=process.env.VD_DIRECT_SOURCE||'compute', seconds=Number(process.env.VD_DIRECT_SECONDS||60);
  assert.ok(['compute','native'].includes(source)&&seconds>=2&&seconds<=120);
  const report = {passed:false, source, mediaFiles:0, samples:[]};
  let socket, heartbeat, timer;
  const decoders=[];
  function decoder(codec) {
    const child=spawn(ffmpeg,['-hide_banner','-loglevel','error','-c:v',codec,'-f','mp4','-i','pipe:0','-an','-pix_fmt','yuv420p','-fps_mode','passthrough','-f','framehash','pipe:1'],{stdio:['pipe','pipe','pipe'],windowsHide:true});
    let output='',error='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>error+=b);
    child.stdin.on('error',()=>{});
    const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>{const lines=output.split(/\r?\n/).filter(l=>/^0,/.test(l));const size=output.match(/#dimensions 0:\s*(\d+)x(\d+)/);resolve({code,width:size?Number(size[1]):null,height:size?Number(size[2]):null,frames:lines.length,hash:crypto.createHash('sha256').update(lines.map(l=>l.split(',').at(-1).trim()).join('\n')).digest('hex'),error});});});
    decoders.push(child);return {child,done};
  }
  const hardware=decoder('h264_cuvid'),software=decoder('h264');
  try {
    await new Promise((resolve,reject)=>{
      socket=new WebSocket(url);socket.binaryType='arraybuffer';
      let started=0,bytes=0,packets=0,stopping=false;
      const send=value=>socket.send(JSON.stringify(value));
      timer=setTimeout(()=>reject(new Error('test deadline exceeded')),100000);
      socket.onopen=()=>send({type:'session.authenticate',protocol:2,token:fs.readFileSync(tokenPath,'utf8')});
      socket.onerror=()=>reject(new Error('websocket failed'));
      socket.onmessage=event=>{
        if(typeof event.data!=='string') {
          const data=Buffer.from(event.data);if(data[0]!==2 || stopping)return;
          bytes+=data.length-1;packets++;
          for(const process of decoders)process.stdin.write(data.subarray(1));
          if(!started){started=Date.now();setTimeout(()=>{stopping=true;send({type:'video.stop'});send({type:'session.ping',id:'stopped'});report.seconds=(Date.now()-started)/1000;report.bytes=bytes;report.packets=packets;},seconds*1000);}
          return;
        }
        const value=JSON.parse(event.data);
        if(value.type==='session.ready') {
          report.capabilities=value;
          send({type:'video.start',mediaSource:source,id:'ws-test'});
          heartbeat=setInterval(()=>send({type:'session.ping'}),3000);
        }
        if(value.type==='video.stats')report.samples.push(JSON.parse(value.data));
        if(value.type==='video.ready')report.actualSource=JSON.parse(value.data).source;
        if(value.type==='session.pong'&&value.id==='stopped')resolve();
        if(value.type==='operation.error'||value.type==='session.error')reject(new Error(value.error+': '+(value.data||'')));
      };
    });
    for(const child of decoders)child.stdin.end();
    report.nvdec=await hardware.done;report.software=await software.done;
    assert.equal(report.actualSource,source);assert.ok(report.seconds>=seconds);assert.ok(report.nvdec.frames>=seconds*3);
    assert.equal(report.nvdec.code,0);assert.equal(report.software.code,0);assert.equal(report.nvdec.frames,report.software.frames);
    report.pixelsMatch=report.nvdec.hash===report.software.hash;
    // 自研编码的联合验收要求逐像素一致；原厂来源这里只验证旧传输与解码仍可用，并保留像素比较结果。
    if(source==='compute')assert.equal(report.nvdec.hash,report.software.hash);
    report.passed=true;
  } catch(error) {report.error=error.stack;process.exitCode=1;}
  finally {clearInterval(heartbeat);clearTimeout(timer);socket?.close();for(const child of decoders)if(child.exitCode===null)child.kill();fs.writeFileSync(reportPath,JSON.stringify(report,null,2));}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
