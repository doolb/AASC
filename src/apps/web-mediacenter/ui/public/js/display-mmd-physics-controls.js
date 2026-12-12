/* 正式物理选项：沿用显示端 API 与持久化偏好，不创建额外配置服务。 */
(function exposeMmdPhysicsControls(root) {
    'use strict';
    function initialize() {
        const status = document.getElementById('mmdArPhysicsSolverStatus');
        const toggle = document.getElementById('displayMmdPhysicsEnabled');
        const baseline = document.getElementById('mmdArPhysicsStabilityReference');
        const baselineOutput = document.getElementById('mmdArPhysicsStabilityReferenceValue');
        const fps = document.getElementById('displayMmdPhysicsFps');
        const hint = document.getElementById('mmdArPhysicsStabilityReferenceHint');
        if (!toggle || !status) return;
        const refresh = () => {
            if (fps) fps.disabled = false;
            if (baseline) {
                baseline.setAttribute('aria-label', '关节纠错基准频率');
                const heading = baselineOutput?.parentElement?.firstChild;
                if (heading?.nodeType === 3) heading.nodeValue = '纠错基准 Hz ';
                if (baselineOutput) baselineOutput.textContent = baseline.value + ' Hz';
            }
            if (hint) hint.textContent = '按基准频率换算关节纠错强度；弹簧、质量、阻尼沿用 PMX。';
            const solverState = root.DisplayMmd?.getPhysicsSolverState?.();
            const name = solverState?.backend === 'scalar' ? 'WASM 标量（PGS）' : 'WASM SIMD（高速PGS）';
            const running = solverState?.running === true;
            status.textContent = name + (running
                ? ' · ' + Number(solverState.bodyCount || 0) + ' 刚体 · 物理耗时 ' + Number(solverState.frameMs || 0).toFixed(2) + ' ms'
                : toggle.checked ? ' · 物理未运行' : ' · 物理已关闭');
        };
        document.getElementById('displayMmdCanvas')?.addEventListener('mmd-performance', () => {
            if (!toggle.disabled) refresh();
        });
        baseline?.addEventListener('input', () => queueMicrotask(refresh));
        baseline?.addEventListener('change', () => queueMicrotask(refresh));
        refresh();

        // 与正式启动流程使用同一个显示端状态；先恢复偏好再启动异步模型加载。
        for (const [id, setting, apply] of [
            ['displayMmdMotionPlayback', 'motionPlayback', value => root.DisplayMmd?.setMotionPlaybackEnabled?.(value)],
            ['displayMmdPhysicsEnabled', 'physicsEnabled', value => root.DisplayMmd?.setPhysicsEnabled?.(value)]
        ]) {
            const input = document.getElementById(id);
            if (!input) continue;
            const storageKey = 'aasc.display.mmd.' + setting + '.v1';
            try { input.checked = root.localStorage.getItem(storageKey) !== 'false'; }
            catch (error) { input.checked = true; }
            const forced = root.DisplayMmd?.startup?.physicsEnabled;
            if (setting === 'physicsEnabled' && forced != null) {
                input.checked = forced;
                input.disabled = true;
                continue;
            }
            void apply(input.checked);
            let current = input.checked;
            input.addEventListener('change', async () => {
                const next = input.checked;
                const controls = [input, ...document.querySelectorAll('#mmdArLocalAssets button, #mmdArLocalAssets input, #mmdArLocalAssets select')];
                const disabled = controls.map(control => control.disabled);
                controls.forEach(control => { control.disabled = true; });
                try {
                    if (await apply(next) !== true) throw new Error('切换失败');
                    current = next;
                    try { root.localStorage.setItem(storageKey, String(current)); }
                    catch (error) { /* 存储受限仅影响下次恢复。 */ }
                } catch (error) {
                    input.checked = current;
                    status.textContent = error.message || '切换失败，已恢复原设置';
                } finally {
                    controls.forEach((control, index) => { control.disabled = disabled[index]; });
                }
            });
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
    else initialize();
})(window);
