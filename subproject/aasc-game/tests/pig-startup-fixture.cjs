// 旧回归通过真实菜单按钮进入游戏；不使用跳过启动流程的测试专用开关。
module.exports = function installStartup(page) {
    if (page.__startupInstalled) return;
    page.__startupInstalled = true;
    const problems = [];
    page.on('pageerror', error => problems.push(error.message));
    page.on('requestfailed', request => problems.push(request.url() + ': ' + request.failure()?.errorText));
    for (const method of ['goto', 'reload']) {
        const navigate = page[method].bind(page);
        page[method] = async (...args) => {
            const response = await navigate(...args);
            // Puppeteer 切换移动设备模拟时会内部重载 about:blank；空页没有游戏菜单。
            if (!/^https?:/.test(page.url())) return response;
            await page.waitForFunction(() => {
                const screen = document.getElementById('startupScreen');
                return screen && (screen.hidden || ['ready', 'error'].includes(screen.dataset.phase));
            }, { timeout: 90000 });
            const phase = await page.$eval('#startupScreen', el => el.dataset.phase);
            if (phase === 'error') throw new Error((await page.$eval('#startupMessage', el => el.textContent)) + '\n' + problems.join('\n'));
            if (phase === 'ready') {
                const resume = await page.$eval('#startupContinue', el => !el.disabled);
                await page.click(resume ? '#startupContinue' : '#startupNew');
                await page.waitForFunction(() => document.getElementById('startupScreen')?.hidden, { timeout: 90000 });
            }
            return response;
        };
    }
};
