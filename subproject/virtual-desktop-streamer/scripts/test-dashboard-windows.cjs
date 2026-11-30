const {hostEndpoint} = require('./host-endpoint.cjs');
const {installRefreshProbe, advanceRefresh} = require('./dashboard-timer-probe.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const WebSocket = require('ws');

// 独立于页面的本机恢复路径；浏览器失败也不能把临时测试令牌留给用户。
async function restoreToken(port, token) {
  await new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('恢复令牌超时')); }, 12000);
    const finish = error => { clearTimeout(timer); socket.close(); error ? reject(error) : resolve(); };
    socket.on('open', () => socket.send(JSON.stringify({type:'session.authenticate',protocol:2,token:''})));
    socket.on('error', finish);
    socket.on('message', bytes => {
      try {
        const message = JSON.parse(bytes.toString());
        if (message.type === 'session.ready') socket.send(JSON.stringify({type:'config.set',scope:'host.auth',id:'browser-restore',token}));
        if (message.type === 'config.current' && message.scope === 'host.auth' && message.id === 'browser-restore') finish();
        if (message.type === 'session.error') finish(new Error('恢复令牌被拒绝'));
      } catch (error) { finish(error); }
    });
  });
}

async function main() {
  if (process.platform !== 'win32') throw new Error('此检查要求已经部署 Host 的 Windows。');
  const [reportPath, screenshotPath] = process.argv.slice(2);
  if (!reportPath || !screenshotPath) throw new Error('用法：npm run test:web:streamer:windows -- <报告路径> <截图路径>');
  let browser;
  let profile;
  let phase = 'configuration';
  let rows;
  let apiStatus;
  let originalToken;
  let mediaPort;
  let restoreRequired = false;
  try {
    const home = process.env.VD_PLUGIN_HOME || path.join(process.env.LOCALAPPDATA, 'AASC', 'VirtualDesktopStreamer');
    const config = JSON.parse(await fs.readFile(path.join(home, 'host.json'), 'utf8'));
    const token = await fs.readFile(path.join(home, 'admin-token.txt'), 'utf8');
    originalToken = token;
    mediaPort = JSON.parse(await fs.readFile(path.join(home, 'data', 'remote-gamepad', 'remote-gamepad.json'), 'utf8')).port;
    assert.equal(crypto.createHash('sha256').update(token).digest('hex'), config.tokenSha256);
    assert.equal(config.enabled, true);
    phase = 'unauthenticated-api';
    apiStatus = (await fetch(new URL('/plugins', hostEndpoint(config)))).status;
    assert.equal(apiStatus, 401);
    phase = 'browser-executable';
    const candidates = [process.env.VD_BROWSER_PATH, ...[process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES].filter(Boolean).map(folder => path.join(folder, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))].filter(Boolean);
    let executablePath;
    for (const file of candidates) {
      try { await fs.access(file); executablePath = file; break; } catch { /* 继续查找另一个系统安装目录。 */ }
    }
    if (!executablePath) throw new Error('找不到 Chromium 浏览器；可设置 VD_BROWSER_PATH。');
    profile = await fs.mkdtemp(path.join(os.tmpdir(), 'AascDashboardBrowser-'));
    phase = 'browser-launch';
    // 测试浏览器独立使用软件渲染，避开远程桌面/GPU 钩子导致的截图拼接异常。
    browser = await puppeteer.launch({ executablePath, headless: true, userDataDir: profile, browser: 'chrome', args: ['--disable-gpu'] });
    phase = 'browser-navigation';
    const page = await browser.newPage();
    await installRefreshProbe(page);
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(hostEndpoint(config));
    assert.equal(new URL(page.url()).pathname, '/web/plugin-dashboard/');
    await page.type('#token', token);
    await page.click('#connect');
    await page.waitForSelector('#dashboard:not([hidden])');
    phase = 'token-input-cleared';
    assert.equal(await page.$eval('#token', el => el.value), '');
    rows = await page.$$eval('#plugins tr', items => items.map(row => Array.from(row.cells, cell => cell.textContent)));
    phase = 'dashboard-status';
    const dashboard = rows.find(row => row[0] === 'plugin-dashboard');
    assert.deepEqual(dashboard?.slice(1, 4), ['是', '是', '是']);
    phase = 'automatic-refresh';
    const refreshed = page.waitForResponse(response => response.url().endsWith('/plugins') && response.status() === 200, { timeout: 8000 });
    await advanceRefresh(page);
    await refreshed;
    phase = 'custom-token-settings';
    restoreRequired = true;
    for (const proposed of ['x', '  中文 Token  ', 'q'.repeat(1024), token]) {
      await page.evaluate(value => {
        document.querySelector('#settingsMessage').textContent = '';
        document.querySelector('#newToken').value = value;
      }, proposed);
      await page.click('#saveToken');
      await page.waitForFunction(() => document.querySelector('#settingsMessage').textContent.startsWith('已保存。'));
      assert.equal(await page.$eval('#newToken', el => el.value), '');
      await page.waitForSelector('#dashboard:not([hidden])');
      const header = 'AascToken ' + Buffer.from(proposed, 'utf8').toString('base64');
      assert.equal((await fetch(new URL('/plugins', hostEndpoint(config)), {headers:{Authorization:header}})).status, 200);
      assert.deepEqual(await page.evaluate(() => ({local:localStorage.length,session:sessionStorage.length})), {local:0,session:0});
    }
    restoreRequired = false;
    await page.screenshot({ path: screenshotPath, fullPage: true });
    await page.click('#logout');
    phase = 'logout';
    assert.equal(await page.$eval('#dashboard', el => el.hidden), true);
    await fs.writeFile(reportPath, JSON.stringify({ passed: true, url: hostEndpoint(config), rows, authenticated: true, automaticRefresh: true, refreshIntervalMs: 180000, customTokenSettings: true, restored: true, logout: true }, null, 2));
    console.log('通过：Windows 实际 Streamer + Chromium 网页认证、插件状态、自动刷新和退出。');
  } catch (error) {
    // 报告只含错误类别，避免浏览器异常携带请求头或令牌。
    const detail = ['browser-launch', 'browser-executable'].includes(phase) ? error.message.slice(0, 1000) : undefined;
    await fs.writeFile(reportPath, JSON.stringify({ passed: false, error: error.name, phase, rows, apiStatus, detail }));
    throw new Error('Windows 网页检查失败：' + error.name);
  } finally {
    if (restoreRequired) await restoreToken(mediaPort, originalToken);
    if (browser) await browser.close();
    if (profile) await fs.rm(profile, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
