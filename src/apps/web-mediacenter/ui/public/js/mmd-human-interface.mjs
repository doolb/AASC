import { createDanceExpressionSampler } from './mmd-reply-expressions.mjs';
import { createHumanIK } from './mmd-human-ik.mjs';
import { validateMotionSource, validateMotionSampler } from './mmd-motion-policy.mjs';
import { createHumanModel } from './mmd-human-model.mjs';
import { createHumanMixer } from './mmd-human-mixer.mjs';
import { createHumanPhysiology } from './mmd-human-physiology.mjs';
import { createHumanGaze, normalizeHumanGaze, DEFAULT_GAZE, attachHumanGazePointer } from './mmd-human-gaze.mjs';
import { createHumanReflex, DEFAULT_REFLEXES, normalizeHumanReflex } from './mmd-human-reflex.mjs';
import { compileHumanMpl } from './mmd-human-compiler.mjs';
import { createHumanSampler, readHumanVmd, inspectHumanVmd } from './mmd-human-vmd.mjs';
import { emptyHumanLibrary, loadHumanLibrary, saveHumanLibrary, validateHumanLibrary,
    exportHumanLibrary, importHumanLibrary } from './mmd-human-storage.mjs';
import { createBuiltinIKPlan, createBuiltinIKSampler } from './mmd-reply-ik-gestures.mjs';
import { serverActions } from './mmd-human-server-actions.mjs';
import { createHumanArmAvoidance, readArmAvoidancePreference, ARM_AVOIDANCE_KEY } from './mmd-human-arm-avoidance.mjs';
import { createIKSampler, isIKSource, parseIKSource, IK_TARGET_BONES } from './mmd-ik-plan.mjs';

const number = (value, fallback, min, max, label) => {
    const result = value ?? fallback;
    if (!Number.isFinite(result) || result < min || result > max) throw new Error(label + '超出范围');
    return result;
};
const name = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 80
        || Object.hasOwn(Object.prototype, value) || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error('名称需要1–80字符且不能是保留名');
    return value.trim();
};
const id = () => {
    if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
    const bytes = globalThis.crypto?.getRandomValues?.(new Uint8Array(16));
    return bytes ? 'human-' + [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
        : 'human-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
};
function patchOptions(value = {}) {
    const mode = value.mode || 'override';
    if (!['override', 'additive'].includes(mode)) throw new Error('混合方式无效');
    const mask = value.mask ?? [];
    if (!Array.isArray(mask) || mask.length > 64 || mask.some(p => typeof p !== 'string' || p.length > 120)) throw new Error('部位遮罩无效');
    return { mode, mask, start: number(value.start, 0, 0, 3600, '起始时间'),
        duration: value.duration == null ? null : number(value.duration, null, 1 / 30, 3600, '持续时间'),
        strength: number(value.strength, 1, 0, 1, '强度'),
        ...(value.gazeStrength == null ? {} : { gazeStrength: number(value.gazeStrength, 1, 0, 1, '跟随混合强度') }) };
}
function validateDefinitions(record) {
    record = validateHumanLibrary(record);
    const actions = new Set();
    for (const asset of record.assets) inspectHumanVmd(asset.buffer);
    for (const action of record.actions) {
        name(action.actionId);
        if (actions.has(action.actionId)) throw new Error('行为名称重复');
        actions.add(action.actionId);
        const versions = new Set();
        for (const version of action.versions) {
            name(version.id);
            if (versions.has(version.id) || (!version.assetId && !version.source)
                || !Array.isArray(version.patches) || version.patches.length > 8) throw new Error('行为版本定义无效');
            versions.add(version.id); patchOptions(version);
            for (const patch of version.patches) { patchOptions(patch); validateSource(patch.source); }
            if (version.source) validateSource(version.source);
            if (version.expression) name(version.expression);
        }
    }
    for (const [key, weights] of Object.entries(record.presets)) {
        name(key);
        if (!weights || Array.isArray(weights) || typeof weights !== 'object' || Object.keys(weights).length > 64) throw new Error('组合表情格式无效');
        for (const [key, value] of Object.entries(weights)) { name(key); number(value, null, 0, 1, '表情权重'); }
    }
    record.rules.forEach(normalizeHumanReflex);
    for (const choices of Object.values(record.mappings)) {
        if (!choices || typeof choices !== 'object' || Array.isArray(choices)) throw new Error('模型映射无效');
        Object.entries(choices).forEach(([key, value]) => { name(key); if (value) name(value); });
    }
    createHumanPhysiology().set(record.physiology);
    normalizeHumanGaze(record.gaze ?? {});
    return record;
}
function validateSource(source) {
    if (typeof source !== 'string' || !source.trim() || new TextEncoder().encode(source).length > 65536) throw new Error('MPL需要1–64KiB代码');
    return source;
}

// 一个实例属于一个显示runtime。名称映射、异步令牌和动作所有权都绑定当前PMX。
export function createHumanInterfaceElement({ getMesh, getHelper, getProfile, getCamera, getScene, canvas, manualExpressions, startRendering }) {
    const mixer = createHumanMixer(), physiology = createHumanPhysiology(), external = new Map();
    const gaze = createHumanGaze();
    const armAvoidance = createHumanArmAvoidance();
    let armAvoidanceEnabled = readArmAvoidancePreference();
    let frameDelta = 0;
    const pending = new Map(), cache = new Map();
    let model = null, library = emptyHumanLibrary(), generation = 0, revision = 0, ready = false;
    let warning = '', disposed = false, helperBound = null, motionKey = '', suspended = false, rendererVisible = true, saveQueue = Promise.resolve();
    let actionEpoch = 0, actionBasis = [], ikPending = false, ikLoadEpoch = 0;
    let ikWanted = false, ikFailure = '', ikInitialization = null;
    let ikMarkersVisible = false;
    const heldBody = new Map();
    let heldGazeHead = null;
    let bodyIndexModel = null, bodyIndices = [];
    function controlledBodyIndices() {
        if (bodyIndexModel !== model) {
            bodyIndexModel = model;
            bodyIndices = [...new Set(['root', 'head', 'torso', 'leftArm', 'rightArm', 'legs'].flatMap(key => [...model.groups[key]]))];
        }
        return bodyIndices;
    }
    const wake = () => startRendering?.();
    const requireModel = () => {
        bind();
        if (!model || !ready) throw new Error('请等待PMX及动作库加载');
        if (suspended || blocked()) throw new Error('请返回前台预览后操作Human控制');
        return model;
    };
    const blocked = () => !rendererVisible || document.hidden || Boolean(
        document.querySelector('#mmdEditor [data-mode="edit"][aria-pressed="true"]')
        || document.querySelector('#edBlenderSession:not([hidden])')
        || document.getElementById('mmdEditor')?.getAttribute('aria-busy') === 'true');
    // 捕获阶段先处理IK控制点，命中后不再触发注视或镜头拖动。
    const interactiveIK = createHumanIK({ getScene, getCamera, canvas, onChange: wake });
    const bodyReady = () => interactiveIK.isPhysicsEnabled() && interactiveIK.isAvailable();
    const bodyBlocked = () => ikPending || !bodyReady() || interactiveIK.hasManualTargets();
    async function ensureDefaultIK() {
        if (!ikWanted || !ready || !model || suspended || disposed || ikFailure) return false;
        if (bodyReady()) return true;
        if (ikInitialization) return ikInitialization;
        const epoch = ++ikLoadEpoch, bound = model;
        ikPending = true;
        const work = (async () => {
            try {
                await interactiveIK.setMode('physics', bound);
                if (epoch !== ikLoadEpoch || bound !== model || disposed || !ikWanted || suspended) return false;
                const result = interactiveIK.setEnabled(true, bound);
                interactiveIK.setMarkersVisible(ikMarkersVisible);
                if (!result.available) throw new Error(result.reason || '身体IK不可用');
                return true;
            } catch (error) {
                if (epoch === ikLoadEpoch) { ikFailure = error.message; warning = '身体IK初始化失败：' + error.message; }
                return false;
            } finally {
                if (epoch === ikLoadEpoch) { ikPending = false; ikInitialization = null; wake(); }
            }
        })();
        ikInitialization = work;
        return work;
    }
    function clearInteractiveIK() {
        ikLoadEpoch++; ikPending = false; actionEpoch++;
        ikInitialization = null; ikFailure = '';
        armAvoidance.restore(); interactiveIK.reset();
    }
    const releasePointer = attachHumanGazePointer(canvas, (x, y) => {
        if (!model || !ready || suspended || blocked() || disposed) return;
        if (gaze.point(model, getCamera?.(), x, y)) wake();
    });
    const reflex = createHumanReflex({ clock: () => mixer.clock, rules: () => library.rules, perform });
    function stop(owner) {
        for (const [key, controller] of pending) if (!owner || owner === key) { controller.abort(); pending.delete(key); }
        mixer.stop(owner);
        for (const key of external.keys()) if (!owner || owner === key) external.delete(key);
        if (!owner && model) manualExpressions.setHuman(model.token, []);
        wake();
    }
    function detach() {
        if (helperBound?.onHumanPose === mixPose) delete helperBound.onHumanPose;
        if (helperBound?.onHumanAfterIK === avoidArms) delete helperBound.onHumanAfterIK;
        if (helperBound?.onHumanAfterPhysics === observeArms) delete helperBound.onHumanAfterPhysics;
        clearInteractiveIK(); armAvoidance.reset();
        heldBody.clear();
        heldGazeHead = null;
        bodyIndexModel = null; bodyIndices = [];
        helperBound = null;
    }
    function bind() {
        if (disposed) return;
        const mesh = getMesh();
        if (mesh === model?.mesh || (!mesh && !model)) return;
        stop(); mixer.clear(); cache.clear(); physiology.reset(); reflex.reset(); detach();
        gaze.set(DEFAULT_GAZE);
        physiology.set({ breathing: true, blinking: true, strength: 0.35 });
        generation++; ready = false; warning = ''; external.clear();
        model = mesh?.skeleton && mesh.geometry?.userData?.MMD ? createHumanModel(mesh, manualExpressions.getState()) : null;
        library = emptyHumanLibrary(); revision++;
        if (!model) return;
        const token = generation, signature = model.signature;
        void loadHumanLibrary(signature).then(record => {
            if (token !== generation || disposed) return;
            library = validateDefinitions(record); configure();
        }).catch(error => {
            if (token !== generation || disposed) return;
            warning = '动作库仅保存在本次页面：' + error.message;
            configure();
        });
        function configure() {
            // 空库提供可删除的示例规则，已有库的空规则列表代表用户选择不启用。
            if (!library.initialized) { library.rules = structuredClone(DEFAULT_REFLEXES); library.initialized = true; }
            model = createHumanModel(mesh, manualExpressions.getState(), library.mappings);
            physiology.set(library.physiology); gaze.set({ ...DEFAULT_GAZE, ...library.gaze }); ready = true; revision++; wake();
        }
    }
    function persist(next) {
        validateDefinitions(next);
        library = next; revision++; wake();
        const signature = model.signature, copy = structuredClone(next), token = generation;
        saveQueue = saveQueue.catch(() => {}).then(() => saveHumanLibrary(signature, copy)).catch(error => {
            if (token === generation) { warning = '保存失败，当前页面仍可使用；请导出备份：' + error.message; revision++; }
            throw error;
        });
        // 返回具体保存错误，同时让下一次保存有机会重试。
        return saveQueue;
    }
    async function operation(owner, work) {
        const bound = requireModel(), token = generation, baseMotion = getProfile()?.motionUrl,
            baseHelper = getHelper();
        pending.get(owner)?.abort(); pending.delete(owner);
        if (pending.size >= 2) throw new Error('最多同时准备两组动作，请稍候');
        const controller = new AbortController(); pending.set(owner, controller);
        const check = () => {
            if (controller.signal.aborted || token !== generation || disposed || suspended || blocked()
                || baseMotion !== getProfile()?.motionUrl || baseHelper !== getHelper()) throw new Error('模型或动作已切换，请求已取消');
        };
        try { const result = await work(bound, controller.signal, check); check(); return result; }
        finally { if (pending.get(owner) === controller) pending.delete(owner); }
    }
    async function mplSampler(source, bound, signal, check, parameters = {}) {
        validateSource(source);
        const ik = isIKSource(source);
        const key = (ik ? 'ik:' + JSON.stringify([parameters.duration, parameters.count]) : 'mpl:') + source, cached = cache.get(key);
        if (cached) return cached;
        if (ik) {
            const result = { sampler: createIKSampler(source, bound, parameters), buffer: null };
            cache.set(key, result);
            if (cache.size > 8) cache.delete(cache.keys().next().value);
            return result;
        }
        const compiled = await compileHumanMpl(source, bound.morphs, signal);
        check();
        const result = { sampler: createHumanSampler(compiled.buffer, bound, compiled.source), buffer: compiled.buffer };
        cache.set(key, result);
        if (cache.size > 8) cache.delete(cache.keys().next().value);
        return result;
    }
    function vmdSampler(asset, bound) {
        const key = 'vmd:' + asset.id, cached = cache.get(key);
        if (cached) return cached.sampler;
        const sampler = createHumanSampler(asset.buffer, bound);
        cache.set(key, { sampler });
        if (cache.size > 8) cache.delete(cache.keys().next().value);
        return sampler;
    }
    function layer(sampler, options) {
        const value = patchOptions(options);
        const duration = value.duration ?? sampler.duration;
        if (!sampler.tracks.some(track => model.allowed(track, value.mask))) throw new Error('所选部位没有可控制轨道（动态刚体骨骼由物理控制）');
        return { ...value, duration, sampler, speed: sampler.duration / duration };
    }
    function resolveExpression(expression) {
        bind();
        if (!model) return { weights: [], names: [], missing: true, reason: '请先加载PMX' };
        if (expression === '平静') return { weights: [], names: [], missing: false };
        const definition = library.presets[expression] || { [expression]: 1 }, weights = new Map();
        for (const [semantic, strength] of Object.entries(definition)) {
            const match = model.expression(semantic);
            for (const pair of match.weights || []) weights.set(pair[0], Math.max(weights.get(pair[0]) || 0, pair[1] * strength));
        }
        return { weights: [...weights], names: [...weights.keys()].map(index => model.morphs.find(m => m.index === index)?.name),
            missing: !weights.size, reason: !weights.size ? '当前PMX没有匹配表情：' + expression : '' };
    }
    function expressionSampler(expression, duration) {
        const resolved = resolveExpression(expression);
        if (resolved.missing) throw new Error(resolved.reason);
        return { duration, tracks: resolved.weights.map(([index, value]) => ({ kind: 'morph', index, evaluate: () => [value] })) };
    }
    // 准备句柄保存在WeakMap；外部不能注入采样层或把旧模型的动作提交给新模型。
    const preparedActions = new WeakMap();
    function startPrepared(prepared, options = {}) {
        const stored = preparedActions.get(prepared), bound = requireModel();
        if (!stored || stored.bound !== bound || stored.generation !== generation
            || stored.motion !== getProfile()?.motionUrl || stored.helper !== getHelper()) throw new Error('准备动作已失效，请重新准备');
        const priority = number(options.priority, stored.request.priority, 0, 100, '优先级');
        // 自动动作统一经过此门禁，包含语音锚点和SubAI准备句柄。
        const bodily = stored.request.layers.some(layer => layer.sampler.tracks.some(track => ['bone', 'ik'].includes(track.kind)));
        if (bodily && !bodyReady()) throw new Error(ikFailure || '身体IK尚未就绪或已关闭');
        if (bodily && interactiveIK.hasManualTargets()) throw new Error('手动全身IK目标已接管，请释放或重置控制点');
        const result = mixer.start({ ...stored.request, owner: name(options.owner || stored.request.owner),
            priority, clock: options.clock ?? null });
        wake(); return { ...result, buffer: prepared.buffer, warnings: prepared.warnings };
    }
    async function perform(intent = {}, prepareOnly = false) {
        const owner = name(intent.owner || 'ai');
        return operation(owner, async (bound, signal, check) => {
            const layers = [], warnings = [];
            let buffer, baseDuration = number(intent.duration, 2, 1 / 30, 3600, '动作时长');
            const action = intent.action && library.actions.find(a => a.actionId === intent.action);
            const version = action?.versions.find(v => v.id === (intent.version || action.active));
            // 本地登记优先；目录失败不阻止内置模板。异步目录结果仍受当前operation令牌约束。
            const entries = intent.action && !version ? await serverActions.load() : [];
            check();
            const remote = entries.find(entry => entry.name === intent.action);
            if (action && !version) throw new Error('动作版本不存在');
            if (version) {
                let sampler;
                if (version.assetId) sampler = vmdSampler(library.assets.find(a => a.id === version.assetId), bound);
                else {
                    const result = await mplSampler(version.source, bound, signal, check, {
                        duration: intent.duration ?? version.parameters?.duration, count: intent.count ?? version.parameters?.count });
                    sampler = result.sampler; buffer = result.buffer;
                }
                check();
                const base = layer(sampler, { ...version, duration: sampler.format === 'ik-targets' ? sampler.duration : intent.duration ?? version.duration,
                    strength: intent.strength ?? version.strength, mask: intent.mask ?? version.mask });
                layers.push(base); baseDuration = base.start + base.duration;
                for (const patch of version.patches) {
                    const result = await mplSampler(patch.source, bound, signal, check); check();
                    layers.push(layer(result.sampler, patch));
                }
                warnings.push(...sampler.warnings);
            }
            if (remote && !version) {
                const key = 'server:' + remote.id + ':' + remote.url;
                let sampler = cache.get(key)?.sampler;
                if (!sampler) {
                    const bytes = await readHumanVmd(remote.url, signal); check();
                    sampler = createHumanSampler(bytes, bound);
                    cache.set(key, { sampler });
                    if (cache.size > 8) cache.delete(cache.keys().next().value);
                }
                const base = layer(sampler, { ...remote, ...intent, duration: intent.duration ?? remote.duration,
                    strength: intent.strength ?? remote.strength, mask: intent.mask ?? remote.mask });
                layers.push(base); baseDuration = base.duration; warnings.push(...sampler.warnings);
            }
            if (intent.action && !version && !remote) {
                const sampler = createBuiltinIKSampler({ name: intent.action, duration: Math.min(15, baseDuration),
                    strength: intent.strength ?? 0.7, count: intent.count ?? 1 }, bound);
                check();
                // 目标与Morph已按强度缩放；混合层不重复缩小，零强度仍完全释放身体接管。
                layers.push(layer(sampler, { ...intent, strength: (intent.strength ?? 0.7) > 0 ? 1 : 0,
                    gazeStrength: intent.strength ?? 0.7, duration: baseDuration }));
                warnings.push(...sampler.warnings);
            }
            const cycleDuration = Math.max(baseDuration, ...layers.map(l => l.start + l.duration));
            const count = number(intent.count, remote?.count ?? 1, 1, 8, '重复次数');
            if (!Number.isInteger(count)) throw new Error('重复次数需为整数');
            if ((version || remote) && count > 1) {
                const originals = [...layers];
                for (let i = 1; i < count; i++) for (const item of originals) layers.push({ ...item, start: item.start + cycleDuration * i });
            }
            const duration = cycleDuration * (version || remote ? count : 1);
            const expression = intent.expression || version?.expression;
            if (expression) layers.push(layer(expressionSampler(expression, duration),
                { strength: intent.strength ?? 1, mask: ['face'], duration }));
            if (!expression && remote?.id === 'dance' && !version
                && !layers.some(item => item.sampler.tracks.some(track => track.kind === 'morph'))) {
                const face = createDanceExpressionSampler(bound.morphs, duration);
                if (face.tracks.length) layers.push(layer(face, { duration, mask: ['face'], strength: intent.strength ?? remote.strength ?? 1 }));
            }
            if (!layers.length) throw new Error('需要动作或表情');
            check();
            const prepared = Object.freeze({ duration, buffer, warnings });
            preparedActions.set(prepared, { bound, generation, motion: getProfile()?.motionUrl, helper: getHelper(),
                request: { owner, layers, duration, loop: intent.loop ?? version?.loop ?? false,
                    priority: number(intent.priority, 50, 0, 100, '优先级') } });
            return prepareOnly ? prepared : startPrepared(prepared);
        });
    }
    async function playMpl(source, options = {}) {
        const owner = name(options.owner || 'manual:mpl');
        return operation(owner, async (bound, signal, check) => {
            const result = await mplSampler(source, bound, signal, check); check();
            const patch = layer(result.sampler, options);
            const prepared = Object.freeze({ duration: patch.start + patch.duration, buffer: result.buffer, warnings: result.sampler.warnings });
            preparedActions.set(prepared, { bound, generation, motion: getProfile()?.motionUrl, helper: getHelper(),
                request: { owner, layers: [patch], duration: prepared.duration,
                    loop: !!options.loop, priority: number(options.priority, 100, 0, 100, '优先级') } });
            return startPrepared(prepared);
        });
    }
    async function prepareMpl(source, options = {}) {
        const ik = isIKSource(source);
        if (ik) parseIKSource(source); else validateMotionSource(source);
        const owner = name(options.owner || 'subai:prepare');
        return operation(owner, async (bound, signal, check) => {
            const result = await mplSampler(source, bound, signal, check, options); check();
            if (!ik) validateMotionSampler(result.sampler, bound, result.buffer);
            const patch = layer(result.sampler, { strength: options.strength ?? 1 });
            const prepared = Object.freeze({ duration: patch.duration, buffer: result.buffer, warnings: result.sampler.warnings });
            preparedActions.set(prepared, { bound, generation, motion: getProfile()?.motionUrl, helper: getHelper(),
                request: { owner, layers: [patch], duration: patch.duration, loop: false, priority: 40 } });
            return prepared;
        });
    }
    const candidates = {
        list: () => structuredClone(library.candidates),
        async save(value, expectedKey) {
            await saveQueue.catch(() => {});
            requireModel();
            if (expectedKey !== actionKey()) throw new Error('角色或动作库已改变，候选保存已取消');
            if (isIKSource(value.source)) parseIKSource(value.source); else validateMotionSource(value.source);
            const next = structuredClone(library);
            const exists = next.candidates.find(item => item.requestId === value.requestId
                || (item.source === value.source && item.description === value.description
                    && JSON.stringify(item.parameters || {}) === JSON.stringify(value.parameters || {})));
            if (!exists) next.candidates.push({ id: id(), requestId: value.requestId,
                description: value.description, parameters: value.parameters || {}, source: value.source, providerId: value.providerId,
                model: value.model, format: isIKSource(value.source) ? 'ik-targets' : 'mpl', policyVersion: value.policyVersion || 1, createdAt: new Date().toISOString() });
            await persist(next); return exists || next.candidates.at(-1);
        },
        async adopt(candidateId, actionId) {
            const candidate = library.candidates.find(item => item.id === candidateId);
            if (!candidate) throw new Error('候选动作不存在');
            const initial = revision;
            await prepareMpl(candidate.source, { owner: 'candidate:adopt' });
            if (revision !== initial) throw new Error('准备期间动作库已变化');
            const next = structuredClone(library), normalized = name(actionId);
            let action = next.actions.find(item => item.actionId === normalized);
            if (!action) { action = { actionId: normalized, active: '', versions: [] }; next.actions.push(action); }
            const version = { id: id(), parent: action.active || null, source: candidate.source,
                format: candidate.format || 'mpl', parameters: isIKSource(candidate.source) ? candidate.parameters : undefined,
                ...patchOptions({ strength: isIKSource(candidate.source) ? candidate.parameters?.strength ?? 1 : 1 }), patches: [], loop: false, expression: '', createdAt: new Date().toISOString() };
            action.versions.push(version); action.active = version.id;
            next.candidates = next.candidates.filter(item => item.id !== candidateId);
            await persist(next); return version;
        },
        remove(candidateId) {
            requireModel(); const next = structuredClone(library);
            next.candidates = next.candidates.filter(item => item.id !== candidateId); return persist(next);
        },
        retrySave() { requireModel(); return persist(structuredClone(library)); }
    };
    function actionKey() {
        bind();
        const basis = [getProfile()?.motionUrl, getHelper()];
        if (basis.some((value, index) => value !== actionBasis[index])) { actionEpoch++; actionBasis = basis; }
        return [model?.token || '', generation, revision, actionEpoch].join(':');
    }
    function mixPose(mesh) {
        if (mesh !== model?.mesh || !ready || suspended || disposed) return;
        const animateBody = bodyReady() && !interactiveIK.hasManualTargets();
        const gazeEnabled = !interactiveIK.hasManualTargets();
        const candidateHead = model.bindings['bones:head'] || model.bindings['bones:neck'];
        const head = candidateHead && !candidateHead.dynamic ? candidateHead : null;
        let heldHead = head && heldBody.get(head.bone);
        // 先恢复身体保持基准，再计算注视，使共有眼的继承仍在 PMX 阶段生效。
        if (!animateBody && head && !heldHead) {
            heldHead = { position: head.bone.position.clone(), rotation: head.bone.quaternion.clone() };
            heldBody.set(head.bone, heldHead);
        }
        if (!animateBody && heldHead) {
            head.bone.position.copy(heldHead.position); head.bone.quaternion.copy(heldHead.rotation);
        }
        const state = manualExpressions.getState();
        const eyes = mixer.occupiedEyes(model) || [...external.values()].some(weights =>
            [...weights.keys()].some(index => model.morphs.find(m => m.index === index)?.panel === 2));
        const weights = mixer.mix(model, physiology.sample(model, mixer.clock, eyes, state.items),
            [...external.values()].map(weights => ({ id: 0, priority: 50, weights })),
            gazeEnabled ? (save, occupied, rotations) => gaze.apply(model, getCamera?.(), frameDelta, save, occupied, rotations) : null,
            animateBody);
        heldGazeHead = !animateBody && gazeEnabled && head ? { bone: head.bone, rotation: head.bone.quaternion.clone() } : null;
        manualExpressions.setHuman(model.token, [...weights]);
    }
    function avoidArms(mesh, delta, physics) {
        if (mesh !== model?.mesh || !ready || suspended || disposed) return;
        const indices = controlledBodyIndices();
        if (bodyReady()) {
            interactiveIK.apply(model, delta, { targets: mixer.ikTargets() });
            if (bodyReady()) for (const index of indices) {
                const bone = model.bones[index];
                if (bone.dynamic) continue;
                const saved = heldBody.get(bone.bone);
                if (saved) { saved.position.copy(bone.bone.position); saved.rotation.copy(bone.bone.quaternion); }
                else heldBody.set(bone.bone, { position: bone.bone.position.clone(), rotation: bone.bone.quaternion.clone() });
            }
            if (bodyReady()) return;
            ikFailure = interactiveIK.getState().reason || '身体IK运行失败';
            warning = ikFailure;
            // 求解异常已恢复原骨架，避免下一帧将最后一次牵引姿态写回。
            heldBody.clear();
            stop();
        }
        // 初始化中、失败或显式关闭时保持身体，不让旧VMD/MPL绕过求解器写最终身体。
        for (const index of indices) {
            const item = model.bones[index]; if (item.dynamic) continue;
            const pose = heldBody.get(item.bone);
            if (!pose) heldBody.set(item.bone, { position: item.bone.position.clone(), rotation: item.bone.quaternion.clone() });
            else { item.bone.position.copy(pose.position); item.bone.quaternion.copy(pose.rotation); }
        }
        // 身体保持不能覆盖本帧已参与 PMX 继承计算的头部注视。
        if (heldGazeHead) heldGazeHead.bone.quaternion.copy(heldGazeHead.rotation);
        mesh.updateMatrixWorld(true);
    }
    function observeArms(mesh, physics) {
        if (mesh === model?.mesh && ready && !suspended && armAvoidanceEnabled && !interactiveIK.isPhysicsEnabled()) armAvoidance.observe(physics, helperBound?.enabled.physics === false);
    }
    function before(delta, helper) {
        bind();
        const key = getProfile()?.motionUrl || '';
        if (motionKey && key !== motionKey) stop();
        motionKey = key;
        const paused = blocked();
        if (paused && !suspended) { stop(); gaze.reset(); clearInteractiveIK(); }
        suspended = paused;
        frameDelta = Math.max(0, Math.min(0.1, delta));
        armAvoidance.restore(); interactiveIK.restore(); mixer.restore();
        if (!paused) mixer.advance(delta);
        if (helper !== helperBound) {
            detach();
            if (helper && model) {
                helper.onHumanPose = mixPose; helper.onHumanAfterIK = avoidArms;
                helper.onHumanAfterPhysics = observeArms; helperBound = helper;
            }
        }
        if (!paused && ready && ikWanted && !ikPending && !ikFailure && !bodyReady()) void ensureDefaultIK();
    }
    function lifecycle() { if (document.hidden) { suspended = true; stop(); gaze.reset(); clearInteractiveIK(); } else { suspended = !rendererVisible; wake(); } }
    const pagehide = () => { stop(); gaze.reset(); clearInteractiveIK(); };
    document.addEventListener('visibilitychange', lifecycle);
    window.addEventListener('pagehide', pagehide);
    const learn = {
        list: () => structuredClone(library.actions),
        async register(value) {
            requireModel();
            const actionId = name(value.actionId);
            return operation('learn', async (bound, signal, check) => {
                const initialRevision = revision;
                const next = structuredClone(library), old = next.actions.find(a => a.actionId === actionId);
                if (old?.versions.length >= 16) throw new Error('每个行为最多16版本');
                const version = { id: id(), parent: old?.active || null, ...patchOptions(value), patches: [],
                    loop: !!value.loop, expression: value.expression || '', createdAt: new Date().toISOString() };
                if (value.source) { version.source = validateSource(value.source); version.format = isIKSource(value.source) ? 'ik-targets' : 'mpl'; }
                else {
                    const buffer = await readHumanVmd(value.vmd || getProfile()?.motionUrl, signal); check();
                    const sampler = createHumanSampler(buffer, bound);
                    if (!sampler.tracks.some(track => bound.allowed(track, version.mask))) throw new Error('当前VMD没有可控制轨道');
                    version.assetId = id(); next.assets.push({ id: version.assetId, buffer });
                }
                if (version.source) await mplSampler(version.source, bound, signal, check);
                check();
                if (old) { old.versions.push(version); old.active = version.id; }
                else next.actions.push({ actionId, active: version.id, versions: [version] });
                if (initialRevision !== revision) throw new Error('准备期间动作库已改变，请重新登记');
                await persist(next); check(); return version;
            });
        },
        async revise(actionId, patch) {
            requireModel();
            return operation('learn', async (bound, signal, check) => {
                const initialRevision = revision;
                const next = structuredClone(library), action = next.actions.find(a => a.actionId === actionId);
                if (!action || action.versions.length >= 16) throw new Error('行为不存在或已达到16版本');
                const base = action.versions.find(v => v.id === action.active);
                if (base.patches.length >= 8) throw new Error('每个版本最多8层修正');
                const result = await mplSampler(patch.source, bound, signal, check); check();
                layer(result.sampler, patch);
                const version = { ...base, id: id(), parent: base.id, patches: [...base.patches,
                    { ...patchOptions(patch), source: patch.source }], createdAt: new Date().toISOString() };
                action.versions.push(version); action.active = version.id;
                if (initialRevision !== revision) throw new Error('编译期间动作库已改变，请重新修正');
                await persist(next); check(); return version;
            });
        },
        selectVersion(actionId, versionId) {
            requireModel(); const next = structuredClone(library), action = next.actions.find(a => a.actionId === actionId);
            if (!action?.versions.some(v => v.id === versionId)) throw new Error('行为版本不存在');
            action.active = versionId; return persist(next);
        },
        expression(presetName, weights) {
            requireModel(); const next = structuredClone(library); next.presets[name(presetName)] = weights; return persist(next);
        },
        reflex(rule) {
            requireModel(); const next = structuredClone(library), normalized = normalizeHumanReflex(rule);
            next.rules = next.rules.filter(r => r.id !== normalized.id); next.rules.push(normalized); return persist(next);
        },
        removeReflex(ruleId) {
            requireModel(); const next = structuredClone(library); next.rules = next.rules.filter(r => r.id !== ruleId); return persist(next);
        },
        mappings(value) {
            const bound = requireModel(), next = structuredClone(library); next.mappings = structuredClone(value);
            validateDefinitions(next); stop(); mixer.restore(); cache.clear();
            model = createHumanModel(bound.mesh, manualExpressions.getState(), next.mappings);
            gaze.reset();
            return persist(next);
        },
        export() { requireModel(); return exportHumanLibrary(library); },
        async import(file) {
            return operation('learn', async (bound, signal, check) => {
                const initialRevision = revision;
                const next = validateDefinitions(await importHumanLibrary(file)); check();
                if (initialRevision !== revision) throw new Error('读取期间动作库已改变，请重新导入');
                for (const [owner, controller] of pending) if (owner !== 'learn') { controller.abort(); pending.delete(owner); }
                mixer.clear(); cache.clear(); external.clear(); physiology.reset(); reflex.reset();
                model = createHumanModel(bound.mesh, manualExpressions.getState(), next.mappings);
                gaze.set({ ...DEFAULT_GAZE, ...next.gaze });
                physiology.set({ breathing: true, blinking: true, strength: 0.35, ...next.physiology }); await persist(next); check();
            });
        }
    };
    return Object.freeze({
        capabilities() { bind(); return model ? { ...model.snapshot(), ikTargets: Object.keys(IK_TARGET_BONES).filter(key => {
            const bone = model.bindings['bones:' + IK_TARGET_BONES[key]]; return bone && !bone.dynamic;
        }) } : { missing: ['尚未加载PMX'], bones: [], morphs: [], bindings: {}, ikTargets: [] }; },
        getState() { bind(); return { ready, token: model?.token, signature: model?.signature, revision, warning,
            physiology: physiology.get(), gaze: gaze.get(), gazeStatus: gaze.status(model), interactiveIK: interactiveIK.getState(), automaticMotionBlocked: bodyBlocked(), layers: mixer.snapshot(), pending: pending.size,
            actions: learn.list(), candidates: candidates.list(), presets: structuredClone(library.presets), rules: structuredClone(library.rules),
            mappings: structuredClone(library.mappings) }; },
        physiology: {
            get: physiology.get,
            set(value) {
                requireModel(); const next = structuredClone(library);
                next.physiology = physiology.set(value); return persist(next);
            }
        },
        gaze: {
            get: gaze.get,
            set(value) {
                requireModel(); const next = structuredClone(library);
                next.gaze = gaze.set(value); return persist(next);
            },
            point(x, y) { requireModel(); const changed = gaze.point(model, getCamera?.(), x, y); if (changed) wake(); return changed; },
            reset() { gaze.returnToCamera(); wake(); }
        },
        getInteractiveIKState: () => interactiveIK.getState(),
        setInteractiveIKEnabled(value) {
            if (value && window.DisplayMmd?.startup?.ikDisabled) throw new Error('本页 URL 已关闭人体 IK');
            const bound = requireModel();
            if (value) { ikMarkersVisible = true; interactiveIK.setMarkersVisible(true); }
            ikWanted = value === true; ikFailure = ''; ikInitialization = null;
            ikLoadEpoch++; ikPending = false; actionEpoch++;
            if (value) { stop(); window.DisplayMmdChatActions?.stop?.(); }
            armAvoidance.restore();
            try {
                const result = interactiveIK.setEnabled(value, bound); wake(); return result;
            } catch (error) {
                ikWanted = false; ikFailure = error.message; wake(); throw error;
            }
        },
        resetInteractiveIK() { requireModel(); armAvoidance.restore(); interactiveIK.resetTargets(); wake(); return interactiveIK.getState(); },
        setInteractiveMarkerDiameter(value) { const result = interactiveIK.setMarkerDiameter(value); wake(); return result; },
        setInteractiveMarkersVisible(value) { ikMarkersVisible = value === true; interactiveIK.setMarkersVisible(ikMarkersVisible); wake(); },
        async setInteractiveIKMode(value) {
            if (value !== 'physics') throw new Error('全身 IK 仅支持 WASM SIMD');
            const bound = requireModel(), epoch = ++ikLoadEpoch;
            ikFailure = ''; ikInitialization = null;
            ikPending = true; actionEpoch++; stop(); window.DisplayMmdChatActions?.stop?.(); armAvoidance.restore();
            try {
                const result = await interactiveIK.setMode(value, bound);
                if (epoch !== ikLoadEpoch || model !== bound || disposed || blocked()) throw new Error('人体物理初始化已取消');
                wake(); return result;
            } finally { if (epoch === ikLoadEpoch) { ikPending = false; actionEpoch++; } }
        },
        setInteractiveBodySettings(value) { requireModel(); return interactiveIK.setBodySettings(value); },
        setInteractiveTargetState(key, position, rotation) { requireModel(); return interactiveIK.setTargetState(key, position, rotation); },
        setInteractiveTarget(key, position, rotation) { requireModel(); return interactiveIK.setTarget(key, position, rotation); },
        actionKey, candidates, prepareMpl, prepareMotion: prepareMpl, reflex, learn, serverActions, perform, prepare: intent => perform(intent, true), startPrepared, mpl: { play: playMpl,
            // 正式内置模板源码与播放共用同一IK计划，旧MPL手写和用户版本仍可直接预览。
            advancedSource: options => JSON.stringify(createBuiltinIKPlan(options, requireModel()).plan)
        }, stop, getRequest: mixer.state,
        setArmAvoidanceEnabled(value) {
            armAvoidanceEnabled = value === true;
            try { localStorage.setItem(ARM_AVOIDANCE_KEY, String(armAvoidanceEnabled)); }
            catch (error) { /* 存储受限仍在当前页面生效。 */ }
            wake(); return armAvoidanceEnabled;
        },
        getArmAvoidanceState: () => ({ enabled: armAvoidanceEnabled, ...armAvoidance.getState() }),
        face: { set: (...args) => manualExpressions.set(...args), clear: (...args) => manualExpressions.clear(...args), resolve: resolveExpression },
        mouth: {
            setWeights: (token, weights) => manualExpressions.setTransient(token, weights),
            play(text) {
                if (!window.DisplayMmdLipSyncPreview) throw new Error('口型模块尚未加载');
                return window.DisplayMmdLipSyncPreview.play(text);
            },
            stop(sequence) { window.DisplayMmdLipSyncPreview?.stop(sequence); },
            getState: () => window.DisplayMmdLipSyncPreview?.getState() || { phase: '', sequence: 0 }
        },
        setExpressionWeights(owner, token, entries) {
            bind();
            if (!model || token !== model.token) return false;
            const allowed = new Set(model.morphs.map(m => m.index)), weights = new Map();
            for (const [index, value] of entries || []) {
                if (!allowed.has(index) || !Number.isFinite(value)) return false;
                weights.set(index, Math.max(0, Math.min(1, value)));
            }
            if (weights.size) external.set(owner, weights); else external.delete(owner);
            wake(); return true;
        },
        before,
        setVisible(value) { rendererVisible = value === true; suspended = !rendererVisible || document.hidden; if (suspended) { stop(); gaze.reset(); clearInteractiveIK(); } },
        dispose() {
            disposed = true; generation++; stop(); mixer.clear(); detach(); cache.clear();
            gaze.reset(); armAvoidance.dispose(); interactiveIK.dispose(); releasePointer();
            document.removeEventListener('visibilitychange', lifecycle); window.removeEventListener('pagehide', pagehide);
        }
    });
}
