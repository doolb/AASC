// 微信触控/生命周期与浏览器开发预览使用同一份游戏源码；生产没有测试广告兜底。
export function createPlatform(wx = globalThis.wx) {
    const native = Boolean(wx?.createCanvas);
    const canvas = native ? wx.createCanvas() : document.querySelector('canvas');
    canvas.style ||= {};
    canvas.addEventListener ||= () => {};
    canvas.removeEventListener ||= () => {};
    const disposers = [];
    let fontFamily = '"Mitu Rounded", sans-serif';
    if (native) {
        try { fontFamily = wx.loadFont?.('mitu-rounded.woff2') || 'sans-serif'; } catch (_) { fontFamily = 'sans-serif'; }
    }
    function metrics() {
        if (native) {
            const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
            const menu = wx.getMenuButtonBoundingClientRect?.();
            return { width: info.windowWidth, height: info.windowHeight, dpr: Math.min(2, info.pixelRatio || 1),
                top: Math.max(info.safeArea?.top || 0, menu?.bottom || 0) + 10, bottom: Math.max(0, info.screenHeight - (info.safeArea?.bottom || info.screenHeight)) + 12 };
        }
        return { width: innerWidth, height: innerHeight, dpr: Math.min(2, devicePixelRatio || 1), top: 12, bottom: 12 };
    }
    return {
        native, wx, canvas, metrics, fontFamily,
        reducedMotion() { try { return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches); } catch (_) { return false; } },
        createCanvas: () => native ? wx.createCanvas() : document.createElement('canvas'),
        storage: {
            get(key) { try { return native ? wx.getStorageSync(key) : localStorage.getItem(key); } catch (_) { return null; } },
            set(key, value) { if (native) wx.setStorageSync(key, value); else localStorage.setItem(key, value); }
        },
        frame: callback => requestAnimationFrame(callback), cancelFrame: id => cancelAnimationFrame(id),
        onPointer(callback) {
            if (native) {
                const handler = event => { const point = event.changedTouches?.[0]; if (point) callback({ x: point.clientX ?? point.x, y: point.clientY ?? point.y, type: 'tap' }); };
                wx.onTouchEnd(handler); disposers.push(() => wx.offTouchEnd(handler));
            } else {
                const handler = event => callback({ x: event.clientX, y: event.clientY, type: 'tap' });
                canvas.addEventListener('click', handler); disposers.push(() => canvas.removeEventListener('click', handler));
            }
        },
        onVisibility(callback) {
            if (native) {
                const hide = () => callback(false), show = () => callback(true);
                wx.onHide(hide); wx.onShow(show); disposers.push(() => { wx.offHide(hide); wx.offShow(show); });
            } else {
                const handler = () => callback(!document.hidden);
                document.addEventListener('visibilitychange', handler); disposers.push(() => document.removeEventListener('visibilitychange', handler));
            }
        },
        onResize(callback) {
            if (native) { wx.onWindowResize(callback); disposers.push(() => wx.offWindowResize(callback)); }
            else { addEventListener('resize', callback); disposers.push(() => removeEventListener('resize', callback)); }
        },
        dispose() { for (const dispose of disposers) dispose(); }
    };
}
