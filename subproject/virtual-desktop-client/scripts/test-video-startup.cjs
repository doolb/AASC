'use strict';
// 用与模拟器同源的测试视频和 WS 替身，在真实浏览器中等候首包和首帧两种超时，再发布合法数据。
const assert=require('node:assert/strict');
const {once}=require('node:events');
const http=require('node:http');
const puppeteer=require('puppeteer');
const {fixture,trace,until}=require('./test-android-validation.cjs');
async function test(){
  const html=await require('./build-web.cjs')();
  const server=http.createServer((request,response)=>{
    response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});response.end(html);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const source=await fixture(true,true);let browser;
  try{
    browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
      args:['--no-sandbox','--no-proxy-server','--autoplay-policy=no-user-gesture-required']});
    await require('./test-rtc-startup.cjs').check(browser,'http://127.0.0.1:'+server.address().port+'/');
    const page=await browser.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.name));
    await page.goto('http://127.0.0.1:'+server.address().port+'/');
    await page.evaluate(port=>{
      document.getElementById('address').value='127.0.0.1';
      document.getElementById('port').value=port;
      document.getElementById('videoTransport').value='fmp4';
      document.getElementById('connect').click();
    },source.port);
    const begin=async()=>{
      await page.waitForFunction(()=>!document.getElementById('videoStart').disabled);
      await page.$eval('#videoStart',n=>n.click());
    };
    for(const [index,label] of ['未收到视频数据','未出画'].entries()){
      await begin();const started=Date.now();
      await page.waitForFunction(text=>document.getElementById('status').textContent.includes(text),{timeout:60000},label);
      const elapsed=Date.now()-started;
      await until(()=>trace.filter(m=>m[0]==='video.stop').length===index+1,'停止次数不对');
      assert(elapsed>=(index===0?39500:14500));
      console.log('Chromium '+label+' '+elapsed+'ms');
    }
    await begin();
    await page.waitForFunction(()=>document.getElementById('video').getVideoPlaybackQuality().totalVideoFrames>=24,{timeout:30000});
    assert.equal(trace.filter(m=>m[0]==='session.authenticate').length,1);
    assert.equal(trace.filter(m=>m[0]==='video.start').length,3);
    assert.deepEqual(errors,[]);
    await page.$eval('#videoStop',n=>n.click());
    await until(()=>trace.filter(m=>m[0]==='video.stop').length===3,'播放后不能停止');
    await page.$eval('#disconnect',n=>n.click());source.check();
    console.log('同一控制连接第三次开始视频成功，浏览器播放合成 fMP4 和退出通过');
  }finally{
    if(browser)await browser.close();await source.close();server.close();
  }
}
test().catch(error=>{console.error(error);process.exitCode=1;});
