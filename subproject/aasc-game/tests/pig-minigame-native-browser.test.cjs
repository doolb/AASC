const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const puppeteer = require('puppeteer');
const output = path.resolve(__dirname, '../dist/pig-minigame');
test('无 DOM 的 wx 宿主分支使用真实离屏 WebGL 绘制', { timeout: 120000 }, async t => {
    const evidence = process.env.PIG_TEST_EVIDENCE_DIR || '/home/as/.cache/pig-minigame-transition-20261127'; await fs.mkdir(evidence, { recursive: true });
    const userDataDir = await fs.mkdtemp(path.join(evidence, 'native-chromium-'));
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, userDataDir, env: { ...process.env, TMPDIR: '/home/as/.cache' },
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    t.after(async () => {
        // 只处理本测试启动的浏览器，避免软件GPU退出挂起掩盖已完成的业务断言。
        const shutdown = setTimeout(() => browser.process()?.kill('SIGKILL'), 5000);
        try { await browser.close(); } finally { clearTimeout(shutdown); }
    }); const page = await browser.newPage();
    // Worker 中没有 document/window，使用真实离屏 WebGL 检查 wx 宿主分支，避免仅测浏览器分支。
    const bundle = await fs.readFile(path.join(output, 'game.js'), 'utf8');
    const native = await page.evaluate(async bundle => {
        const setup = `Object.hasOwn=undefined;globalThis.AbortController=undefined;globalThis.DOMException=undefined;postMessage({stage:'setup'});let count=0,draws=0,main=null,store={},failure=null,touch=null;const labels=new Map();const create=()=>{const c=new OffscreenCanvas(390,844);if(!count++)main=c;{const original=c.getContext.bind(c);c.getContext=(type,...args)=>{const gl=original(type,...args);if(gl&&type==='2d'){const fill=gl.fillText.bind(gl);gl.fillText=(label,x,y,...rest)=>{labels.set(String(label),{x,y});return fill(label,x,y,...rest)}}if(gl&&type.startsWith('webgl')){for(const name of ['drawElements','drawArrays']){const method=gl[name].bind(gl);gl[name]=(...a)=>{draws++;return method(...a)}}}return gl}}return c};globalThis.requestAnimationFrame=fn=>setTimeout(()=>fn(performance.now()),30);globalThis.cancelAnimationFrame=clearTimeout;globalThis.wx={createCanvas:create,getWindowInfo:()=>({windowWidth:390,windowHeight:844,pixelRatio:1,screenHeight:844}),getStorageSync:key=>store[key],setStorageSync:(key,value)=>store[key]=value,onTouchEnd(fn){touch=fn},offTouchEnd(){touch=null},onHide(){},offHide(){},onShow(){},offShow(){},onWindowResize(){},offWindowResize(){},showModal:value=>failure=value};`;
        const end = `;postMessage({stage:'initialized'});(async()=>{
            const wait=async check=>{for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,50))}throw new Error('等待原生控件超时')};
            const tap=label=>{const p=labels.get(label);if(!p||!touch)throw new Error('原生控件不存在:'+label);touch({changedTouches:[{clientX:p.x,clientY:p.y}]})};
            await wait(()=>touch&&labels.has('出发吧'));tap('出发吧');tap('关卡');tap('2');
            tap('关卡');tap('3');
            await wait(()=>store['mitu.minigame.progress.v1']&&JSON.parse(store['mitu.minigame.progress.v1']).levelId===3);
            await new Promise(r=>setTimeout(r,1200));
            postMessage({draws,canvases:count,failure,dom:typeof document,abortGlobal:typeof AbortController,checkpoint:JSON.parse(store['mitu.minigame.progress.v1']).levelId});
        })().catch(error=>postMessage({failure:String(error)}));`;

        return await new Promise((resolve, reject) => {
            const url = URL.createObjectURL(new Blob([setup, bundle, end], { type: 'text/javascript' })), worker = new Worker(url);
            const stages = []; const timeout = setTimeout(() => { worker.terminate(); reject(new Error('无 DOM 宿主验证超时：' + stages.join(','))); }, 45000);
            worker.onmessage = event => { if(event.data.stage){stages.push(event.data.stage);return;} clearTimeout(timeout); worker.terminate(); URL.revokeObjectURL(url); resolve(event.data); };
            worker.onerror = event => { clearTimeout(timeout); worker.terminate(); reject(new Error(event.message)); };
        });
    }, bundle);
    await fs.writeFile(path.join(evidence, 'native-host.json'), JSON.stringify(native, null, 2));
    assert.equal(native.dom, 'undefined', JSON.stringify(native)); assert.equal(native.abortGlobal, 'undefined'); assert.equal(native.failure, null); assert.equal(native.checkpoint, 3); assert.ok(native.draws > 0);
});
