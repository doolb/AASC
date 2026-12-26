'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const closeBrowser = require('./pig-browser-cleanup.cjs');
// 保持用例进程直到异步浏览器启动/退出完成，兼容新版Node的测试隔离调度。
const keepAlive = setInterval(() => {}, 1000); test.after(() => clearInterval(keepAlive));
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');

test('纯代码水彩真实像素可读、有界缓存、模式所有权与无画布回退', { timeout: 120000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const port = 25200 + Math.floor(Math.random() * 300), errors = [];
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await require('puppeteer-core').launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        const page = await browser.newPage(); page.on('pageerror', error => errors.push(error.message));
        const url = 'http://127.0.0.1:' + port + '/?level=2&view=2d'; await page.goto(url);
        await page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready');
        const result = await page.evaluate(async () => {
            // 二维页只允许启动插画占用一张 DOM 画布，切换主题不得创建或替换画布。
            const artwork = document.querySelector('#startupScreen > canvas.startup-spine');
            const theme = await import('./ui-theme.mjs?v=20261127c'), root = document.documentElement;
            const css = key => getComputedStyle(root).getPropertyValue(key).trim();
            const image = async key => { const img = new Image(); img.src = css(key).slice(5, -2); await img.decode(); return img; };
            const c = document.createElement('canvas'); c.width = 362; c.height = 272; const ctx = c.getContext('2d');
            const lum = rgb => rgb.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
            const ink = value => value.slice(1,7).match(/../g).map(v => parseInt(v, 16));
            theme.setGameTheme({season:'spring',weather:'sunny',timeSlot:'noon'});const original=css('--watercolor-texture');
            let minimum = 100, controlMinimum = 100, largeMinimum = 100, worst = null, primaryWorst = null, changedPixels = 0;
            const draw = (img, position, veil, wash) => {
                ctx.clearRect(0,0,c.width,c.height);
                ctx.drawImage(img,0,0,c.width,c.height);
                ctx.fillStyle=veil; ctx.fillRect(0,0,c.width,c.height);
                if (wash) { ctx.fillStyle=wash; ctx.fillRect(0,0,c.width,c.height); }
                return ctx.getImageData(0,0,c.width,c.height).data;
            };
            for (const season of ['spring','summer','autumn','winter']) for (const weather of ['sunny','cloudy','rain']) for (const timeSlot of ['morning','noon','evening','night']) {
                theme.setGameTheme({ season,weather,timeSlot });
                const paper=await image('--watercolor-texture'),nightPaper=await image('--watercolor-night-texture'),primary=await image('--primary-texture');
                ctx.clearRect(0,0,c.width,c.height);ctx.drawImage(paper,0,0,c.width,c.height);
                ctx.globalAlpha=Number(css('--neo-night-mix'));ctx.drawImage(nightPaper,0,0,c.width,c.height);ctx.globalAlpha=1;
                ctx.fillStyle=css('--neo-paper-veil');ctx.fillRect(0,0,c.width,c.height);
                ctx.fillStyle=css('--neo-weather-wash');ctx.fillRect(0,0,c.width,c.height);
                const pixels=ctx.getImageData(0,0,c.width,c.height).data;
                for (const key of ['--neo-text','--neo-muted','--neo-danger']) {
                    const a=lum(ink(css(key)));
                    for (let p=0;p<pixels.length;p+=116) {
                        const b=lum([pixels[p],pixels[p+1],pixels[p+2]]),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
                        if(ratio<minimum) { minimum=ratio;worst={season,weather,timeSlot,key}; }
                    }
                }
                const base=ink(css('--neo-surface'));
                changedPixels+=pixels.reduce((n,v,i)=>n+(i%4<3&&Math.abs(v-base[i%4])>3?1:0),0);
                const control=await image('--control-texture');
                const controlPixels=draw(control,css('--neo-control-position'),css('--neo-control-veil'));
                const controlInk=lum(ink(css('--neo-control-ink')));
                for(let i=0;i<controlPixels.length;i+=116) {
                    const b=lum([controlPixels[i],controlPixels[i+1],controlPixels[i+2]]);
                    controlMinimum=Math.min(controlMinimum,(Math.max(controlInk,b)+.05)/(Math.min(controlInk,b)+.05));
                }
                const p=draw(primary,css('--neo-primary-position'),css('--neo-primary-veil'));
                const a=lum(ink(css('--neo-on-accent')));
                for(let i=0;i<p.length;i+=116) {
                    const b=lum([p[i],p[i+1],p[i+2]]),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
                    if(ratio<largeMinimum) { largeMinimum=ratio;primaryWorst={season,weather,timeSlot}; }
                }
            }
            theme.setGameTheme({season:'spring',weather:'sunny',timeSlot:'noon'});
            const deterministic=original===css('--watercolor-texture');
            const count=theme.getThemeState().generated;
            for(let i=0;i<48;i++) theme.setGameTheme({season:'spring',weather:'sunny',dayPhase:i/48});
            const reused=count===theme.getThemeState().generated;
            const a=theme.acquireUiTheme({season:'winter',timeSlot:'night'}),b=theme.acquireUiTheme({season:'summer',timeSlot:'noon'});
            a.update({season:'autumn'});a.release();a.release(); const topKept=root.dataset.themeSeason==='summer';
            theme.setGameTheme({season:'autumn',weather:'rain',timeSlot:'evening'});b.release();
            const canvases = document.querySelectorAll('canvas');
            return {minimum,controlMinimum,largeMinimum,worst,primaryWorst,changedPixels,deterministic,reused,topKept,restored:theme.getThemeState(),
                onlyArtwork: canvases.length === 1 && canvases[0] === artwork};
        });
        assert.ok(result.minimum >= 4.5, JSON.stringify(result));
        assert.ok(result.controlMinimum>=4.5, '浅色控件实际纸纹对比：'+JSON.stringify(result));
        assert.ok(result.largeMinimum >= 3, '大号粗体主动作实际纹理对比：'+JSON.stringify(result));
        assert.ok(result.changedPixels>10000 && result.deterministic && result.reused && result.restored.generated>0 && result.restored.cachedTextures<=8);
        assert.ok(result.topKept && result.restored.overrides===0 && result.restored.key===result.restored.baseKey);
        assert.equal(result.onlyArtwork,true,'二维页只保留原有的启动插画画布');
        const fallback=await page.evaluate(async()=>{
            const old=HTMLCanvasElement.prototype.getContext;
            try {
                HTMLCanvasElement.prototype.getContext=()=>null;
                const theme=await import('./ui-theme.mjs?canvas-failure');theme.initializeUiTheme();
                const s=getComputedStyle(document.documentElement);
                return {failed:theme.getThemeState().failed,texture:s.getPropertyValue('--watercolor-texture').trim(),contrast:theme.contrast(s.getPropertyValue('--neo-text').trim(),s.getPropertyValue('--neo-surface').trim())};
            } finally {HTMLCanvasElement.prototype.getContext=old;}
        });
        assert.ok(fallback.failed && fallback.texture==='none' && fallback.contrast>=4.5);assert.deepEqual(errors,[]);t.diagnostic(JSON.stringify(result));
    } finally { await closeBrowser(browser);server.kill('SIGTERM'); }
});

test('三圈时钟选中悬停在全部环境保持文字可读', { timeout: 120000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const port = 25600 + Math.floor(Math.random() * 300);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await require('puppeteer-core').launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        const page = await browser.newPage(); await page.setViewport({ width: 1100, height: 850 });
        await page.goto('http://127.0.0.1:' + port + '/?view=2d');
        await page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready');
        // 直接挂载实际 DOM HUD，避免可读性回归依赖软件 WebGL 的帧率。
        await page.evaluate(async () => {
            document.body.classList.remove('startup-active'); document.body.classList.add('mode-3d');
            document.querySelector('#startupScreen').hidden = true;
            const { createHoloUI } = await import('./3d/holo-ui.mjs?v=20261126i');
            window.hoverHud = createHoloUI({ levels: [1], levelId: 1 });
            document.querySelector('[data-ui="settings-toggle"]').click();
        });
        let minimum = Infinity;
        for (const season of ['spring', 'summer', 'autumn', 'winter']) for (const weather of ['sunny', 'cloudy', 'rain']) {
            for (const [index, timeSlot] of ['morning', 'noon', 'evening', 'night'].entries()) {
                await page.evaluate(env => window.hoverHud.sync(env), { season, weather, timeSlot, dayPhase: index / 4 });
                for (const name of ['season-' + season, 'weather-' + weather, 'time-' + timeSlot]) {
                    const p = await page.evaluate(key => window.hoverHud.getButtonScreen(key), name);
                    await page.mouse.move(p.x, p.y);
                    const result = await page.$eval(`[data-ui="${name}"]`, el => {
                        const lum = color => color.match(/[\d.]+/g).slice(0, 3).map(Number).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((a, n, i) => a + n * [.2126, .7152, .0722][i], 0);
                        const s = getComputedStyle(el), a = lum(s.color), b = lum(s.backgroundColor);
                        return { hovered: el.matches(':hover'), selected: el.getAttribute('aria-pressed'), contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
                    });
                    assert.ok(result.hovered && result.selected === 'true', name + ' 必须真实悬停在选中扇区');
                    minimum = Math.min(minimum, result.contrast);
                    assert.ok(result.contrast >= 4.5, JSON.stringify({ season, weather, timeSlot, name, ...result }));
                }
            }
        }
        await page.evaluate(() => window.hoverHud.dispose());
        assert.equal(await page.$$eval('.game-hud', nodes => nodes.length), 0);
        t.diagnostic('144 次真实扇区悬停最低文字对比 ' + minimum.toFixed(3));
    } finally { await closeBrowser(browser); server.kill('SIGTERM'); }
});
