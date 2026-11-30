const {hostEndpoint} = require('./host-endpoint.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const puppeteer = require('puppeteer');

async function main() {
  if (process.platform !== 'win32') throw new Error('请在已部署插件的 Windows 上验证');
  const reportPath = process.argv[2];if (!reportPath) throw new Error('需要报告路径');
  const home = process.env.VD_PLUGIN_HOME || path.join(process.env.LOCALAPPDATA,'AASC','VirtualDesktopStreamer');
  const token = await fs.readFile(path.join(home,'admin-token.txt'),'utf8');
  const host = JSON.parse(await fs.readFile(path.join(home,'host.json'),'utf8'));
  const config = JSON.parse(await fs.readFile(path.join(home,'data','remote-gamepad','remote-gamepad.json'),'utf8'));
  const base = `http://${process.env.VD_TEST_HOST || new URL(hostEndpoint(host)).hostname}:${config.port}/`;
  let browser, page, tone, motion;
  const limited=process.env.VD_WEBRTC_BANDWIDTH_TEST==='1';
  const relayServer=process.env.VD_WEBRTC_RELAY_SERVER||'',relayClient=process.env.VD_WEBRTC_RELAY_CLIENT||'';
  const motionReport=path.join(path.dirname(reportPath),'webrtc-motion.json');
  if(limited&&(!relayServer||!relayClient))throw new Error('限速验收需要专用UDP测试入口');
  const report = {passed:false,base,phase:'launch'};
  try {
    browser = await puppeteer.launch({executablePath:process.env.VD_BROWSER_PATH,headless:true,args:['--no-proxy-server']});
    page = await browser.newPage();await page.setViewport({width:1280,height:950});
    await page.evaluateOnNewDocument((relay)=>{
      const Original = window.RTCPeerConnection;window.__webrtcPeers=[];
      window.RTCPeerConnection=class extends Original {constructor(...args){super(...args);window.__webrtcPeers.push(this);}};
      // 仅测试时重写ICE，把所有媒体送过39上的300KB/s限速器；业务WebSocket与Token均保持原路径。
      const rewrite=(text,endpoint)=>{
        const [address,port]=endpoint.split(':');
        return text.replace(/(candidate:\S+\s+\d+\s+udp\s+\d+\s+)\S+\s+\d+/ig,`$1${address} ${port}`);
      };
      const transform=(text,outgoing)=>{
        if(!relay.server)return text;
        try {
          const value=JSON.parse(text),endpoint=outgoing?relay.server:relay.client;
          if(value.type==='rtc.ice'){const data=JSON.parse(value.data);data.candidate=rewrite(data.candidate,endpoint);value.data=JSON.stringify(data);return JSON.stringify(value);}
          if(value.type==='rtc.offer'||value.type==='rtc.answer'){const data=JSON.parse(value.data);data.sdp=rewrite(data.sdp,endpoint);value.data=JSON.stringify(data);return JSON.stringify(value);}
        }catch{}
        return text;
      };
      const OriginalSocket=window.WebSocket;
      window.__webrtcSockets=[];
      window.WebSocket=class extends OriginalSocket {
        constructor(...args){super(...args);window.__webrtcSockets.push(this);this.addEventListener('message',event=>{
          if(typeof event.data!=='string')return;const data=transform(event.data,false);
          if(data!==event.data){event.stopImmediatePropagation();this.dispatchEvent(new MessageEvent('message',{data}));}
        });}
        send(data){return super.send(typeof data==='string'?transform(data,true):data);}
      };
    },{server:relayServer,client:relayClient});
    await page.goto(base);await page.type('#token',token);await page.click('#connect');
    await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled);
    assert.equal(await page.$eval('#token',element=>element.value),'');
    assert.equal(await page.$eval('#videoStart',element=>element.textContent),'开始视频');
    await page.click('#toggleTools');
    if(limited){
      await page.select('#browserBandwidth','low300');
      await page.waitForFunction(()=>document.querySelector('#browserBandwidth').value==='low300');
      await fs.rm(motionReport,{force:true});
      motion=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'test-webrtc-motion-windows.ps1'),'-ReportPath',motionReport],{stdio:'ignore',windowsHide:true});
    }
    report.phase='video';await page.click('#videoStart');
    await page.waitForFunction(()=>{
      const video=document.querySelector('#video');return (video.videoWidth>0&&video.videoHeight>0&&video.currentTime>1)||document.querySelector('#status').textContent.includes('失败');
    },{timeout:65000});
    report.video=await page.$eval('#video',video=>({width:video.videoWidth,height:video.videoHeight,currentTime:video.currentTime,srcObject:video.srcObject instanceof MediaStream,tracks:video.srcObject.getTracks().map(track=>track.kind)}));
    assert.ok(report.video.width>0&&report.video.height>0,'WebRTC 未解码出画面');assert.equal(report.video.srcObject,true);assert.ok(report.video.tracks.includes('video'));
    report.phase='audio';
    // 通过宿主默认音频设备播放短暂低幅度正弦，验证收到的不是静音占位音轨。
    tone=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'test-webrtc-tone-windows.ps1')],{stdio:'ignore',windowsHide:true});
    await page.click('#audio');
    await page.waitForFunction(async()=>{
      const peers=window.__webrtcPeers;const pc=peers[peers.length-1];
      if(!pc)return false;const stats=await pc.getStats();
      return Array.from(stats.values()).some(stat=>stat.type==='inbound-rtp'&&stat.kind==='audio'&&stat.bytesReceived>1000&&stat.totalAudioEnergy>0);
    },{timeout:18000});
    report.stats=await page.evaluate(async()=>{
      const pc=window.__webrtcPeers.at(-1);const stats=await pc.getStats();
      return Array.from(stats.values()).filter(stat=>stat.type==='inbound-rtp').map(stat=>({kind:stat.kind,bytesReceived:stat.bytesReceived,framesDecoded:stat.framesDecoded,packetsLost:stat.packetsLost,jitter:stat.jitter,totalAudioEnergy:stat.totalAudioEnergy,decoderImplementation:stat.decoderImplementation}));
    });
    assert.ok(report.stats.some(stat=>stat.kind==='video'&&stat.framesDecoded>0));
    report.control=await page.evaluate(()=>new Promise((resolve,reject)=>{
      const socket=window.__webrtcSockets.find(item=>item.readyState===WebSocket.OPEN);
      const timer=setTimeout(()=>{socket.removeEventListener('message',receive);reject(new Error('零位移输入未确认'));},5000);
      function receive(event){if(typeof event.data!=='string')return;const value=JSON.parse(event.data);if(value.type==='input.accepted'&&value.id==='zero-movement'){clearTimeout(timer);socket.removeEventListener('message',receive);resolve({accepted:true});}}
      socket.addEventListener('message',receive);socket.send(JSON.stringify({type:'input.send',kind:'MouseRelative',x:0,y:0,id:'zero-movement'}));
    }));
    if(limited){
      report.phase='limited-network';report.samples=[];
      const sample=()=>page.evaluate(async()=>{
        const stats=Array.from((await window.__webrtcPeers.at(-1).getStats()).values());
        const video=stats.find(s=>s.type==='inbound-rtp'&&s.kind==='video');
        const audio=stats.find(s=>s.type==='inbound-rtp'&&s.kind==='audio');
        return {time:Date.now(),videoTime:document.querySelector('#video').currentTime,videoBufferDelay:video?.jitterBufferEmittedCount?video.jitterBufferDelay/video.jitterBufferEmittedCount:null,bytes:(video?.bytesReceived||0)+(audio?.bytesReceived||0),decoded:video?.framesDecoded||0,lost:video?.packetsLost||0,audioEnergy:audio?.totalAudioEnergy||0,metrics:document.querySelector('#rtcMetrics').textContent,remote:stats.filter(s=>s.type==='remote-candidate').map(s=>s.address)};
      });
      report.samples.push(await sample());
      for(let index=0;index<10;index++){await new Promise(resolve=>setTimeout(resolve,6000));report.samples.push(await sample());}
      const first=report.samples[0],last=report.samples.at(-1);
      report.limited={seconds:(last.time-first.time)/1000,bytesPerSecond:(last.bytes-first.bytes)*1000/(last.time-first.time),framesDecoded:last.decoded-first.decoded,networkLimitBytesPerSecond:300000,relayServer,relayClient};
      assert.ok(last.decoded-first.decoded>300,'限速60秒未持续解码');
      assert.ok(report.samples.every((s,i,a)=>i===0||s.decoded>a[i-1].decoded),'限速期间出现持续6秒以上解码停滞');
      assert.ok(last.remote.includes(relayClient.split(':')[0]),'媒体绕过了测试限速入口');
      assert.ok(report.limited.bytesPerSecond<300000,'媒体平均吞吐超出网络预算');
      report.limited.playbackSeconds=last.videoTime-first.videoTime;
      assert.ok(report.limited.playbackSeconds>report.limited.seconds*0.9&&report.limited.playbackSeconds<report.limited.seconds*1.1,'低带宽播放时钟与实际时间漂移');
      assert.equal(motion.exitCode,null,'动态图形测试进程意外退出');
      report.motion=JSON.parse((await fs.readFile(motionReport,'utf8')).replace(/^\uFEFF/,''));
      assert.ok(report.motion.visible&&report.motion.frames>100,'宿主运动图形未实际更新');
    }
    report.phase='snapshot';await page.evaluate(()=>{if(document.querySelector('#toolDrawer').hidden)document.querySelector('#toggleTools').click();document.querySelector('[data-tool=media]').click();});await page.click('#snapshot');
    await page.waitForFunction(()=>document.querySelector('#snapshotImage').naturalWidth>0,{timeout:15000});
    report.snapshot=await page.$eval('#snapshotImage',image=>({width:image.naturalWidth,height:image.naturalHeight}));
    report.phase='stop';await page.click('#videoStop');
    await page.waitForFunction(()=>window.__webrtcPeers.every(pc=>pc.connectionState==='closed'));
    report.phase='restart';await page.click('#videoStart');
    await page.waitForFunction(()=>{const video=document.querySelector('#video');return video.srcObject instanceof MediaStream&&video.videoWidth>0&&video.currentTime>0.5;},{timeout:65000});
    await page.click('#videoStop');await page.click('#disconnect');
    await page.waitForFunction(()=>document.querySelector('#disconnect').disabled);
    assert.ok(await page.evaluate(()=>window.__webrtcPeers.every(pc=>pc.connectionState==='closed')));
    assert.deepEqual(await page.evaluate(()=>({session:sessionStorage.length,token:localStorage.getItem('token')})),{session:0,token:null});
    report.passed=true;report.phase='completed';
  } catch(error) {
    report.error=error.name;report.message=error.message.slice(0,800);
    if(page)report.page=await page.evaluate(()=>({status:document.querySelector('#status')?.textContent,peers:window.__webrtcPeers?.map(pc=>({state:pc.connectionState,ice:pc.iceConnectionState,h264:pc.localDescription?.sdp.split('\n').filter(line=>/H264|profile-level-id/.test(line))}))})).catch(()=>null);
  } finally {
    if(tone)tone.kill();
    if(motion)motion.kill();
    if(page)await page.click('#disconnect').catch(()=>{});
    if(browser)await browser.close();
    report.checkedUtc=new Date().toISOString();await fs.writeFile(reportPath,JSON.stringify(report,null,2));
  }
  if(!report.passed)throw new Error('WebRTC 实际媒体回归失败，请查看不含凭据的报告');
  console.log('通过：真实宿主 WebRTC 视频、Opus 音频能量、截图、停止、重连与释放。');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
