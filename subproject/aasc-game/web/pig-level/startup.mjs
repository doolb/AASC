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
export function createStartup({ onNew, onResume, onEditor }) {
    const root = document.getElementById('startupScreen'), menu = document.getElementById('startupMenu');
    const message = document.getElementById('startupMessage'), progress = document.getElementById('startupProgress');
    const retry = document.getElementById('startupRetry');
    let phase = 'loading', canResume = false, description = '', problem = '';
    function setPhase(next) { phase = next; root.dataset.phase = next; }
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
