const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url'),puppeteer=require('puppeteer');
const E=require('../engine.js')(),out=path.resolve(__dirname,'../../../artifacts/low-only-test');fs.mkdirSync(out,{recursive:true});
const fixture=path.join(out,'cube.json'),cube=E.cube();cube.sourceUV=E.uvAtlas(cube);fs.writeFileSync(fixture,JSON.stringify(cube));
(async()=>{
 const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--enable-unsafe-swiftshader']});
 try{
  const page=await browser.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));await page.setViewport({width:1280,height:900});
  await page.goto(pathToFileURL(path.resolve(__dirname,'../dist/low-only.html')).href);
  const png=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=8;const context=canvas.getContext('2d');context.fillStyle='#e0b34f';context.fillRect(0,0,8,8);return canvas.toDataURL().split(',')[1];});
  const imageFile=path.join(out,'color.png');fs.writeFileSync(imageFile,Buffer.from(png,'base64'));
  assert.equal(await page.$$eval('input[type=number],input[type=range],select',nodes=>nodes.length),1);
  await (await page.$('#files')).uploadFile(fixture,imageFile);await page.click('#generate');
  await page.waitForFunction(()=>!document.querySelector('#generate').disabled,{timeout:120000});
  assert.equal(await page.$eval('#exportObj',e=>e.disabled),false,await page.$eval('#status',e=>e.textContent));
  assert.equal(await page.$eval('#exportPNG',e=>e.disabled),false,await page.$eval('#warnings',e=>e.textContent));
  const cdp=await page.createCDPSession();await cdp.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:out});
  for(const name of ['low-model.zip','low-color-wire-four-views.png'])fs.rmSync(path.join(out,name),{force:true});
  await page.click('#exportPack');await page.click('#exportFour');
  for(let attempt=0;attempt<120&&(!fs.existsSync(path.join(out,'low-model.zip'))||!fs.existsSync(path.join(out,'low-color-wire-four-views.png')));attempt++)await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(fs.existsSync(path.join(out,'low-model.zip')));
  const four=fs.readFileSync(path.join(out,'low-color-wire-four-views.png'));assert.equal(four.readUInt32BE(16),2048);assert.equal(four.readUInt32BE(20),2144);
  await page.click('#exportObj');
  const target=path.join(out,'low.obj');for(let attempt=0;attempt<100&&!fs.existsSync(target);attempt++)await new Promise(resolve=>setTimeout(resolve,50));
  assert.ok(E.parseOBJ(fs.readFileSync(target,'utf8')).sourceUV);
  await page.click('#uvView');await page.screenshot({path:path.join(out,'uv.png')});await page.click('#modelView');
  await page.screenshot({path:path.join(out,'desktop.png')});
  // 在真实Worker中触发预算回退，确保新模块不仅在Node环境可用。
  const dense={vertices:[[0,0,0]],faces:[]};for(let i=0;i<60;i++)dense.vertices.push([Math.cos(i*Math.PI/30),Math.sin(i*Math.PI/30),0]);for(let i=0;i<60;i++)dense.faces.push([0,i+1,(i+1)%60+1]);
  const denseFile=path.join(out,'dense.json');fs.writeFileSync(denseFile,JSON.stringify(dense));
  await page.evaluate(()=>{window.testOriginalSurface=window.createContourCSISurface;window.createContourCSISurface=function(){return {generate:()=>({supported:false,reason:'测试低预算回退'})};};document.querySelector('#budget').value='48';});
  await (await page.$('#files')).uploadFile(denseFile);await page.click('#generate');await page.waitForFunction(()=>!document.querySelector('#generate').disabled,{timeout:120000});
  assert.equal(await page.$eval('#exportObj',e=>e.disabled),false,await page.$eval('#status',e=>e.textContent));
  assert.ok(Number((await page.$eval('#summary',e=>e.textContent)).match(/^(\d+)/)[1])<=48);
  await page.evaluate(()=>{window.createContourCSISurface=window.testOriginalSurface;delete window.testOriginalSurface;document.querySelector('#budget').value='500';});
  await (await page.$('#files')).uploadFile(fixture,imageFile);
  // 在真实Worker内制造UV失败，界面仍必须提供几何导出。
  await page.evaluate(()=>{window.createContourUVUnwrap=function(){return {atlas(){throw Error('测试UV失败');}};}});
  await page.click('#generate');await page.waitForFunction(()=>!document.querySelector('#generate').disabled,{timeout:120000});
  assert.equal(await page.$eval('#exportObj',e=>e.disabled),false);
  assert.equal(await page.$eval('#exportUV',e=>e.disabled),true);
  assert.match(await page.$eval('#warnings',e=>e.textContent),/测试UV失败/);
  await page.setViewport({width:390,height:844});await page.screenshot({path:path.join(out,'mobile.png'),fullPage:true});
  assert.deepEqual(errors,[]);console.log('PASS 单文件网页、真实Worker、唯一面数控件、UV失败保留几何、移动布局');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
