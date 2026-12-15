'use strict';
const CLOTH = require('./web-vertex-cloth-inject');

// 只适配独立网页/APK副本；源锚点改变时停止构建，不静默漏掉某个模型/VMD路径。
function once(source, anchor, replacement) {
    if (source.split(anchor).length !== 2) throw new Error(`物理解算器缺少唯一锚点：${anchor.slice(0, 100)}`);
    return source.replace(anchor, replacement);
}

// THREE刚体后端已移除；旧偏好迁移自写XPBD，TMP14顶点模式使用独立选项。
function normalizePhysicsSolver(value) {
    if (['wasm-pgs', 'ammo', 'vertex-cloth', 'vertex-cloth-gpu', 'xpbd-webgl'].includes(value)) return value;
    return ['xpbd', 'three-xpbd'].includes(value) ? 'xpbd' : 'wasm-pgs';
}

function addSolverHelper(source) {
    let output = once(source, '    physics,\n    physicsFps\n}) => {', '    physics,\n    physicsFps,\n    physicsSolver\n}) => {');
    output = once(output, '    const options = { physics };', '    const options = { physics, physicsSolver };');
    output = once(output, '    physicsFps = DEFAULT_PMX_PHYSICS_FPS\n}) {', "    physicsFps = DEFAULT_PMX_PHYSICS_FPS,\n    physicsSolver = 'ammo'\n}) {");
    output = once(output, '        physicsFps\n    };', '        physicsFps,\n        physicsSolver\n    };');
    output = once(output, '        await ensurePhysics();', "        if (physicsSolver !== 'xpbd') await ensurePhysics();");
    // XPBD失败必须让切换回滚，不能选项写着XPBD而实际停用物理。
    output = once(output, '    } catch (error) {\n        return {', "    } catch (error) {\n        if (physicsSolver !== 'ammo') throw error;\n        return {");
    return once(output, '    physics.reset();', "    physics.reset();\n    if (physics.engine === 'xpbd' || ['vertex-cloth', 'vertex-cloth-gpu'].includes(physics.engine)) { physics.resetMotion(); return; }");
}

function addSolverAnimationHelper(source, moduleUrl, clothUrl) {
    return once(`import { XpbdPmxPhysics } from '${moduleUrl}';\nimport { VertexClothPmxPhysics } from '${clothUrl}';\n${source}`, '\t_createMMDPhysics( mesh, params ) {', `\t_createMMDPhysics( mesh, params ) {
        if (params.physicsSolver === 'xpbd') return new XpbdPmxPhysics(mesh,
            mesh.geometry.userData.MMD.rigidBodies, mesh.geometry.userData.MMD.constraints, params);
        if (['vertex-cloth', 'vertex-cloth-gpu'].includes(params.physicsSolver)) return new VertexClothPmxPhysics(mesh, params,
            (target, bodies, joints, options) => new MMDPhysics(target, bodies, joints, options));`);
}

function addSolverRuntime(source) {
    let output = once(source, '    let physicsEnabled = true;', `    let physicsEnabled = true;
    let physicsSolver = 'wasm-pgs';
    ${normalizePhysicsSolver.toString()}
    const timedPhysics = new WeakSet();
    const timePhysics = (physics) => {
        if (!physics || timedPhysics.has(physics)) return;
        const update = physics.update;
        physics.update = function(delta) {
            const begin = performance.now();
            try { return update.call(this, delta); }
            finally { this.frameMs = performance.now() - begin; if (this.vertexStopped) physicsSolver = 'ammo'; }
        };
        timedPhysics.add(physics);
    };
    const setPhysicsSolver = (value) => { physicsSolver = normalizePhysicsSolver(value); return physicsSolver; };
    const getPhysicsSolverState = () => {
        const physics = helper.current?.objects?.get(currentMesh)?.physics;
        if (!physics) return { solver: physicsSolver, active: false, bodyCount: 0, frameMs: 0 };
        return { solver: physics.engine || 'ammo', active: physicsEnabled,
            bodyCount: physics.bodies.length, jointCount: physics.constraints.length,
            frameMs: physics.frameMs || 0, ...physics.getState?.() };
    };`);
    output = once(output, '        const prepared = await createPmxMotionHelper({',
        '        mesh._aascVertexClothRenderer = renderer;\n        const prepared = await createPmxMotionHelper({');
    output = once(output, '            physicsEnabled: usePhysics,', '            physicsEnabled: usePhysics,\n            physicsSolver,');
    output = once(output, '                ensurePhysics: ensureAmmoPhysics, physicsEnabled,',
        "                ensurePhysics: physicsSolver === 'xpbd' ? async () => {} : ensureAmmoPhysics, physicsEnabled, physicsSolver,");
    output = once(output, '        syncPhysicsWind(frameHelper?.objects?.get(currentMesh)?.physics);',
        '        syncPhysicsWind(frameHelper?.objects?.get(currentMesh)?.physics);\n        timePhysics(frameHelper?.objects?.get(currentMesh)?.physics);');
    return once(output, '        setMotionPlaybackEnabled,', `        setVertexClothGroup: (id, enabled) => {
            const result = helper.current?.objects?.get(currentMesh)?.physics?.setGroupEnabled?.(id, enabled) === true;
            startRendering(); return result;
        },
        setVertexClothPreview: (value) => helper.current?.objects?.get(currentMesh)?.physics?.setPreview?.(value) || false,
        setPhysicsSolver,
        getPhysicsSolverState,
        setMotionPlaybackEnabled,`);
}

function addSolverDisplay(source) {
    let output = once(source, '    async function setPhysicsEnabled(enabled) {', `    let physicsSolver = 'wasm-pgs';
    ${normalizePhysicsSolver.toString()}
    // 初始偏好在首次加载前读取，面板恢复无需异步重载，避免和“启用物理”恢复互相抢锁。
    try {
        const key = 'aasc.mmdArTest.physicsSolver.v1', saved = localStorage.getItem(key);
        const safe = new URLSearchParams(location.search).get('safePhysics') === '1';
        physicsSolver = safe || saved === 'vertex-cloth-gpu' ? 'ammo' : normalizePhysicsSolver(saved);
        if (safe || saved === 'vertex-cloth-gpu' || saved === 'three-xpbd') localStorage.setItem(key, physicsSolver);
    } catch (error) { /* 保留已读取的选择；无法读取时默认Ammo。 */ }
    let physicsConfigurationBusy = false;
    async function setPhysicsSolver(value) {
        if (state.runtime?.getPhysicsSolverState?.().vertexStopped) physicsSolver = 'ammo';
        const next = normalizePhysicsSolver(value);
        if (physicsConfigurationBusy) return false;
        if (next === physicsSolver) return true;
        const previous = physicsSolver;
        physicsSolver = next;
        state.runtime?.setPhysicsSolver?.(next);
        if (state.runtimeType !== 'pmx' || !state.modelProfile) return true;
        physicsConfigurationBusy = true;
        try {
            if (await loadModel(state.modelProfile)) return true;
            physicsSolver = previous; state.runtime?.setPhysicsSolver?.(previous);
            return false;
        } catch (error) {
            physicsSolver = previous; state.runtime?.setPhysicsSolver?.(previous);
            throw error;
        } finally { physicsConfigurationBusy = false; }
    }
    async function setPhysicsEnabled(enabled) {
        if (physicsConfigurationBusy) return false;
        physicsConfigurationBusy = true;
        try { return await setPhysicsEnabledBase(enabled); }
        finally { physicsConfigurationBusy = false; }
    }
    async function setPhysicsEnabledBase(enabled) {`);
    output = once(output, '                state.runtime.setPhysicsEnabled?.(state.physicsEnabled);',
        '                state.runtime.setPhysicsSolver?.(physicsSolver);\n                state.runtime.setPhysicsEnabled?.(state.physicsEnabled);');
    return once(output, '        setMotionPlaybackEnabled,', `        setPhysicsSolver,
        setVertexClothGroup: (id, enabled) => !physicsConfigurationBusy && (state.runtime?.setVertexClothGroup?.(id, enabled) || false),
        setVertexClothPreview: (value) => state.runtime?.setVertexClothPreview?.(value) || false,
        getPhysicsSolver: () => {
            if (state.runtime?.getPhysicsSolverState?.().vertexStopped) {
                physicsSolver = 'ammo'; state.runtime?.setPhysicsSolver?.('ammo');
            }
            return physicsSolver;
        },
        getPhysicsSolverState: () => state.runtime?.getPhysicsSolverState?.() || { solver: physicsSolver, active: false, bodyCount: 0, frameMs: 0 },
        setMotionPlaybackEnabled,`);
}

const SOLVER_CONTROL_IDS = Object.freeze(['mmdArPhysicsSolver', 'mmdArPhysicsSolverStatus',
    'mmdArGpuBoneTexture', 'mmdArGpuBoneTextureStatus', ...CLOTH.CLOTH_CONTROL_IDS]);
const SOLVER_PANEL_HTML = `<label class="mind-basic-field"><span>布料计算</span>
    <select id="mmdArPhysicsSolver" aria-label="布料计算求解器"><option value="wasm-pgs" selected>WASM SIMD（高速 PGS）</option><option value="ammo">Ammo（原方式）</option>
    <option value="xpbd">XPBD（CPU）</option><option value="xpbd-webgl">XPBD（WebGL2）</option><option value="vertex-cloth">顶点布料（CPU）</option><option value="vertex-cloth-gpu">顶点布料 GPU（WebGL2）</option></select></label>
    <p id="mmdArPhysicsSolverStatus" class="mind-basic-note" role="status">WASM SIMD（高速 PGS） · 等待模型</p>
    <label class="display-mmd-lighting-field"><input id="mmdArGpuBoneTexture" type="checkbox"><span>GPU 物理直连骨骼纹理（仅XPBD WebGL2）</span></label>
    <p id="mmdArGpuBoneTextureStatus" class="mind-basic-note" role="status">默认关闭，保持同步回读。</p>
    <label class="display-mmd-lighting-field" id="mmdArHandAvoidanceRow" hidden><input id="mmdArHandAvoidance" type="checkbox" checked><span>手部防穿模</span></label>
    <p id="mmdArHandAvoidanceStatus" class="mind-basic-note" role="status" hidden></p>${CLOTH.CLOTH_PANEL_HTML}`;
const SOLVER_PANEL_JS = `
    ${CLOTH.CLOTH_PANEL_JS}
    (() => {
        ${normalizePhysicsSolver.toString()}
        const select = document.getElementById('mmdArPhysicsSolver');
        const label = document.getElementById('mmdArPhysicsSolverStatus');
        const toggle = document.getElementById('mmdArPhysicsEnabled');
        const correction = document.getElementById('mmdArPhysicsStabilityReference');
        const correctionValue = document.getElementById('mmdArPhysicsStabilityReferenceValue');
        const correctionTitle = correctionValue?.parentElement?.firstChild;
        const physicsFps = document.getElementById('displayMmdPhysicsFps');
        const hint = document.getElementById('mmdArPhysicsStabilityReferenceHint');
        const panel = document.getElementById('mmdArMotionPanel');
        const avoidance = document.getElementById('mmdArHandAvoidance');
        const avoidanceRow = document.getElementById('mmdArHandAvoidanceRow');
        const avoidanceStatus = document.getElementById('mmdArHandAvoidanceStatus');
        const directSwitch = document.getElementById('mmdArGpuBoneTexture');
        const directStatus = document.getElementById('mmdArGpuBoneTextureStatus');
        const directKey = 'aasc.mmdArTest.gpuPhysicsBoneTexture.v1';
        try { if (directSwitch) directSwitch.checked = localStorage.getItem(directKey) === 'true'; }
        catch (error) { /* 禁用存储时保持默认关闭。 */ }
        directSwitch?.addEventListener('change', () => {
            window.DisplayMmd?.setGpuPhysicsBoneTextureEnabled?.(directSwitch.checked);
            try { localStorage.setItem(directKey, String(directSwitch.checked)); }
            catch (error) { /* 当前页面的选择仍生效。 */ }
            update();
        });
        for (const id of ['mmdArSkeletonEnabled', 'mmdArRigidBodyEnabled']) {
            document.getElementById(id)?.addEventListener('change', event => {
                if (event.target.checked) window.DisplayMmd?.syncGpuPhysicsPose?.();
            });
        }
        avoidance?.addEventListener('change', () => {
            if (avoidance.checked) window.DisplayMmd?.syncGpuPhysicsPose?.();
            window.DisplayMmd?.getHumanInterface?.()?.setArmAvoidanceEnabled(avoidance.checked);
        });
        if (!select || !label) return;
        const key = 'aasc.mmdArTest.physicsSolver.v1';
        let timer = null;
        const startup = window.DisplayMmd?.startup;
        let requested = 'wasm-pgs';
        try { const saved = localStorage.getItem(key); requested = saved === 'vertex-cloth-gpu' || new URLSearchParams(location.search).get('safePhysics') === '1' ? 'ammo' : normalizePhysicsSolver(saved); }
        catch (error) { /* 存储受限按原方式启动。 */ }
        requested = startup?.solver ?? requested;
        const update = () => {
            const human = window.DisplayMmd?.getHumanInterface?.();
            if (avoidanceRow) avoidanceRow.hidden = !human;
            if (avoidanceStatus) avoidanceStatus.hidden = !human;
            if (human && avoidance) {
                const status = human.getArmAvoidanceState(); avoidance.checked = status.enabled;
                avoidanceStatus.textContent = !status.enabled ? '手部避让已关闭。'
                    : status.reason || ('复用物理刚体 · 剩余接触 ' + status.remaining + ' · ' + status.frameMs.toFixed(2) + ' ms');
            }
            const solver = window.DisplayMmd?.getPhysicsSolver?.() || 'wasm-pgs';
            const xpbd = !['ammo', 'wasm-pgs'].includes(solver);
            select.value = solver;
            if (correction) {
                correction.disabled = false;
                correction.setAttribute('aria-label', xpbd ? '每帧子步数' : '关节纠错基准频率');
            }
            // 同一保存值在Ammo与XPBD中含义不同，显示实际单位，避免把子步数误读为Hz。
            if (correctionTitle?.nodeType === 3) correctionTitle.nodeValue = xpbd ? '每帧子步数 ' : '纠错基准 Hz ';
            if (correctionValue && correction) correctionValue.textContent = correction.value + (xpbd ? ' 子步' : ' Hz');
            if (physicsFps) {
                physicsFps.disabled = xpbd;
                if (xpbd) physicsFps.title = '顶点/XPBD按每帧子步数计算；顶点模式其余Ammo保留已有频率。';
                else physicsFps.removeAttribute('title');
            }
            const roundsHint = ['xpbd', 'xpbd-webgl'].includes(solver) ? '每子步1轮并补旋转锁轴纠正' : '每子步1轮';
            if (hint) hint.textContent = xpbd ? '复用基准值作为每帧子步数：3表示3个子步；' + roundsHint + '，步长为本帧时间÷子步数。' + (['vertex-cloth', 'vertex-cloth-gpu'].includes(solver) ? '骨骼Ammo仍使用已有物理Hz，顶点修正按子步计算。' : '物理Hz暂不使用。')
                : '按该频率的关节纠错率换算到当前物理频率；只改纠错强度，不动弹簧/质量/阻尼。';
            const state = window.DisplayMmd?.getPhysicsSolverState?.();
            const requestedDirect = window.DisplayMmd?.getGpuPhysicsBoneTextureRequested?.() ?? directSwitch?.checked;
            if (directSwitch) directSwitch.checked = requestedDirect === true;
            if (directStatus) {
                directStatus.textContent = !requestedDirect ? '未请求直连 · 保留原同步读回。'
                    : solver !== 'xpbd-webgl' ? '已请求 · 当前不是XPBD WebGL2，不适用。'
                        : !state?.active ? '已请求 · 物理未运行，等待有效物理帧。'
                            : state.directActive ? 'GPU直连生效 · 本帧完整读回 0 · 累计按需/兼容读回 ' + Number(state.readbacks || 0)
                                : '同步兼容 · ' + (state.directCompatibilityReason || state.directReason || state.fallbackReason || '等待直连帧');
            }
            const name = { ammo: 'Ammo', 'wasm-pgs': 'WASM SIMD（高速 PGS）', xpbd: 'XPBD（CPU）', 'xpbd-webgl': 'XPBD（WebGL2）', 'vertex-cloth': '顶点布料CPU', 'vertex-cloth-gpu': '顶点布料GPU' }[solver] || 'Ammo';
            const particleInfo = ['vertex-cloth', 'vertex-cloth-gpu'].includes(solver) ? ' · ' + state?.particleCount + ' 粒子 / ' + state?.constraintCount + ' 约束' : '';
            label.textContent = !state?.active ? name + ' · 物理未运行'
                : name + ' · ' + state.bodyCount + ' 个刚体'
                    + (xpbd ? ' · 当前子步数 ' + state.substeps + ' · 每子步1轮' : '')
                    + (state.rotationLockProjections > 0 ? ' + 旋转锁轴纠正' : '')
                    + particleInfo + (state.backend === 'webgl2' && !state.directActive ? ' · WebGL2 · CPU提交耗时 ' : ' · 帧物理耗时 ') + Number(state.frameMs || 0).toFixed(2) + ' ms' + (state.gpuFallback ? ' · 已回退Ammo：' + state.gpuFallback : '') + (state.computePending ? ' · GPU分批计算中' : '')
                    + (state.computeBackend === 'webgl2' ? ' · 读回 ' + Number(state.readbackMs || 0).toFixed(2) + ' ms · ' + state.passCount + ' passes · GPU ' + (state.gpuMs == null ? '计时不可用' : Number(state.gpuMs).toFixed(2) + ' ms') : '')
                    + (state.fallbackReason ? ' · CPU回退：' + state.fallbackReason : '');
        };
        const apply = async (value, persist) => {
            select.disabled = true; if (toggle) toggle.disabled = true;
            label.textContent = '正在重新建立物理…';
            try {
                if (await window.DisplayMmd?.setPhysicsSolver?.(value) !== true) {
                    update(); label.textContent += ' · 切换失败，已保留原方式'; return;
                }
                if (persist) {
                    try { localStorage.setItem(key, window.DisplayMmd?.getPhysicsSolver?.() || value); } catch (error) { /* 本次选择仍有效。 */ }
                }
                update();
            } catch (error) {
                update(); label.textContent += ' · ' + (error.message || '切换失败');
                console.warn('[MmdArTest] 切换布料计算失败:', error);
            } finally { select.disabled = !!startup?.solver; if (toggle) toggle.disabled = startup?.physicsEnabled != null; }
        };
        select.addEventListener('change', () => apply(normalizePhysicsSolver(select.value), true));
        // 基准保存模块在本段之后绑定事件，微任务等待其更新当前实例及输出，再同步状态行。
        correction?.addEventListener('input', () => queueMicrotask(update));
        correction?.addEventListener('change', () => queueMicrotask(update));
        const sync = () => {
            if (timer !== null) clearInterval(timer);
            timer = null;
            if (panel && !panel.hidden) {
                if (!select.disabled) update();
                timer = setInterval(() => { if (!select.disabled) update(); }, 500);
            }
        };
        if (panel) new MutationObserver(sync).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
        window.addEventListener('pagehide', () => { if (timer !== null) clearInterval(timer); }, { once: true });
        apply(requested, false).then(sync);
    })();
`;

module.exports = { addSolverHelper, addSolverAnimationHelper, addSolverRuntime, addSolverDisplay,
    SOLVER_CONTROL_IDS, SOLVER_PANEL_HTML, SOLVER_PANEL_JS };

// 正式源码已包含此功能时复用共享实现，仅更新构建指纹。
module.exports = require('./web-production-shared').reuseAdapters(module.exports);

// WebGL后端适配放在共享复用之后，保证正式源码与旧注入来源都能正确接入。
const { applyWebglSolver } = require('./web-xpbd-webgl-inject');
for (const operation of ['addSolverHelper', 'addSolverAnimationHelper', 'addSolverRuntime', 'addSolverDisplay']) {
    const original = module.exports[operation];
    module.exports[operation] = (source, ...args) => applyWebglSolver(original(source, ...args), operation,
        operation === 'addSolverAnimationHelper' ? args[2] : args[0]);
}
