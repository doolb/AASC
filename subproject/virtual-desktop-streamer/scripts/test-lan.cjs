const {installRefreshProbe, advanceRefresh} = require('./dashboard-timer-probe.cjs');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

async function main() {
  const [base, tokenPath] = process.argv.slice(2);
  if (!base || !tokenPath) throw new Error('用法：npm run test:lan -- <管理地址> <私有令牌文件>');
  const token = (await fs.readFile(tokenPath, 'utf8'));
  let browser;
  try {
    const pageResponse = await fetch(new URL('/web/plugin-dashboard/', base), { signal: AbortSignal.timeout(8000) });
    assert.equal(pageResponse.status, 200);
    assert.ok((await pageResponse.text()).includes('插件运行状态'));
    for (const headers of [{}, { Authorization: 'Bearer ' + 'x'.repeat(64) }]) {
      const response = await fetch(new URL('/plugins', base), { headers, signal: AbortSignal.timeout(8000) });
      assert.equal(response.status, 401);
      assert.equal(response.headers.get('www-authenticate'), 'Bearer');
      assert.equal((await response.json()).error, 'unauthorized');
    }
    const response = await fetch(new URL('/plugins', base), { headers: { Authorization: 'AascToken ' + Buffer.from(token, 'utf8').toString('base64') }, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.equal(state.type, 'plugin.list');
    const dashboard = state.plugins.find(plugin => plugin.id === 'plugin-dashboard');
    assert.ok(dashboard?.installed && dashboard.enabled && dashboard.running && !dashboard.error);
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    await installRefreshProbe(page);
    await page.goto(base);
    await page.type('#token', token);
    await page.click('#connect');
    await page.waitForSelector('#dashboard:not([hidden])');
    assert.equal(await page.$eval('#token', element => element.value), '');
    assert.ok(await page.$$eval('#plugins tr', rows => rows.some(row => row.cells[0].textContent === 'plugin-dashboard' && row.cells[3].textContent === '是')));
    const refreshed = page.waitForResponse(reply => new URL(reply.url()).pathname === '/plugins' && reply.status() === 200, { timeout: 8000 });
    await advanceRefresh(page);
    await refreshed;
    await page.click('#logout');
    assert.equal(await page.$eval('#dashboard', element => element.hidden), true);
    console.log('通过：局域网页面 200，无令牌/错误令牌 401，认证状态 200，真实浏览器登录、运行状态、自动刷新和退出。');
    console.log(JSON.stringify({ url: base, plugins: state.plugins }));
  } finally {
    if (browser) await browser.close();
  }
}

// 不打印包含请求头或页面参数的原始异常，以免泄露测试凭据。
main().catch(error => { console.error('局域网检查失败：' + error.name); process.exitCode = 1; });
