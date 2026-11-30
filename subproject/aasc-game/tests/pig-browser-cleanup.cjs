// 软件GPU在退出时可能迟迟不关闭；只限定本用例启动的浏览器，不触碰其他桌面进程。
module.exports = async browser => {
    if (!browser) return;
    const shutdown = setTimeout(() => browser.process()?.kill('SIGKILL'), 5000);
    try { await browser.close(); } finally { clearTimeout(shutdown); }
};
