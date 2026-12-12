import { createWasmHumanDrive, loadHumanWasm } from './mmd-human-wasm.mjs';
import { Group, Mesh, MeshBasicMaterial, Plane, Quaternion, Raycaster, SphereGeometry, Vector2, Vector3 } from 'three';
import { createHumanPhysicsRig } from './mmd-human-physics-rig.mjs';
import { BODY_STATES, normalizeBodySettings } from './mmd-human-body-settings.mjs';

import { normalizeMarkerDiameter, projectIKMarker, pickIKMarker } from './mmd-human-ik-markers.mjs';
import { createAutomaticIKTargets } from './mmd-human-ik-targets.mjs';

const TARGETS = [
    { key: 'head', label: '头部', bone: 'head', color: 0xffd166 },
    { key: 'leftHand', label: '左手', bone: 'leftWrist', color: 0xff7777 },
    { key: 'rightHand', label: '右手', bone: 'rightWrist', color: 0x78aaff },
    { key: 'leftKnee', label: '左膝', bone: 'leftKnee', color: 0xffad66 },
    { key: 'rightKnee', label: '右膝', bone: 'rightKnee', color: 0xf2e66c },
    { key: 'leftFoot', label: '左脚', bone: 'leftAnkle', color: 0x77dfb0 },
    { key: 'rightFoot', label: '右脚', bone: 'rightAnkle', color: 0xd59bff },
];
const BODY_TARGETS = [...TARGETS,
    { key: 'pelvis', label: '骨盆', bone: 'hips', color: 0xffffff },
    { key: 'chest', label: '胸部', bone: 'upperBody', color: 0xffb0d8 },
    { key: 'leftElbow', label: '左肘', bone: 'leftElbow', color: 0xff7777 },
    { key: 'rightElbow', label: '右肘', bone: 'rightElbow', color: 0x78aaff }];
const MAX_DRAG_DISTANCE = 10;

// PMX 控制点使用原骨架姿态作为每帧基准，不把 IK 修正累计到 VMD 或物理骨骼。
export function createHumanIK({ getScene, getCamera, canvas, onChange = () => {},
    loadWasm = loadHumanWasm } = {}) {
    const raycaster = new Raycaster(), pointer = new Vector2(), plane = new Plane();
    const planeNormal = new Vector3(), intersection = new Vector3();
    let enabled = false, bound = null, helperRoot = null, handles = [], drag = null;
    const notifyChange = () => onChange();
    let wasmModule = null, bodyRig = null, bodyDrive = null, loadEpoch = 0, selected = '';
    let bodySettings = normalizeBodySettings(), markerDiameter = normalizeMarkerDiameter();
    let automaticTargetCount = 0;
    let markersVisible = true;
    let state = { enabled: false, available: false, targets: 0, activeTargets: 0, unreachable: 0, reason: '已关闭' };

    function stopDrag() {
        if (!drag) return;
        const pointerId = drag.pointerId;
        drag = null;
        try {
            if (canvas?.hasPointerCapture?.(pointerId)) canvas.releasePointerCapture(pointerId);
        } catch (error) { /* 页面切换期间浏览器可能已自动释放指针。 */ }
    }
    function disposeHelpers() {
        stopDrag();
        for (const handle of handles) {
            helperRoot?.remove(handle.mesh);
            handle.mesh.geometry.dispose();
            handle.mesh.material.dispose();
        }
        handles = [];
        if (helperRoot) helperRoot.removeFromParent();
        helperRoot = null;
    }
    function restore() {
        bodyRig?.restore();
        if (bound?.mesh) bound.mesh.updateMatrixWorld(true);
    }
    function resetTargets() {
        stopDrag(); restore(); bodyDrive?.reset();
        for (const handle of handles) { handle.active = false; handle.positionState = 'Off'; handle.rotationState = 'Off'; }
        state = { ...state, activeTargets: 0, unreachable: 0, reason: enabled ? (state.available ? '' : state.reason) : '已关闭' };
        notifyChange();
    }
    function reset() {
        automaticTargetCount = 0;
        loadEpoch++; restore(); bodyDrive?.dispose(); bodyDrive = null; bodyRig = null;
        enabled = false;
        disposeHelpers();
        bound = null;
        selected = '';
        state = { enabled: false, available: false, targets: 0, activeTargets: 0, unreachable: 0, reason: '已关闭' };
    }
    // 加载、建模和步进异常共用释放路径，防止残留目标和骨骼增量。
    function disableWithError(error) {
        reset();
        wasmModule = null;
        state.reason = 'WASM SIMD 全身 IK 已关闭：' + error.message;
        notifyChange();
    }
    function bind(model) {
        if (bound === model) return;
        loadEpoch++;
        restore(); bodyDrive?.dispose(); bodyDrive = null; bodyRig = null;
        disposeHelpers(); bound = model;
        if (!model || !enabled) {
            state = { enabled, available: false, targets: 0, activeTargets: 0, unreachable: 0,
                reason: enabled ? '等待PMX模型' : '已关闭' };
            return;
        }
        const scene = getScene?.();
        if (!scene) throw new Error('三维场景尚未就绪');
        bodyRig = createHumanPhysicsRig(model);
        bodyDrive = createWasmHumanDrive(wasmModule, bodyRig);
        // 独立场景容器让控制点留在世界空间，不跟随模型根节点移动。
        helperRoot = new Group();
        scene.add(helperRoot);
        model.mesh.updateMatrixWorld(true);
        const specs = BODY_TARGETS;
        for (const spec of specs) {
            const endpoint = model.bindings['bones:' + spec.bone];
            if (!endpoint || endpoint.dynamic) continue;
            const node = bodyRig.nodes.find(node => node.bone === endpoint.bone);
            if (!node) continue;
            const material = new MeshBasicMaterial({ color: spec.color, depthTest: false, depthWrite: false });
            const mesh = new Mesh(new SphereGeometry(1, 12, 8), material);
            mesh.renderOrder = 1200;
            mesh.userData.humanIKTarget = spec.key;
            helperRoot.add(mesh);
            handles.push({ ...spec, endpoint, mesh, node, target: new Vector3(),
                targetRotation: endpoint.bone.getWorldQuaternion(new Quaternion()), positionState: 'Off', rotationState: 'Off', active: false });
        }
        for (const handle of handles) {
            handle.endpoint.bone.getWorldPosition(handle.target);
            handle.mesh.position.copy(handle.target);
        }
        resizeMarkers();
        selected = handles[0]?.key || '';
        const missing = specs.filter(spec => !handles.some(handle => handle.key === spec.key)).map(spec => spec.label);
        state = { enabled, available: handles.length > 0, targets: handles.length, activeTargets: 0, unreachable: 0,
            reason: handles.length ? (missing.length ? '部分控制点不可用：' + missing.join('、') : '') : '未找到可用的头/腕/踝语义骨骼链' };
    }
    function ndc(event) {
        const rect = canvas?.getBoundingClientRect?.();
        if (!rect?.width || !rect?.height) return false;
        const stage = window.DisplayStage, geometry = stage?.getRotationGeometry?.();
        if (geometry && typeof stage.mapViewportPointToStage === 'function') {
            const point = stage.mapViewportPointToStage(event.clientX, event.clientY, rect, geometry);
            if (!point) return false;
            pointer.set(point.normalizedX, point.normalizedY);
            return true;
        }
        pointer.set((event.clientX - rect.left) / rect.width * 2 - 1,
            1 - (event.clientY - rect.top) / rect.height * 2);
        return true;
    }
    function markerGeometry() { return window.DisplayStage?.getRotationGeometry?.(); }
    function resizeMarkers() {
        const camera = getCamera?.(), rect = canvas?.getBoundingClientRect?.(), geometry = markerGeometry();
        if (!camera || !rect) return;
        for (const handle of handles) {
            const screen = projectIKMarker(handle.mesh.getWorldPosition(new Vector3()), camera, rect, geometry, markerDiameter);
            handle.mesh.visible = markersVisible && screen?.visible === true;
            if (screen?.radius > 0) handle.mesh.scale.setScalar(screen.radius);
        }
    }
    function pick(event) {
        const camera = getCamera?.(), rect = canvas?.getBoundingClientRect?.();
        if (!camera || !rect) return null;
        resizeMarkers();
        return pickIKMarker(handles, { x: event.clientX, y: event.clientY }, camera, rect, markerGeometry(), markerDiameter);
    }
    function pointerDown(event) {
        if (!enabled || !markersVisible || !state.available || event.button !== 0 || event.isPrimary === false) return;
        const hit = pick(event), handle = handles.find(item => item.mesh === hit?.object);
        if (!handle) return;
        event.stopImmediatePropagation(); event.preventDefault();
        selected = handle.key;
        if (handle.positionState === 'Hold') { notifyChange(); return; }
        handle.endpoint.bone.getWorldPosition(handle.target);
        if (handle.positionState !== 'Comply') handle.positionState = 'On';
        handle.active = true;
        const camera = getCamera();
        camera.getWorldDirection(planeNormal).normalize();
        plane.setFromNormalAndCoplanarPoint(planeNormal, handle.target);
        // 以真实抓取点为基准，避免在标记边缘按下后目标跳到鼠标中心。
        const offset = new Vector3();
        if (ndc(event)) {
            raycaster.setFromCamera(pointer, camera);
            if (raycaster.ray.intersectPlane(plane, intersection)) offset.subVectors(handle.target, intersection);
        }
        drag = { handle, offset, moved: false, pointerId: event.pointerId, start: new Vector2(event.clientX, event.clientY) };
        let captured = false;
        try {
            if (canvas.setPointerCapture) {
                canvas.setPointerCapture(event.pointerId);
                captured = canvas.hasPointerCapture ? canvas.hasPointerCapture(event.pointerId) : true;
            }
        } catch (error) { /* pointerup仍由window兜底。 */ }
        drag.fallback = !captured;
        state.activeTargets = handles.filter(item => item.active).length;
        state.unreachable = 0;
        state.reason = '';
        notifyChange();
    }
    function pointerMove(event) {
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (drag.fallback ? event.currentTarget !== window : event.currentTarget !== canvas) return;
        event.stopImmediatePropagation(); event.preventDefault();
        if (drag.moved || Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) > MAX_DRAG_DISTANCE) {
            drag.moved = true;
            const camera = getCamera();
            if (!camera || !ndc(event)) return;
            raycaster.setFromCamera(pointer, camera);
            if (raycaster.ray.intersectPlane(plane, intersection)) drag.handle.target.copy(intersection).add(drag.offset);
        } else return;
        drag.handle.mesh.position.copy(drag.handle.target);
        notifyChange();
    }
    function pointerUp(event) {
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (drag.fallback ? event.currentTarget !== window : event.currentTarget !== canvas) return;
        event.stopImmediatePropagation(); event.preventDefault(); stopDrag(); notifyChange();
    }
    function apply(model, delta = 1 / 60, automatic = null) {
        if (!enabled || !model) return;
        try {
            bind(model);
            if (!state.available) return;
            restore();
            const active = handles.filter(handle => handle.active);
            const animated = bodyRig.animatedPoses();
            const goals = !active.length && automatic
                ? createAutomaticIKTargets(bodyRig, animated, automatic.targets) : active;
            automaticTargetCount = !active.length && automatic ? goals.length : 0;
            bodyDrive.step(delta, animated, goals, bodySettings);
            state.unreachable = goals.filter(goal => (!goal.automatic || goal.explicit) && goal.positionState !== 'Off'
                && bodyRig.targetToLocal(goal.node.bone.getWorldPosition(new Vector3()))
                    .distanceTo(bodyRig.targetToLocal(goal.target)) > 0.05).length;
            state.reason = state.unreachable ? '部分目标受关节限位、碰撞或牵引强度影响，尚未到达' : '';
            updateMarkers();
        } catch (error) {
            disableWithError(error);
        }
    }
    function updateMarkers() {
        if (!bound || !enabled) return;
        bound.mesh.updateMatrixWorld(true);
        for (const handle of handles) {
            if (!handle.active || handle.positionState === 'Off') handle.endpoint.bone.getWorldPosition(handle.target);
            handle.mesh.position.copy(handle.target);
        }
        resizeMarkers();
    }
    function setEnabled(value, model) {
        if (value && globalThis.window?.DisplayMmd?.startup?.ikDisabled) throw new Error('本页 URL 已关闭人体 IK');
        automaticTargetCount = 0;
        loadEpoch++; restore(); stopDrag();
        enabled = value === true;
        if (!enabled) {
            bodyDrive?.dispose(); bodyDrive = null; bodyRig = null;
            disposeHelpers(); bound = null;
            state = { enabled: false, available: false, targets: 0, activeTargets: 0, unreachable: 0, reason: '已关闭' };
            notifyChange(); return getState();
        }
        try {
            if (!wasmModule) throw new Error('请先加载人体内核');
            bind(model || bound);
            if (!state.available) throw new Error(state.reason || '当前模型无法启用全身 IK');
        } catch (error) {
            disableWithError(error);
            throw error;
        }
        notifyChange(); return getState();
    }
    async function setMode(value) {
        if (globalThis.window?.DisplayMmd?.startup?.ikDisabled) throw new Error('本页 URL 已关闭人体 IK');
        if (value !== 'physics') throw new Error('全身 IK 仅支持 WASM SIMD');
        if (wasmModule) return getState();
        const epoch = ++loadEpoch;
        state.reason = '正在加载 WASM SIMD 全身 IK…';
        notifyChange();
        try {
            const loaded = await loadWasm();
            if (epoch !== loadEpoch) return getState();
            if (!(loaded instanceof WebAssembly.Module)) throw new Error('人体内核无效');
            wasmModule = loaded;
            state.reason = '';
            notifyChange();
        } catch (error) {
            if (epoch !== loadEpoch) return getState();
            disableWithError(error);
            throw error;
        }
        return getState();
    }
    function setBodySettings(value) {
        // 多次只更新一个部位时保留其他调整，随后归一化并复制，避免输入引用污染内部设置。
        const incoming = value?.dampingMultipliers;
        const dampingMultipliers = incoming && typeof incoming === 'object' && !Array.isArray(incoming)
            ? { ...bodySettings.dampingMultipliers, ...incoming } : bodySettings.dampingMultipliers;
        bodySettings = normalizeBodySettings({ ...bodySettings, ...value, dampingMultipliers }); notifyChange(); return getState();
    }
    function setTargetState(key, positionState, rotationState) {
        const handle = handles.find(handle => handle.key === key);
        if (!handle) throw new Error('请先启用身体物理模式并选择控制点');
        if (!BODY_STATES.includes(positionState) || !BODY_STATES.includes(rotationState)) throw new Error('不支持的控制点状态');
        if (positionState === 'Off' && drag?.handle === handle) stopDrag();
        if (handle.positionState === 'Off' && positionState !== 'Off') handle.endpoint.bone.getWorldPosition(handle.target);
        if (handle.rotationState === 'Off' && rotationState !== 'Off') handle.endpoint.bone.getWorldQuaternion(handle.targetRotation);
        handle.positionState = positionState; handle.rotationState = rotationState;
        handle.active = positionState !== 'Off' || rotationState !== 'Off'; selected = key;
        updateMarkers();
        notifyChange(); return getState();
    }
    function setTarget(key, position, rotation) {
        const handle = handles.find(handle => handle.key === key);
        if (!handle) throw new Error('控制点不存在');
        if (!position && !rotation) throw new Error('请提供目标位置或旋转');
        if (position) {
            const values = position.isVector3 ? position.toArray() : position;
            if (!Array.isArray(values) || values.length !== 3 || !values.every(Number.isFinite)) throw new Error('目标位置需要三个有限数值');
            if (handle.positionState === 'Hold') throw new Error('请将位置状态改为On后移动保持目标');
            handle.target.fromArray(values); handle.positionState = handle.positionState === 'Comply' ? 'Comply' : 'On';
        }
        if (rotation) {
            const values = rotation.isQuaternion ? rotation.toArray() : rotation;
            if (!Array.isArray(values) || values.length !== 4 || !values.every(Number.isFinite) || Math.hypot(...values) < 1e-8) throw new Error('目标旋转需要有效四元数');
            if (handle.rotationState === 'Hold') throw new Error('请将旋转状态改为On后移动保持目标');
            handle.targetRotation.fromArray(values).normalize(); handle.rotationState = handle.rotationState === 'Comply' ? 'Comply' : 'On';
        }
        handle.active = true; selected = key; notifyChange(); return getState();
    }
    // 图片拟合可在异步任务结束时核对绑定，全部目标校验完再一次性提交。
    function poseBinding() {
        if (!enabled || !bodyRig || !bodyDrive) return null;
        return { model: bound, rig: bodyRig };
    }
    function submitPoseTargets(targets) {
        const proposed = targets.map(target => ({ ...target, handle: handles.find(handle => handle.key === target.key) })).filter(target => target.handle);
        if (new Set(proposed.map(item => item.handle)).size < 3) throw new Error('当前模型可用的图片姿态控制点不足');
        for (const { position, rotation } of proposed) {
            if (position?.length !== 3 || !position.every(Number.isFinite)) throw new Error('图片姿态目标位置无效');
            if (rotation && (rotation.length !== 4 || !rotation.every(Number.isFinite) || Math.hypot(...rotation) < 1e-8))
                throw new Error('图片姿态目标旋转无效');
        }
        stopDrag();
        for (const handle of handles) { handle.positionState = 'Off'; handle.rotationState = 'Off'; handle.active = false; }
        for (const target of proposed) {
            const handle = target.handle;
            handle.target.fromArray(target.position); handle.positionState = 'On'; handle.active = true;
            if (target.rotation) { handle.targetRotation.fromArray(target.rotation).normalize(); handle.rotationState = 'On'; }
        }
        state = { ...state, unreachable: 0, reason: '' };
        selected = proposed[0].key; updateMarkers(); notifyChange(); return getState();
    }
    function setMarkerDiameter(value) {
        markerDiameter = normalizeMarkerDiameter(value); resizeMarkers(); notifyChange(); return getState();
    }
    function setMarkersVisible(value) {
        markersVisible = value === true;
        if (!markersVisible) stopDrag();
        resizeMarkers(); notifyChange();
    }
    function getState() {
        const camera = getCamera?.(), rect = canvas?.getBoundingClientRect?.();
        return { ...state, mode: wasmModule ? 'physics' : null, backend: 'wasm-simd', markerDiameter, markersVisible, automaticTargets: automaticTargetCount, settings: { ...bodySettings, dampingMultipliers: { ...bodySettings.dampingMultipliers } }, selected, enabled, targets: handles.length,
            activeTargets: handles.filter(handle => handle.active).length, physics: bodyDrive?.getState() || null,
            controls: handles.map(handle => {
                const achieved = handle.endpoint.bone.getWorldPosition(new Vector3());
                // 活动标记停留在目标点，屏幕位置必须投影标记；达成位置单独用于误差诊断。
                const screen = projectIKMarker(handle.mesh.getWorldPosition(new Vector3()), camera, rect, markerGeometry(), markerDiameter);
                return { key: handle.key, label: handle.label, positionState: handle.positionState, rotationState: handle.rotationState,
                    target: handle.target.toArray(), rotation: handle.targetRotation.toArray(), achieved: achieved.toArray(),
                    screen: screen ? { x: screen.x, y: screen.y, visible: markersVisible && screen.visible, diameter: markerDiameter } : null };
            }) };
    }

    canvas?.addEventListener('pointerdown', pointerDown, true);
    canvas?.addEventListener('pointermove', pointerMove, true);
    canvas?.addEventListener('pointerup', pointerUp, true);
    canvas?.addEventListener('pointercancel', pointerUp, true);
    window.addEventListener('pointermove', pointerMove, true);
    window.addEventListener('pointerup', pointerUp, true);
    window.addEventListener('pointercancel', pointerUp, true);

    return {
        apply, restore, reset, resetTargets, setEnabled, setMode, setBodySettings, setTargetState, setTarget, setMarkerDiameter, setMarkersVisible, getState, poseBinding, submitPoseTargets,
        isPhysicsEnabled: () => enabled && bodyDrive !== null,
        isAvailable: () => state.available,
        hasManualTargets: () => handles.some(handle => handle.active) || !!drag,
        dispose() {
            reset();
            canvas?.removeEventListener('pointerdown', pointerDown, true);
            canvas?.removeEventListener('pointermove', pointerMove, true);
            canvas?.removeEventListener('pointerup', pointerUp, true);
            canvas?.removeEventListener('pointercancel', pointerUp, true);
            window.removeEventListener('pointermove', pointerMove, true);
            window.removeEventListener('pointerup', pointerUp, true);
            window.removeEventListener('pointercancel', pointerUp, true);
        }
    };
}
