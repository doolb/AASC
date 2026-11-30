'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const closeBrowser = require('./pig-browser-cleanup.cjs');
// 保持用例进程直到异步浏览器启动/退出完成，兼容新版Node的测试隔离调度。
const keepAlive = setInterval(() => {}, 1000); test.after(() => clearInterval(keepAlive));
const { spawn } = require('node:child_process');
const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');

test('参考原图同尺寸真实控件、材质与圆润字体', { timeout: 90000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const port = 26000 + Math.floor(Math.random() * 300), errors = [], textureRequests = [];
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await require('puppeteer-core').launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        const page = await browser.newPage(); page.on('pageerror', e => errors.push(e.message));
        page.on('request', r => { if(r.url().includes('/assets/ui/') && /\.(png|webp|jpg)(\?|$)/.test(r.url())) textureRequests.push(r.url()); });
        page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
        await page.setViewport({ width: 1448, height: 1086 });
        await page.goto('http://127.0.0.1:' + port + '/?view=2d');
        await page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready');
        const metrics = await page.evaluate(async () => {
            const { createReferenceSample, syncReferenceSample } = await import('./ui-components.mjs?v=20261126i');
            const { paintLocalTheme } = await import('./ui-theme.mjs?v=20261127c');
            for (const el of document.body.children) el.hidden = true;
            document.body.className = ''; document.body.style.cssText = 'margin:0;width:1448px;height:1086px;overflow:hidden';
            const board = document.createElement('main'); board.id = 'referenceBoard'; board.style.cssText = 'display:grid;grid-template-columns:724px 724px;grid-template-rows:543px 543px';
            const anchors = [['spring','sunny','morning','春 · 晴 · 早'],['summer','cloudy','noon','夏 · 阴 · 中'],['autumn','rain','evening','秋 · 雨 · 晚'],['winter','sunny','night','冬 · 夜']];
            for (const [season, weather, timeSlot, caption] of anchors) {
                const card = createReferenceSample(caption); card.classList.add('reference-full');
                paintLocalTheme(card, { season, weather, timeSlot }); syncReferenceSample(card, { season, weather, timeSlot }); board.append(card);
            }
            const style=document.createElement('style');style.textContent='body > :not(#referenceBoard):not(style) {display:none!important} #referenceBoard {position:fixed;inset:0;z-index:1000}';document.head.append(style);
            document.body.append(board); await document.fonts.ready;
            await Promise.all([...board.children].map(async card => {
                const image=new Image();image.src=card.style.getPropertyValue('--watercolor-texture').slice(5,-2);await image.decode();
            }));
            return [...board.children].map(card => {
                const size = selector => { const el = card.querySelector(selector), r = el.getBoundingClientRect(), s = getComputedStyle(el); return { width:r.width, height:r.height, font:parseFloat(s.fontSize), family:s.fontFamily, weight:s.fontWeight, background:s.backgroundImage.includes('data:image/png') }; };
                return { title:size('h3'), primary:size('[data-sample-button]'), pause:size('[data-sample-pause]'), label:size('.sample-field'), input:size('[type="text"]'), clock:size('.environment-dial') };
            });
        });
        for (const m of metrics) {
            assert.equal(m.title.font, 90); assert.equal(m.title.weight, '900');
            assert.ok(m.title.family.includes('Mitu Rounded'));
            assert.equal(m.primary.width, 380); assert.equal(m.primary.height, 84); assert.equal(m.primary.font, 40);
            assert.equal(m.primary.background,true);
            assert.equal(m.label.font,30); assert.equal(m.pause.width,184); assert.equal(m.pause.font,38); assert.equal(m.input.font,30);
            assert.equal(m.clock.width,300); assert.equal(m.clock.height,300);
        }
        assert.ok(await page.$eval('.reference-full [data-sample-button]',el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;}),'样板按钮实际位于可见顶层');
        assert.equal(await page.evaluate(() => document.fonts.check('900 90px "Mitu Rounded"', '第2关')), true);
        const evidence = process.env.PIG_UI_EVIDENCE || '/tmp/mitu-reference-ui'; mkdirSync(evidence, { recursive:true });
        await page.screenshot({ path:path.join(evidence,'reference-dom-1448x1086.png') });
        writeFileSync(path.join(evidence,'reference-metrics.json'), JSON.stringify(metrics,null,2));
        // 确认是可编辑的真实控件，四格状态互不覆盖。
        await page.click('.reference-full [type="text"]'); await page.$eval('.reference-full [type="text"]', el => el.value = '我的地图');
        assert.equal(await page.$$eval('.reference-full [type="text"]', nodes => nodes.filter(el => el.value === '我的地图').length),1);
        // 小屏直接挂载同源四格控件，定位和内容宽度不依赖软件 WebGL 帧率。
        await page.evaluate(async()=>{
            const {createReferenceSample}=await import('./ui-components.mjs?v=20261126i');
            const board=document.querySelector('#referenceBoard');board.replaceChildren();board.style.gridTemplateColumns='1fr 1fr';board.style.gridTemplateRows='1fr 1fr';
            for(let i=0;i<4;i++){const cell=document.createElement('section');cell.className='debug-sample-cell';const card=createReferenceSample('春 · 晴 · 早');card.classList.add('debug-ui-sample');cell.append(card);board.append(cell);}
        });
        for(const viewport of [{width:1100,height:850},{width:390,height:844},{width:320,height:568},{width:568,height:320}]) {
            await page.setViewport(viewport);
            const bounds=await page.$$eval('.debug-ui-sample',nodes=>nodes.map(el=>{const c=el.getBoundingClientRect(),p=el.parentElement.getBoundingClientRect();return {inside:c.x>=p.x&&c.right<=p.right+1&&c.y>=p.y&&c.bottom<=p.bottom+1,overflow:el.scrollWidth-el.clientWidth};}));
            assert.ok(bounds.every(b=>b.inside&&b.overflow<=1),JSON.stringify({viewport,bounds}));
        }
        // 新字体下载失败时仍可进入菜单，避免自托管字体引入空白字或阻塞加载。
        await page.setRequestInterception(true); let failedFonts=0;
        page.on('request', request => { if(request.url().endsWith('.woff2')) { failedFonts++;request.abort(); } else request.continue(); });
        await page.reload();await page.waitForFunction(()=>document.querySelector('#startupScreen')?.dataset.phase==='ready');
        await page.evaluate(()=>document.fonts.ready);
        assert.ok(failedFonts>=1);
        assert.ok(await page.$eval('.startup-brand',el=>el.textContent==='迷途猪'&&el.getBoundingClientRect().width>100));
        assert.equal(await page.evaluate(()=>document.fonts.check('900 90px "Mitu Rounded"','迷途猪')),false);
        assert.deepEqual(textureRequests, [], '水彩不请求外部图片');assert.deepEqual(errors, []); t.diagnostic(evidence);
    } finally { await closeBrowser(browser); server.kill('SIGTERM'); }
});

test('HUD 大字布局、版本信息、竖屏暂停与矮横屏浮层不重叠', {timeout:90000}, async t=>{
    if(!existsSync('/usr/bin/chromium')) {t.skip('需要 Chromium');return;}
    const port=26700+Math.floor(Math.random()*200),server=spawn(process.execPath,['scripts/serve-pig-level.js'],{env:{...process.env,PIG_LEVEL_PORT:String(port)},stdio:'pipe'});let browser;
    try {
        await new Promise((resolve,reject)=>{server.stdout.once('data',resolve);server.once('error',reject);});
        browser=await require('puppeteer-core').launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
        const page=await browser.newPage();await page.goto('http://127.0.0.1:'+port+'/?view=2d');
        await page.waitForFunction(()=>document.querySelector('#startupScreen')?.dataset.phase==='ready');
        await page.evaluate(async()=>{
            document.body.classList.remove('startup-active');document.body.classList.add('mode-3d');document.querySelector('#startupScreen').hidden=true;
            const {createHoloUI}=await import('./3d/holo-ui.mjs?v=20261126i');
            window.layoutHud=createHoloUI({levels:[1,2],levelId:2});window.layoutHud.sync({levelId:2,campaign:'original',remaining:61,ropeText:'绳子尚未解开，需要先让剪刀离场',statusText:'点击动物，找出可以直接离开的动作。'});
            await document.fonts.ready;
        });
        for(const viewport of [{width:1100,height:850},{width:390,height:844},{width:320,height:568},{width:568,height:320},{width:844,height:390}]) {
            await page.setViewport(viewport);
            const r=await page.evaluate(()=>{
                const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,bottom:r.bottom,right:r.right};};
                return {top:rect('.hud-top'),bottom:rect('.hud-bottom'),pause:rect('.hud-pause'),campaign:document.querySelector('[data-ui="remain"]').textContent};
            });
            assert.ok(r.top.bottom<=r.bottom.y,'上下操作浮层不重叠 '+JSON.stringify({viewport,r}));
            if(viewport.width<viewport.height) assert.ok(r.pause.y>=r.top.bottom&&r.pause.bottom<r.bottom.y,'竖屏暂停位于关卡信息之后');
            assert.ok(r.campaign.startsWith('原版'));
        }
        await page.setViewport({width:320,height:568});
        const longTitle=await page.evaluate(()=>{
            window.layoutHud.sync({customLevel:true,levelTitle:'我的水彩迷途关卡'.repeat(8)});
            const title=document.querySelector('.hud-level-title'),top=document.querySelector('.hud-top').getBoundingClientRect(),bottom=document.querySelector('.hud-bottom').getBoundingClientRect();
            return {scrolls:title.scrollHeight>title.clientHeight,inside:top.bottom<bottom.y};
        });
        assert.ok(longTitle.scrolls&&longTitle.inside,'长标题保留大字且不会挤出操作区');
        await page.evaluate(()=>window.layoutHud.dispose());assert.equal(await page.$$eval('.game-hud',n=>n.length),0);
    } finally {await closeBrowser(browser);server.kill('SIGTERM');}
});
