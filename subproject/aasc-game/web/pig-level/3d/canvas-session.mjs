// 游戏、编辑和四格模式借用同一画布；只回收借用场景，不销毁主游戏持有的渲染器。
import * as THREE from '../vendor/three.module.min.js';

export function createCanvasSession({ host, getGameSurface }) {
    let fallback = null, active = null, disposed = false;
    function acquire(owner) {
        if (disposed) throw new Error('画布会话已释放');
        active?.release();
        const game = getGameSurface?.();
        if (!game && !fallback) {
            const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
            renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
            host.replaceChildren(renderer.domElement);
            fallback = { renderer };
        }
        const renderer = (game || fallback).renderer;
        const saved = { target: renderer.getRenderTarget(), viewport: renderer.getViewport(new THREE.Vector4()),
            scissor: renderer.getScissor(new THREE.Vector4()), scissorTest: renderer.getScissorTest(),
            autoClear: renderer.autoClear, shadow: renderer.shadowMap.enabled, shadowType: renderer.shadowMap.type,
            color: renderer.outputColorSpace, tone: renderer.toneMapping, exposure: renderer.toneMappingExposure,
            ratio: renderer.getPixelRatio(), size: renderer.getSize(new THREE.Vector2()),
            clearColor: renderer.getClearColor(new THREE.Color()), clearAlpha: renderer.getClearAlpha(),
            touchAction: renderer.domElement.style.touchAction };
        game?.setBorrowed(true);
        renderer.setRenderTarget(null); renderer.setScissorTest(false); renderer.autoClear = true;
        renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.04;
        renderer.domElement.style.touchAction = 'none';
        let released = false;
        const lease = { renderer, host, owner, release() {
            if (released) return;
            released = true;
            // 先恢复完整渲染状态，再归还主视图；主视图可按最新屏幕重新适配尺寸。
            renderer.setPixelRatio(saved.ratio); renderer.setSize(saved.size.x, saved.size.y, false);
            renderer.setRenderTarget(saved.target); renderer.setViewport(saved.viewport); renderer.setScissor(saved.scissor);
            renderer.setScissorTest(saved.scissorTest); renderer.autoClear = saved.autoClear;
            renderer.shadowMap.enabled = saved.shadow; renderer.shadowMap.type = saved.shadowType;
            renderer.outputColorSpace = saved.color; renderer.toneMapping = saved.tone; renderer.toneMappingExposure = saved.exposure;
            renderer.setClearColor(saved.clearColor, saved.clearAlpha); renderer.domElement.style.touchAction = saved.touchAction;
            game?.setBorrowed(false);
            if (active === lease) active = null;
        } };
        active = lease;
        return lease;
    }
    return { acquire, getState: () => ({ owner: active?.owner || 'game', canvas: (getGameSurface?.() || fallback)?.renderer.domElement || null }),
        dispose() { if (disposed) return; active?.release(); disposed = true; fallback?.renderer.dispose(); fallback?.renderer.forceContextLoss(); fallback?.renderer.domElement.remove(); fallback = null; } };
}
