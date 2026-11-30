const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url'),puppeteer=require('puppeteer');
const out=path.resolve(__dirname,'../../../artifacts/four-view-test');fs.mkdirSync(out,{recursive:true});
const fixture=path.join(out,'plane.obj');fs.writeFileSync(fixture,'v -1 -1 0\nv 1 -1 0\nv 1 1 0\nv -1 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nf 1/1 2/2 3/3 4/4\n');
(async()=>{
 const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--enable-unsafe-swiftshader']});
 try{
  const page=await browser.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));await page.setViewport({width:1280,height:1000});
  await page.goto(pathToFileURL(path.resolve(__dirname,'../dist/four-view.html')).href);
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=8;const x=c.getContext('2d');for(const [color,a,b]of [['red',0,0],['lime',4,0],['blue',0,4],['yellow',4,4]]){x.fillStyle=color;x.fillRect(a,b,4,4);}return c.toDataURL().split(',')[1];});
  const imageFile=path.join(out,'uv-orientation.png');fs.writeFileSync(imageFile,Buffer.from(png,'base64'));
  await (await page.$('#model')).uploadFile(fixture);await (await page.$('#texture')).uploadFile(imageFile);await page.click('#render');
  await page.waitForFunction(()=>!document.querySelector('#render').disabled,{timeout:120000});
  assert.equal(await page.$$eval('#views a',nodes=>nodes.length),4,await page.$eval('#status',e=>e.textContent));
  const color=await page.evaluate(async()=>{const image=document.querySelector('#views img');await image.decode();const canvas=document.createElement('canvas');canvas.width=canvas.height=1024;const c=canvas.getContext('2d');c.drawImage(image,0,0);return [...c.getImageData(256,256,1,1).data];});
  assert.ok(color[0]>200&&color[1]<30&&color[2]<30,'原UV上下方向错误：'+color);
  const dimensions=await page.$eval('#gridPreview',async image=>{await image.decode();return [image.naturalWidth,image.naturalHeight];});assert.deepEqual(dimensions,[2048,2144]);
  await page.screenshot({path:path.join(out,'desktop.png'),fullPage:true});
  const client=await page.createCDPSession();await client.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:out});await page.click('#gridDownload');
  const download=path.join(out,'plane-four-views.png');for(let i=0;i<100&&!fs.existsSync(download);i++)await new Promise(resolve=>setTimeout(resolve,50));assert.ok(fs.statSync(download).size>1000);
  await page.setViewport({width:390,height:844});await page.screenshot({path:path.join(out,'mobile.png'),fullPage:true});
  // 新输入失败时必须清除旧下载，避免导出错模型。
  const invalid=path.join(out,'invalid.obj');fs.writeFileSync(invalid,'not a mesh');await (await page.$('#model')).uploadFile(invalid);await page.click('#render');await page.waitForFunction(()=>!document.querySelector('#render').disabled,{timeout:120000});
  assert.equal(await page.$$eval('#views a',nodes=>nodes.length),0);assert.equal(await page.$eval('#gridDownload',e=>e.hasAttribute('href')),false);
  await (await page.$('#model')).uploadFile(fixture);
  await page.evaluate(()=>{document.querySelector('#render').click();document.querySelector('#cancel').click();});
  assert.equal(await page.$eval('#render',e=>e.disabled),false);assert.match(await page.$eval('#status',e=>e.textContent),/已取消/);
  await page.click('#render');await page.waitForFunction(()=>!document.querySelector('#render').disabled,{timeout:120000});assert.equal(await page.$$eval('#views a',nodes=>nodes.length),4);
  assert.deepEqual(errors,[]);console.log('PASS 单文件Worker、四张原UV渲染、UV方向、拼图尺寸/下载、移动布局、失败清理');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
