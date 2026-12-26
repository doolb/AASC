// 启动 UI 只负责加载、菜单和一次性进入意图，棋盘恢复由 app 与 progress 完成。
const INTENT_KEY = 'pig3d.launchIntent.v1';
export function queueLaunch(url, action = 'play') {
    try { sessionStorage.setItem(INTENT_KEY, JSON.stringify({ url: new URL(url, location.href).href, action, expires: Date.now() + 60000 })); } catch (_) {}
}
export function consumeLaunch() {
    try {
        const raw = sessionStorage.getItem(INTENT_KEY); sessionStorage.removeItem(INTENT_KEY);
        const intent = raw && JSON.parse(raw);
        return intent && intent.url === location.href && intent.expires > Date.now() && ['new', 'play'].includes(intent.action) ? intent : null;
    } catch (_) { return null; }
}

// 插画独立于棋盘。先展示 HTML 预加载的原图，只有完整绘制了一帧才显示上层画布。
// 动态导入也属于可选资源，离线缓存缺件、解码失败均不影响启动进度或菜单按钮。
function setupArtwork(root) {
    const canvas = root.querySelector('.startup-spine');
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    // 旧版页面缓存可能还没有装饰画布，旧 WebView 可能无法监听偏好变化。
    if (!canvas || !reduced?.addEventListener) return () => {};
    let scene, context, frame = null, previous = null, elapsed = 0;
    let pending = false, failed = false, pageActive = true;
    const visible = () => !failed && pageActive && !root.hidden && !document.hidden && !reduced.matches &&
        (root.dataset.phase === 'loading' || root.dataset.phase === 'ready');

    function stop() {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = previous = null;
        canvas.hidden = true;
    }
    function fallback(error) {
        failed = true;
        stop();
        console.warn('启动动画不可用，继续显示牧场原图', error);
    }
    function tick(now) {
        if (!visible()) { stop(); return; }
        try {
            // 动画上限 30 帧。离开菜单重置时间基点，避免把游玩和后台时间补进动作。
            const delta = previous === null ? 0 : now - previous;
            if (previous === null || delta >= 1000 / 30 - 0.5) {
                previous = now;
                elapsed += Math.min(delta, 100) / 1000;
                scene.draw(context, elapsed);
                canvas.hidden = false;
            }
            frame = requestAnimationFrame(tick);
        } catch (error) { fallback(error); }
    }
    async function sync() {
        if (!visible()) { stop(); return; }
        if (pending || frame !== null) return;
        try {
            if (!scene) {
                pending = true;
                const { loadPastureScene } = await import('./startup-spine.mjs?v=20261226a');
                scene = await loadPastureScene();
                canvas.width = scene.width;
                canvas.height = scene.height;
                context = canvas.getContext('2d', { alpha: false });
                if (!context) throw new Error('缺少 Canvas 2D');
            }
            // 资源在用户进入关卡后才到达时，只保留给下次返回菜单使用。
            if (visible()) frame = requestAnimationFrame(tick);
        } catch (error) { fallback(error); }
        finally { pending = false; }
    }
    document.addEventListener('visibilitychange', sync);
    reduced.addEventListener('change', sync);
    window.addEventListener('pagehide', () => { pageActive = false; stop(); });
    window.addEventListener('pageshow', () => { pageActive = true; sync(); });
    sync();
    return sync;
}

export function createStartup({ onNew, onResume, onEditor }) {
    const root = document.getElementById('startupScreen'), menu = document.getElementById('startupMenu');
    const message = document.getElementById('startupMessage'), progress = document.getElementById('startupProgress');
    const retry = document.getElementById('startupRetry');
    let phase = 'loading', canResume = false, description = '', problem = '';
    const syncArtwork = setupArtwork(root);
    function setPhase(next) { phase = next; root.dataset.phase = next; syncArtwork(); }
    const image = root.querySelector('img');
    const artworkReady = image.decode();
    // 立即登记拒绝处理；后续资源阶段仍会 await 原 promise，避免较早的图片错误成为未处理拒绝。
    artworkReady.catch(() => {});
    function update(value, text) { progress.value = value; message.textContent = text; }
    function showMenu() {
        root.hidden = false; document.body.classList.add('startup-active'); setPhase('ready');
        menu.hidden = false; progress.hidden = true; retry.hidden = true;
        message.textContent = problem || description || '开启一段新的牧场旅途';
        root.querySelectorAll('[data-start]').forEach(button => { button.disabled = button.dataset.start === 'resume' && !canResume; });
    }
    function dismiss(next) { root.hidden = true; document.body.classList.remove('startup-active'); setPhase(next); }
    function fail(error) {
        setPhase('error'); root.hidden = false; document.body.classList.add('startup-active');
        menu.hidden = true; progress.hidden = true; retry.hidden = false;
        message.textContent = `暂时没能准备好牧场：${error.message || error}。请重新加载。`;
    }
    root.addEventListener('click', async event => {
        const action = event.target.closest('[data-start]')?.dataset.start;
        if (!action || phase !== 'ready' || event.target.closest('button').disabled) return;
        setPhase('entering'); root.querySelectorAll('[data-start]').forEach(button => { button.disabled = true; });
        try { await ({ new: onNew, resume: onResume, editor: onEditor }[action])(); } catch (error) { fail(error); }
    });
    return { artworkReady, update, dismiss, showMenu, fail,
        ready(options) {
            canResume = options.canResume; description = options.description || ''; problem = options.problem || '';
            if (options.auto) { update(4, '牧场已就绪，即将出发…'); setPhase('entering'); }
            else showMenu();
        } };
}
