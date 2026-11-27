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
  const base = `http://${new URL(host.prefix).hostname}:${config.port}/`;
  let browser, page, tone;
  const report = {passed:false,base,phase:'launch'};
  try {
    browser = await puppeteer.launch({executablePath:process.env.VD_BROWSER_PATH,headless:true,args:['--no-proxy-server']});
    page = await browser.newPage();await page.setViewport({width:1280,height:950});
    await page.evaluateOnNewDocument(()=>{
      const Original = window.RTCPeerConnection;window.__webrtcPeers=[];
      window.RTCPeerConnection=class extends Original {constructor(...args){super(...args);window.__webrtcPeers.push(this);}};
    });
    await page.goto(base);await page.type('#token',token);await page.click('#connect');
    await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled);
    assert.equal(await page.$eval('#token',element=>element.value),'');
    assert.equal(await page.$eval('#videoStart',element=>element.textContent),'WebRTC 视频');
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
    report.phase='snapshot';await page.click('#snapshot');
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
    if(page)await page.click('#disconnect').catch(()=>{});
    if(browser)await browser.close();
    report.checkedUtc=new Date().toISOString();await fs.writeFile(reportPath,JSON.stringify(report,null,2));
  }
  if(!report.passed)throw new Error('WebRTC 实际媒体回归失败，请查看不含凭据的报告');
  console.log('通过：真实宿主 WebRTC 视频、Opus 音频能量、截图、停止、重连与释放。');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
