const assert = require('node:assert/strict');

// 只注入测试页面，记录真正安排的长定时器；生产页面与实际间隔均不改写。
async function installRefreshProbe(page) {
  await page.evaluateOnNewDocument(() => {
    const schedule = window.setTimeout.bind(window);
    const cancel = window.clearTimeout.bind(window);
    const pending = new Map();
    window.setTimeout = (callback, delay, ...args) => {
      let handle;
      handle = schedule(() => { pending.delete(handle); callback(...args); }, delay);
      if (delay >= 1000) pending.set(handle, {delay, run: () => callback(...args)});
      return handle;
    };
    window.clearTimeout = handle => { pending.delete(handle); cancel(handle); };
    window.__dashboardRefreshProbe = () => {
      const entry = Array.from(pending.entries()).find(([, item]) => item.delay !== 8000);
      if (!entry) return null;
      const [handle, item] = entry;
      window.clearTimeout(handle);
      if (item.delay === 180000) item.run();
      return item.delay;
    };
  });
}
async function advanceRefresh(page) {
  await page.waitForFunction(() => document.querySelector('#updated').textContent && !document.querySelector('#refresh').disabled);
  assert.equal(await page.evaluate(() => window.__dashboardRefreshProbe()), 180000);
  assert.equal(await page.$eval('footer', element => element.textContent), '每 3 分钟自动刷新');
}
module.exports = {installRefreshProbe, advanceRefresh};
