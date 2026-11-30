import levels from 'minigame:levels';
import config from 'minigame:config';
import { createPlatform } from './platform.mjs';
import { createRewardedAds } from './ads.mjs';
import { createSession } from './session.mjs';
import { createHud } from './hud.mjs';
import { createView } from './view.mjs';

const platform = createPlatform();
let view, session, frameId, disposed = false, last = performance.now();
try {
    platform.wx?.showLoading?.({ title: '牧场加载中', mask: true });
    // 主上屏 Canvas 已由平台首先创建，后续 Canvas 全部只作纹理或 UI 离屏缓存。
    const hud = createHud({ platform, levels, onAction });
    view = createView({ platform, hud });
    const ads = createRewardedAds({ wx: platform.wx, adUnitId: config.adUnitId });
    session = createSession({ levels, storage: platform.storage, ads, onChange: value => view.sync(value), transitionLevel: view.transitionLevel });
    session.start();
    let firstFrame = true, renderElapsed = 0;
    platform.onPointer(({ x, y }) => {
        session.touchInput();
        if (hud.tap(x, y)) return;
        const id = view.pick(x, y); if (id !== null) session.move(id);
    });
    platform.onVisibility(visible => { last = performance.now(); renderElapsed = 0; session.setPaused('background', !visible); });
    platform.onResize(() => { view.redraw(); view.resize(); });
    function frame(now) {
        if (disposed) return;
        const delta = Math.min(1000, Math.max(0, now - last)); last = now;
        session.tick(delta); renderElapsed += delta / 1000;
        if (firstFrame || renderElapsed >= 1 / 30) {
            view.frame(renderElapsed); renderElapsed = 0;
            if (firstFrame) { firstFrame = false; platform.wx?.hideLoading?.(); }
        }
        frameId = platform.frame(frame);
    }
    frameId = platform.frame(frame);
    // 开发预览仅暴露可观测信息；生产包没有跳过广告或直接写入解锁记录的入口。
    if (!platform.native) globalThis.__mituMini = {
        getState: () => session.get(), controls: hud.controls, project: view.project,
        renderer: view.renderer, camera: view.camera, diagnostics: view.diagnostics,
        dispose() { disposed = true; platform.cancelFrame(frameId); session.dispose(); view.dispose(); platform.dispose(); }
    };
} catch (error) {
    platform.wx?.hideLoading?.();
    console.error('迷途猪启动失败', error);
    platform.wx?.showModal?.({ title: '牧场未能加载', content: String(error.message || error), showCancel: false });
    if (!platform.native) { const message = document.createElement('p'); message.textContent = '加载失败：' + error.message; document.body.append(message); }
}

function onAction(action) {
    if (!session || !view) return;
    if (typeof action === 'object') {
        if (action.level !== undefined) session.changeLevel(action.level);
        if (action.environment) view.setEnvironment(action.environment);
        return;
    }
    const handlers = {
        pause: () => session.pause(), close: () => session.close(), restart: () => session.restart(), recover: () => session.recover(),
        levels: () => session.panel('levels'), environment: () => session.panel('environment'), redraw: () => view.redraw(),
        answer: () => session.requestAnswer(), 'answer-prev': () => session.answerStep(-1), 'answer-next': () => session.answerStep(1),
        'next-level': () => { const index = levels.indexOf(session.get().level); session.changeLevel(levels[(index + 1) % levels.length].id); }
    };
    handlers[action]?.();
}
