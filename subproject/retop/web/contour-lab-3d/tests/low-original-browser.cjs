const fs=require('fs'),path=require('path'),crypto=require('crypto'),puppeteer=require('puppeteer'),{pathToFileURL}=require('url');
const model=process.argv[2],texture=process.argv[3],out=path.resolve(process.argv[4]||'subproject/retop/artifacts/lingpai-low-color-web-2026-11-27');
if(!model||!texture)throw Error('需要原OBJ和PNG路径');fs.mkdirSync(out,{recursive:true});
const sha=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
(async()=>{const start=Date.now(),report={model,texture,modelSHA:sha(model),textureSHA:sha(texture),errors:[]};let timer;const browser=await puppeteer.launch({headless:true,protocolTimeout:1500000,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--enable-unsafe-swiftshader','--js-flags=--max-old-space-size=16384']});try{
const page=await browser.newPage();await page.setViewport({width:1400,height:1050});page.on('pageerror',e=>report.errors.push(e.message));page.on('error',e=>{report.errors.push(e.message);console.log('PAGE ERROR',e.message);});await page.goto(pathToFileURL(path.resolve(__dirname,'../dist/low-only.html')).href,{waitUntil:'domcontentloaded',timeout:120000});
const cdp=await page.createCDPSession();await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:out});
await(await page.$('#files')).uploadFile(model,texture);await page.click('#generate');
timer=setInterval(()=>page.$eval('#status',e=>e.textContent).then(console.log).catch(()=>{}),20000);
await page.waitForFunction(()=>!document.querySelector('#generate').disabled,{timeout:1200000});clearInterval(timer);
report.status=await page.$eval('#status',e=>e.textContent);report.summary=await page.$eval('#summary',e=>e.textContent);report.warnings=await page.$eval('#warnings',e=>e.textContent);
if(await page.$eval('#exportPNG',e=>e.disabled))throw Error(report.status+' '+report.warnings);
for(const id of ['exportPack','exportFour','exportObj','exportPNG','exportMTL'])await page.click('#'+id);
await page.waitForFunction(()=>!document.querySelector('#status').textContent.includes('失败'));
for(let i=0;i<120&&(!fs.existsSync(path.join(out,'low-model.zip'))||!fs.existsSync(path.join(out,'low-color-wire-four-views.png')));i++)await new Promise(r=>setTimeout(r,500));
if(!fs.existsSync(path.join(out,'low-color-wire-four-views.png')))throw Error(await page.$eval('#status',e=>e.textContent));
await page.screenshot({path:path.join(out,'webpage.png'),fullPage:true});await page.click('#uvView');await page.screenshot({path:path.join(out,'uv.png')});report.success=true;
}catch(error){report.success=false;report.error=error.message;report.cause=error.cause?.message;console.error(error.stack,error.cause);process.exitCode=1;}
finally{clearInterval(timer);report.seconds=(Date.now()-start)/1000;report.sourceUnchanged=sha(model)===report.modelSHA&&sha(texture)===report.textureSHA;fs.writeFileSync(path.join(out,'browser-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));await browser.close();}})();
