const {installRefreshProbe, advanceRefresh} = require('./dashboard-timer-probe.cjs');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const readline = require('node:readline');
const fs = require('node:fs/promises');
const puppeteer = require('puppeteer');

async function main() {
  const host = spawn('dotnet', ['run', '--project', 'tests/HostTests/HostTests.csproj', '-c', 'Release', '--no-build', '--', '--serve-dashboard'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let browser;
  const lines = readline.createInterface({ input: host.stdout });
  try {
    const ready = new Promise((resolve, reject) => {
      lines.on('line', line => {
        try { resolve(JSON.parse(line)); } catch { /* 编译工具的非 JSON 提示不作为服务就绪。 */ }
      });
      host.once('error', reject);
      host.once('exit', code => reject(new Error('测试 Host 提前退出：' + code)));
    });
    const fixture = await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error('等待 Host 超时')), 15000).unref())]);
    // DOM 回归使用软件渲染，避免测试机图形驱动干扰页面导航与退出。
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox','--no-proxy-server','--disable-gpu'] });
    const page = await browser.newPage();
    await installRefreshProbe(page);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(fixture.url);
    assert.equal(new URL(page.url()).pathname, '/web/plugin-dashboard/');
    assert.equal(await page.$eval('#dashboard', el => el.hidden), true);
    await page.type('#token', 'wrong-token-00000000000000000000000000');
    await page.click('#connect');
    await page.waitForFunction(() => document.querySelector('#message').textContent.includes('令牌无效'));
    await page.type('#token', fixture.token);
    await page.click('#connect');
    await page.waitForSelector('#dashboard:not([hidden])');
    assert.equal(await page.$eval('#token', el => el.value), '');
    assert.equal(await page.$$eval('#plugins tr', rows => rows.length), 2);
    assert.equal(await page.$eval('#installedCount', el => el.textContent), '2');
    assert.equal(await page.$eval('#runningCount', el => el.textContent), '1');
    assert.deepEqual(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })), { local: 0, session: 0 });
    const response = await fetch(fixture.url + 'plugins/example/enable', { method: 'POST', headers: { Authorization: 'Bearer ' + fixture.token }, body: JSON.stringify({ type: 'plugin.enable' }) });
    assert.equal(response.status, 200);
    await advanceRefresh(page);
    await page.waitForFunction(() => document.querySelector('#runningCount').textContent === '2', { timeout: 8000 });
    // 注入恶意状态与网络故障验证前端展示，不改变服务端的状态契约。
    await page.setRequestInterception(true);
    let mode = 'xss';
    const intercept = request => {
      if (!request.url().endsWith('/plugins')) { request.continue(); return; }
      if (mode === 'offline') { request.abort(); return; }
      request.respond({ status: mode === 'unauthorized' ? 401 : 200, contentType: 'application/json', body: JSON.stringify({ type: 'plugin.list', plugins: [{ id: '<img src=x onerror="window.injected=true">', installed: true, enabled: false, running: false, error: '<script>window.injected=true</script>' }] }) });
    };
    page.on('request', intercept);
    await page.click('#refresh');
    await page.waitForFunction(() => document.querySelector('#plugins').textContent.includes('<img'));
    assert.equal(await page.$('#plugins img'), null);
    assert.equal(await page.evaluate(() => window.injected), undefined);
    mode = 'offline';
    await page.click('#refresh');
    await page.waitForFunction(() => document.querySelector('#message').textContent.includes('连接失败'));
    assert.equal(await page.$$eval('#plugins tr', rows => rows.length), 0);
    mode = 'unauthorized';
    await page.click('#refresh');
    await page.waitForFunction(() => document.querySelector('#message').textContent.includes('令牌无效'));
    assert.equal(await page.$eval('#dashboard', el => el.hidden), true);
    page.off('request', intercept);
    await page.setRequestInterception(false);
    await page.type('#token', fixture.token);
    await page.click('#connect');
    await page.waitForSelector('#dashboard:not([hidden])');
    await fs.mkdir('artifacts', { recursive: true });
    await page.screenshot({ path: 'artifacts/dashboard-browser.png', fullPage: true });
    await page.setViewport({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.click('#logout');
    assert.equal(await page.$eval('#dashboard', el => el.hidden), true);
    await page.reload();
    assert.equal(await page.$eval('#dashboard', el => el.hidden), true);
    // 回环入口自动加载，令牌只在主动点击后读取；离开/隐藏后清空。
    await page.goto(fixture.localUrl);
    await page.waitForSelector('#dashboard:not([hidden])');
    assert.equal(await page.$eval('#localToken', el => el.hidden), false);
    assert.equal(await page.$eval('#sharedToken', el => el.value), '');
    await page.click('#revealToken');
    await page.waitForSelector('#tokenDetails:not([hidden])');
    assert.equal(await page.$eval('#sharedToken', el => el.value), fixture.token);
    await page.click('#hideToken');
    assert.equal(await page.$eval('#sharedToken', el => el.value), '');
    assert.deepEqual(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })), { local: 0, session: 0 });
    await page.reload();
    await page.waitForSelector('#dashboard:not([hidden])');
    assert.equal(await page.$eval('#sharedToken', el => el.value), '');
    assert.deepEqual(errors, []);
    console.log('通过：真实 Host + Chromium 登录、认证失败、自动刷新、状态列、XSS、断线清理、令牌失效、退出及手机布局。');
  } finally {
    if (browser) await browser.close();
    lines.close();
    if (host.exitCode === null) {
      host.stdin.end('\n');
      const timeout = setTimeout(() => host.kill('SIGKILL'), 5000);
      await once(host, 'exit');
      clearTimeout(timeout);
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
