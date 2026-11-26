const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

async function main() {
  if (process.platform !== 'win32') throw new Error('此检查要求已经部署 Host 的 Windows。');
  const [reportPath, screenshotPath] = process.argv.slice(2);
  if (!reportPath || !screenshotPath) throw new Error('用法：npm run test:web:streamer:windows -- <报告路径> <截图路径>');
  let browser;
  let profile;
  let phase = 'configuration';
  let rows;
  let apiStatus;
  try {
    const home = process.env.VD_PLUGIN_HOME || path.join(process.env.LOCALAPPDATA, 'AASC', 'VirtualDesktopStreamer');
    const config = JSON.parse(await fs.readFile(path.join(home, 'host.json'), 'utf8'));
    const token = (await fs.readFile(path.join(home, 'admin-token.txt'), 'utf8')).trim();
    assert.equal(crypto.createHash('sha256').update(token).digest('hex'), config.tokenSha256);
    assert.equal(config.enabled, true);
    phase = 'unauthenticated-api';
    apiStatus = (await fetch(new URL('/plugins', config.prefix))).status;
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
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(config.prefix);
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
    await page.waitForResponse(response => response.url().endsWith('/plugins') && response.status() === 200, { timeout: 8000 });
    await page.screenshot({ path: screenshotPath, fullPage: true });
    await page.click('#logout');
    phase = 'logout';
    assert.equal(await page.$eval('#dashboard', el => el.hidden), true);
    await fs.writeFile(reportPath, JSON.stringify({ passed: true, url: config.prefix, rows, authenticated: true, automaticRefresh: true, logout: true }, null, 2));
    console.log('通过：Windows 实际 Streamer + Chromium 网页认证、插件状态、自动刷新和退出。');
  } catch (error) {
    // 报告只含错误类别，避免浏览器异常携带请求头或令牌。
    const detail = ['browser-launch', 'browser-executable'].includes(phase) ? error.message.slice(0, 1000) : undefined;
    await fs.writeFile(reportPath, JSON.stringify({ passed: false, error: error.name, phase, rows, apiStatus, detail }));
    throw new Error('Windows 网页检查失败：' + error.name);
  } finally {
    if (browser) await browser.close();
    if (profile) await fs.rm(profile, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
