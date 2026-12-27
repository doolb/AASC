'use strict';
// 只在隔离的浏览器配置内访问本次用例的 file 页面，不读取真实宿主或用户的浏览器数据。
const puppeteer = require('puppeteer-core');
const { pathToFileURL } = require('node:url');
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');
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
  let stage = 'open';
  let faults = 0;
  async function open() {
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', () => { faults++; });
    await page.setViewport({ width: 1200, height: 840 });
    await page.goto(pathToFileURL(file).href);
    await page.waitForSelector('#status[data-online=yes]');
    assert(!fs.existsSync(file));
    assert(await page.$eval('#pin', node => /^[0-9a-f]{64}$/i.test(node.textContent)));
    return page;
  }
  async function capture(page, name) {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    // 只导出用例内生成的假身份的可见页面，绝不复制带凭据的 HTML。
    if (process.env.VD_PANEL_IMAGES)
      await page.screenshot({ path: path.join(process.env.VD_PANEL_IMAGES, 'panel-' + name + '.png'), fullPage: true });
  }
  try {
    let page = await open();
    process.stdout.write('ready\n');
    for (;;) {
      const cmd = await input.next();
      if (cmd.done) break;
      stage = cmd.value;
      switch (stage) {
        case 'start':
          await page.click('#receive');
          await page.waitForFunction(() => state.accepting);
          break;
        case 'deny':
          await page.waitForSelector('#deny', { visible: true });
          await page.click('#deny');
          await page.waitForFunction(() => !state.pending);
          break;
        case 'allow':
        case 'replace': {
          await page.waitForSelector('#allow', { visible: true });
          const applicant = await page.evaluate(() => state.pending.applicant.id);
          if (stage === 'replace') {
            await capture(page, 'wide');
            await page.setViewport({ width: 375, height: 740 });
            await capture(page, 'narrow');
            await page.evaluate(() => send('panel.allow', { id: state.pending.applicant.id, replace: '0'.repeat(32) }));
            await page.waitForFunction(() => document.getElementById('message').textContent.includes('已改变'));
            assert(await page.evaluate(() => state.clients.length === 1 && !!state.pending && !state.replacing));
          }
          await page.click('#allow');
          await page.waitForSelector('#confirm[open]');
          const prompt = await page.$eval('#accept', node => node.textContent);
          assert.equal(prompt, stage === 'replace' ? '确认交接' : '允许本次');
          await page.click('#cancel');
          await page.waitForFunction(() => !document.querySelector('#confirm').open && !request);
          assert.equal(await page.evaluate(() => state.pending.applicant.id), applicant);
          await page.click('#allow');
          await page.click('#accept');
          await page.waitForFunction(id => state.clients.length === 1 && state.clients[0].id === id, {}, applicant);
          await page.setViewport({ width: 1200, height: 840 });
          break;
        }
        case 'end':
          await page.click('#clients .client button');
          await page.click('#accept');
          await page.waitForFunction(() => !state.clients.length);
          break;
        case 'hide': {
          const other = await browser.newPage();
          await other.bringToFront();
          await page.waitForFunction(() => document.hidden && !state.accepting, { polling: 100 });
          await page.bringToFront();
          await other.close();
          await page.waitForFunction(() => !state.clients.length && !state.pending);
          break;
        }
        case 'close':
          await page.close();
          break;
        case 'reopen':
          page = await open();
          assert(await page.evaluate(() => !state.accepting && !state.pending && !state.clients.length));
          break;
        case 'finish':
          await page.close();
          return;
        default: throw new Error('unexpected_test_action');
      }
      assert.equal(faults, 0);
      process.stdout.write('ok\n');
    }
  } catch (error) {
    process.stderr.write('管理页自测失败 ' + stage + ' ' + error.name + ' ' +
      String(error.stack).split('\n').find(line => line.includes('panel-viewer.cjs:')) + '\n');
    throw error;
  } finally {
    pipe.close();
    process.stdin.destroy();
    await browser.close();
  }
}
run().catch(() => { process.exitCode = 1; });
