'use strict';
// 临时 Chromium 使用独立配置。标准输入输出只连接测试进程的匿名管道，不写日志或缓存媒体。
const puppeteer = require('puppeteer-core');
const { pathToFileURL } = require('node:url');
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const assert = require('node:assert/strict');

async function run() {
  const [file, profile] = process.argv.slice(2);
  assert(file && profile && !process.stdout.isTTY && !fs.existsSync(profile));
  const pipe = createInterface({ input: process.stdin, terminal: false });
  const input = pipe[Symbol.asyncIterator]();
  const browser = await puppeteer.launch({
    executablePath: process.env.VD_CHROMIUM || '/usr/bin/chromium',
    userDataDir: profile, headless: true, pipe: true,
    args: ['--disable-background-networking', '--no-first-run', '--disable-extensions', '--mute-audio',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    let faults = 0;
    page.on('pageerror', () => { faults++; });
    page.on('console', entry => {
      if (entry.type() === 'error') process.stderr.write('接收页控制台报告错误\n');
    });
    await page.goto(pathToFileURL(file).href);
    await page.waitForSelector('#mobileInvite', { visible: true });
    assert(!fs.existsSync(file));
    await page.click('#mobileInvite');
    await page.waitForFunction(() => document.querySelector('#mobileToken').value.length === 48);
    const invite = await page.$eval('#mobileToken', node => node.value);
    process.stdout.write(invite + '\n');
    await page.waitForSelector('#mobileAccept', { visible: true });
    const confirmation = await input.next();
    assert(!confirmation.done && /^\d{6}$/.test(confirmation.value));
    assert(confirmation.value === await page.$eval('#mobileCode', node => node.textContent));
    await page.click('#mobileAccept');
    await page.waitForFunction(() => {
      const counters = document.querySelector('#mobileCounters').textContent;
      const canvas = document.querySelector('#mobilePicture');
      return counters.includes('已绘制 1 帧') && counters.includes('0.1 秒') && canvas.width === 160 &&
        canvas.height === 96 && canvas.getContext('2d').getImageData(2,2,1,1).data[2] > 150;
    });
    assert.equal(faults, 0);
    process.stdout.write('frame-ok\n');
    const done = await input.next();
    assert.equal(done.value, 'end');
    await page.close();
  } finally { pipe.close(); await browser.close(); }
}
run().catch(error => {
  process.stderr.write('接收页自测失败 ' + error.name + ' ' + String(error.stack).split('\n').find(line => line.includes('mobile-viewer.cjs:')) + '\n');
  process.exitCode = 1;
  process.stdin.destroy();
});
