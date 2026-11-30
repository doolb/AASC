'use strict';
// 可选实机测试：使用临时令牌、真实浏览器和 X11 桌面，只接收画面，不注入输入。
const crypto = require('node:crypto');
const { once } = require('node:events');
const puppeteer = require('puppeteer-core');
const { createServer } = require('../server');
const x11 = require('../x11');

(async () => {
  x11.configureAuthorities(process.env.AASC_XAUTHORITY_MAP);
  const token = crypto.randomBytes(24).toString('hex');
  const server = createServer({ token });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, protocolTimeout: 90000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const page = await browser.newPage();
    page.on('pageerror', error => console.error(`页面错误：${error.message}`));
    await page.goto(`http://127.0.0.1:${server.address().port}`, { waitUntil: 'load' });
    await page.type('#token', token); await page.click('#login-form button');
    await page.waitForFunction(() => !document.querySelector('#session-panel').hidden);
    await page.waitForFunction(() => document.querySelector('#monitor').value !== '', { timeout: 30000 });
    await page.select('#encoder', 'gpu');
    await page.click('#connect');
    try { await page.waitForFunction(() => document.querySelector('#desktop').naturalWidth > 0 && document.querySelector('#status').textContent === '画面已连接', { timeout: 60000 }); }
    catch (error) { throw new Error(`等待首帧失败：${await page.$eval('#error', element => element.textContent)}；${error.message}`); }
    await page.waitForFunction(() => !document.querySelector('#mobile-keyboard-button').disabled);
    await page.click('#mobile-keyboard-button');
    await page.waitForFunction(() => !document.querySelector('#touch-keyboard').hidden);
    console.log('PASS 浏览器登录、显示器列表与 VA-API 画面');
    await page.$eval('#display', element => { element.value = ':1'; });
    await page.click('#load-monitors');
    await page.waitForFunction(() => [...document.querySelector('#monitor').options].some(option => option.value === 'VNC-0'));
    await page.select('#encoder', 'cpu');
    await page.click('#connect');
    await page.waitForFunction(() => document.querySelector('#detail').textContent.includes(':1') && document.querySelector('#status').textContent === '画面已连接', { timeout: 25000 });
    console.log('PASS 浏览器从 :0 切换到 :1 CPU 画面');
    await page.click('#disconnect');
    await page.waitForFunction(() => document.querySelector('#status').textContent === '已断开');
  } finally { if (browser) await browser.close(); server.shutdown(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
