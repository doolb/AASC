'use strict';
// 真实浏览器配合输入替身验证触屏键盘，绝不向用户桌面注入事件。
const crypto = require('node:crypto');
const { once } = require('node:events');
const puppeteer = require('puppeteer-core');
const { createServer } = require('../server');
const events = [];
const pixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const backend = {
  validateDisplay(value) { if (value !== ':0') throw new Error('display 无效'); },
  async displays() { return [':0']; },
  async monitors() { return [{ name: 'TEST', x: 0, y: 0, width: 64, height: 64 }]; },
  startInput(_display, callbacks) { setImmediate(callbacks.ready); return { send(value) { events.push(value); }, async stop() {} }; },
  startCapture(_display, _monitor, _encoder, _quality, _fps, callbacks) { setTimeout(() => callbacks.frame(pixel), 100); return { async stop() {} }; }
};
(async () => {
  const token = crypto.randomBytes(24).toString('hex');
  const server = createServer({ token, backend }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, protocolTimeout: 90000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.type('#token', token); await page.click('#login-form button');
    await page.waitForFunction(() => document.querySelector('#monitor').value === 'TEST');
    await page.click('#connect');
    await page.waitForFunction(() => !document.querySelector('#mobile-keyboard-button').disabled, { timeout: 30000 });
    await page.click('#mobile-keyboard-button'); await page.type('#mobile-input', 'aB2');
    await page.keyboard.press('Backspace');
    for (let i = 0; i < 100 && events.length < 10; i++) await new Promise(resolve => setTimeout(resolve, 20));
    const pairs = events.filter(value => value.type === 'key').map(value => `${value.code}:${value.down}`);
    const expected = ['KeyA:true','KeyA:false','ShiftLeft:true','KeyB:true','KeyB:false','ShiftLeft:false','Digit2:true','Digit2:false','Backspace:true','Backspace:false'];
    if (expected.some((value, index) => pairs[index] !== value)) throw new Error('触屏键盘事件不正确：' + pairs.join(','));
    console.log('PASS 浏览器触屏键盘：大小写、数字和删除键');
  } finally { if (browser) await browser.close(); server.shutdown(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
