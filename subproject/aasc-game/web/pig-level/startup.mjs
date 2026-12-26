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
    if (!canvas) return { sync() {}, setGuide() {} };
    let scene, context, frame = null, previous = null, elapsed = 0;
    let guide = null, portrait, portraitContext;
    let pending = false, failed = false, portraitFailed = false, pageActive = true;
    // 启动插画和三维提示共用图集、时钟和唯一的绘制循环，均按页面状态自动播放。
    function target() {
        if (failed || !pageActive || document.hidden) return null;
        const phase = root.dataset.phase;
        if (!root.hidden && (phase === 'loading' || phase === 'ready')) return 'menu';
        return phase === 'game' && guide && !guide.hidden && !portraitFailed ? 'guide' : null;
    }
    function preparePortrait() {
        if (!portrait) {
            // 人物和文字共用气泡坐标。三维视图只改文字子节点，画布可以一直复用。
            portrait = document.createElement('canvas');
            portrait.className = 'guide-portrait';
            portrait.setAttribute('aria-hidden', 'true');
            portrait.hidden = true;
            portrait.width = scene.portrait.width;
            portrait.height = scene.portrait.height;
            portraitContext = portrait.getContext('2d');
            if (!portraitContext) throw new Error('缺少透明画布');
        }
        if (portrait.parentElement !== guide) guide.prepend(portrait);
    }

    function stop() {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = previous = null;
        canvas.hidden = true;
        if (portrait) portrait.hidden = true;
    }
    function fallback(error) {
        // 透明画布异常不应连带关闭已经成功加载的启动动画。
        const portraitOnly = context && target() === 'guide';
        if (portraitOnly) portraitFailed = true;
        else failed = true;
        stop();
        console.warn(portraitOnly ? '提示立绘不可用，保留原提示文字' : '启动动画不可用，继续显示牧场原图', error);
    }
    function tick(now) {
        const current = target();
        if (!current) { stop(); return; }
        try {
            // 动画上限 30 帧。离开菜单重置时间基点，避免把游玩和后台时间补进动作。
            const delta = previous === null ? 0 : now - previous;
            if (previous === null || delta >= 1000 / 30 - 0.5) {
                previous = now;
                elapsed += Math.min(delta, 100) / 1000;
                if (current === 'guide') {
                    scene.portrait.draw(portraitContext, elapsed);
                    portrait.hidden = false;
                } else {
                    scene.draw(context, elapsed);
                    canvas.hidden = false;
                }
            }
            frame = requestAnimationFrame(tick);
        } catch (error) { fallback(error); }
    }
    async function sync() {
        if (!target()) { stop(); return; }
        if (pending || frame !== null) return;
        try {
            if (!scene) {
                pending = true;
                const { loadPastureScene } = await import('./startup-spine.mjs?v=20261226g');
                scene = await loadPastureScene();
                canvas.width = scene.width;
                canvas.height = scene.height;
                context = canvas.getContext('2d', { alpha: false });
                if (!context) throw new Error('缺少 Canvas 2D');
            }
            // 资源到达时玩家可能已进入关卡、关闭提示或切到后台，按最新状态决定绘制目标。
            const current = target();
            if (current === 'guide') preparePortrait();
            if (current) frame = requestAnimationFrame(tick);
        } catch (error) { fallback(error); }
        finally { pending = false; }
    }
    function setGuide(anchor) {
        if (guide === anchor) return;
        stop();
        guide = anchor;
        sync();
    }
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pagehide', () => { pageActive = false; stop(); });
    window.addEventListener('pageshow', () => { pageActive = true; sync(); });
    sync();
    return { sync, setGuide };
}

export function createStartup({ onNew, onResume, onEditor }) {
    const root = document.getElementById('startupScreen'), menu = document.getElementById('startupMenu');
    const message = document.getElementById('startupMessage'), progress = document.getElementById('startupProgress');
    const retry = document.getElementById('startupRetry');
    let phase = 'loading', canResume = false, description = '', problem = '';
    const artwork = setupArtwork(root);
    function setPhase(next) { phase = next; root.dataset.phase = next; artwork.sync(); }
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
    return { artworkReady, update, dismiss, showMenu, fail, setGuide: artwork.setGuide,
        ready(options) {
            canResume = options.canResume; description = options.description || ''; problem = options.problem || '';
            if (options.auto) { update(4, '牧场已就绪，即将出发…'); setPhase('entering'); }
            else showMenu();
        } };
}
