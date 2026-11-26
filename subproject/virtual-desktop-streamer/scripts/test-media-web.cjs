const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const puppeteer = require('puppeteer');

async function main() {
  const [url, tokenPath] = process.argv.slice(2);
  if (!url || !tokenPath) throw new Error('用法：npm run test:media:web -- <插件网页 URL> <私有令牌文件>');
  let token = (await fs.readFile(tokenPath, 'utf8')).trim();
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  let page;
  try {
    page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.evaluateOnNewDocument(() => {
      // 只保留固定自测输入和帧计数，认证帧、令牌以及系统音频内容不进入报告。
      window.mediaTest = { inputs: [], releases: 0, binaryBytes: 0, scheduled: 0, replies: [] };
      const NativeSocket = window.WebSocket;
      window.WebSocket = class extends NativeSocket {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', event => {
            if (typeof event.data !== 'string') { window.mediaTest.binaryBytes += event.data.byteLength; return; }
            try { window.mediaTest.replies.push(JSON.parse(event.data).type); } catch { /* 页面负责拒绝非法 JSON。 */ }
          });
        }
        send(data) {
          const message = JSON.parse(data);
          if (message.type === 'input.send') window.mediaTest.inputs.push(message);
          if (message.type === 'input.release') window.mediaTest.releases++;
          super.send(data);
        }
      };
      const createSource = AudioContext.prototype.createBufferSource;
      AudioContext.prototype.createBufferSource = function (...args) {
        const source = createSource.apply(this, args);
        const start = source.start.bind(source);
        source.start = (...values) => { window.mediaTest.scheduled++; return start(...values); };
        return source;
      };
    });
    const response = await page.goto(url);
    assert.equal(response.status(), 200);
    await page.type('#token', 'wrong-token-00000000000000000000000000');
    await page.click('#connect');
    await page.waitForFunction(() => !document.querySelector('#connect').disabled);
    assert.equal(await page.evaluate(() => window.mediaTest.replies.includes('session.error')), true);
    await page.type('#token', token);
    token = null;
    await page.click('#connect');
    await page.waitForFunction(() => !document.querySelector('#disconnect').disabled);
    assert.equal(await page.$eval('#token', element => element.value), '');
    await page.click('#audio');
    await page.waitForFunction(() => window.mediaTest.replies.includes('audio.ready') && window.mediaTest.binaryBytes >= 4096 && window.mediaTest.scheduled > 0, { timeout: 15000 });
    await page.click('[data-button="4096"]');
    await page.waitForFunction(() => window.mediaTest.inputs.some(value => value.kind === 'Gamepad' && value.buttons === 4096));
    await page.$eval('#leftStick', element => element.scrollIntoView({ block: 'center' }));
    const stick = await page.$eval('#leftStick', element => { const box = element.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; });
    await page.mouse.move(stick.x, stick.y); await page.mouse.down();
    await page.mouse.move(stick.x + 50, stick.y - 30); await page.mouse.up();
    assert.equal(await page.evaluate(() => window.mediaTest.inputs.some(value => value.leftX > 10000 && value.leftY > 5000)), true);
    await page.$eval('#rightTrigger', element => { element.value = '170'; element.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await page.evaluate(() => window.mediaTest.inputs.some(value => value.rightTrigger === 170)), true);
    await page.click('#keyboard'); await page.focus('#pad');
    await page.keyboard.down('F15'); await page.keyboard.up('F15');
    assert.equal(await page.evaluate(() => window.mediaTest.inputs.some(value => value.kind === 'KeyDown' && value.code === 126)), true);
    const releases = await page.evaluate(() => window.mediaTest.releases);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    assert.equal(await page.evaluate(() => window.mediaTest.releases), releases + 1);
    await page.click('#disconnect');
    await page.waitForFunction(() => !document.querySelector('#connect').disabled);
    assert.equal(await page.$eval('#gamepad', element => element.disabled), true);
    assert.deepEqual(await page.evaluate(() => ({ local: Object.keys(localStorage).filter(key => !['vd.address','vd.mac','vd.account'].includes(key)), session: sessionStorage.length })), { local: [], session: 0 });
    await page.setViewport({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    const counts = await page.evaluate(() => ({ binaryBytes: window.mediaTest.binaryBytes, scheduled: window.mediaTest.scheduled, inputMessages: window.mediaTest.inputs.length, releases: window.mediaTest.releases }));
    console.log(JSON.stringify({ passed: true, url, checks: ['wrong-token', 'cross-port-authentication', 'web-audio-pcm', 'gamepad-buttons-sticks-triggers', 'keyboard', 'blur-release', 'disconnect', 'no-token-storage', 'mobile-layout'], ...counts }));
  } catch (error) {
    // 只输出类型和计数，系统音频数据及认证信息均不写入诊断。
    if (page) {
      const state = await page.evaluate(() => ({ status: document.querySelector('#status')?.textContent, bytes: window.mediaTest?.binaryBytes, scheduled: window.mediaTest?.scheduled, replies: window.mediaTest?.replies }));
      console.error(JSON.stringify(state));
    }
    throw error;
  } finally { token = null; await browser.close(); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
