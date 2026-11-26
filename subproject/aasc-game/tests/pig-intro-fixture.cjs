// 动画/画面回归测试预先确认介绍卡；介绍出现、去重与计时暂停由创作工坊浏览器用例独立覆盖。
module.exports = async function acknowledgeIntros(page) {
    require('./pig-startup-fixture.cjs')(page);
    await page.evaluateOnNewDocument(() => {
        for (const campaign of ['variant', 'original']) for (const key of ['difficulty-2', ...['normal', 'elephant', 'duck', 'spring', 'scissors', 'rope', 'lock', 'bomb', 'timer_bomb', 'cage'].map(kind => `meet-${kind}`)]) {
            try { localStorage.setItem(`pig3d.intro.${campaign}.${key}`, '1'); } catch (_) {}
        }
    });
};
