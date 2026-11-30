// 只负责物件比例时间线；由主视图已有帧调度推进，不创建第二组 rAF 或计时器。
export function createObjectTransition(objects, { phase, signal, reduced = false }) {
    const tracks = objects.map(object => ({ object, scale: object.scale.clone() }));
    const duration = reduced ? 0 : phase === 'out' ? 120 : 320;
    let elapsed = 0, settled = false, resolve, reject;
    const finished = new Promise((yes, no) => { resolve = yes; reject = no; });
    function restore() { for (const track of tracks) track.object.scale.copy(track.scale); }
    function abort() {
        if (settled) { restore(); return; }
        settled = true; restore(); signal?.removeEventListener('abort', abort);
        reject(new DOMException('切关过渡已取消', 'AbortError'));
    }
    function tick(milliseconds) {
        if (settled) return;
        elapsed += Math.max(0, milliseconds);
        for (let index = 0; index < tracks.length; index++) {
            const delay = phase === 'in' ? (index % 7) / 6 * 80 : 0;
            const progress = duration === 0 ? 1 : Math.min(1, Math.max(0, (elapsed - delay) / (duration - delay)));
            const back = progress - 1;
            const factor = reduced ? 1 : phase === 'out' ? (1 - progress) ** 2
                : Math.max(0, 1 + 2.2 * back ** 3 + 1.2 * back ** 2);
            tracks[index].object.scale.copy(tracks[index].scale).multiplyScalar(factor);
        }
        if (elapsed < duration) return;
        settled = true; signal?.removeEventListener('abort', abort); resolve();
    }
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    else tick(0);
    return { finished, tick, restore, getState: () => ({ phase, elapsed, duration, settled, objects: tracks.length }),
        dispose() { if (!settled) abort(); else restore(); signal?.removeEventListener('abort', abort); } };
}

// 原生 HUD 与二维降级共用可取消的轻动效；结束后清掉内联动画，保留现有 CSS 外观。
export async function animateDomTransition(elements, { signal, phase = 'in', reduced = false, scale = false }) {
    if (signal?.aborted) throw new DOMException('切关过渡已取消', 'AbortError');
    const transform = scale && !reduced ? 'scale(.94)' : `translateY(${reduced ? 0 : 6}px)`;
    const from = { opacity: 0, transform }, to = { opacity: 1, transform: 'none' };
    const animations = elements.filter(element => element?.animate).map(element => element.animate(
        phase === 'out' ? [to, from] : [from, to],
        { duration: reduced ? 80 : phase === 'out' ? 120 : 260, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
    ));
    const cancel = () => animations.forEach(animation => animation.cancel());
    const visibility = () => animations.forEach(animation => document.hidden ? animation.pause() : animation.play());
    signal?.addEventListener('abort', cancel, { once: true });
    document.addEventListener('visibilitychange', visibility); visibility();
    try { await Promise.all(animations.map(animation => animation.finished)); }
    finally { signal?.removeEventListener('abort', cancel); document.removeEventListener('visibilitychange', visibility); cancel(); }
    if (signal?.aborted) throw new DOMException('切关过渡已取消', 'AbortError');
}
