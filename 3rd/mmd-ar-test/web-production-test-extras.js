'use strict';

// 正式核心复用后，只为独立测试包追加顶点后端及阴影诊断。
const once = (source, anchor, replacement) => {
    if (source.split(anchor).length !== 2) throw new Error(`测试扩展锚点缺失或重复：${anchor.slice(0, 90)}`);
    return source.replace(anchor, replacement);
};

function addClothSupport(source, operation, args) {
    source = source.replace("function normalizePhysicsSolver() { return 'wasm-pgs'; }",
        "function normalizePhysicsSolver(value) { return ['ammo', 'xpbd', 'xpbd-webgl', 'wasm-pgs'].includes(value) ? value : 'wasm-pgs'; }");
    source = source.replace('function normalizePhysicsSolver(value) {',
        "function normalizePhysicsSolver(value) {\n    if (['vertex-cloth', 'vertex-cloth-gpu'].includes(value)) return value;");
    // 正式版只保留 PGS。测试副本按本次选择初始化后端，切 VMD 时也沿用同一求解器。
    if (operation === 'addSolverHelper' && source.includes('await ensureWasmPgsPhysics();')) {
        source = once(source, 'await ensureWasmPgsPhysics();',
            "if (physicsSolver === 'wasm-pgs') await ensureWasmPgsPhysics();\n        else if (!['xpbd', 'xpbd-webgl'].includes(physicsSolver)) await ensurePhysics();");
        source = once(source, "physicsSolver: 'wasm-pgs', physics: true", 'physics: true');
    }
    if (operation === 'addSolverRuntime' && source.includes('ensurePhysics: ensureWasmPgsPhysics')) {
        source = "import { ensureWasmPgsPhysics } from './mmd-wasm-pgs-physics.mjs';\n" +
            once(source, "ensurePhysics: ensureWasmPgsPhysics, physicsEnabled: physicsEnabled, physicsSolver: 'wasm-pgs'",
                "ensurePhysics: physicsSolver === 'wasm-pgs' ? ensureWasmPgsPhysics : ensureAmmoPhysics, physicsEnabled, physicsSolver");
    }
    if (operation === 'addSolverAnimationHelper' && source.includes('return new WasmPgsPmxPhysics(')) {
        source = `import { XpbdPmxPhysics } from '${args[0]}';\n` +
            once(source, 'return new WasmPgsPmxPhysics(', `const Solver = { ammo: MMDPhysics, xpbd: XpbdPmxPhysics }[params.physicsSolver] || WasmPgsPmxPhysics;
        return new Solver(`);
    }
    const handlers = {
        addSolverHelper: text => text.replace("physics.engine === 'xpbd'", "physics.engine === 'xpbd' || ['vertex-cloth', 'vertex-cloth-gpu'].includes(physics.engine)"),
        addSolverAnimationHelper: text => `import { VertexClothPmxPhysics } from '${args[1]}';\n` +
            once(text, '\t_createMMDPhysics( mesh, params ) {', `\t_createMMDPhysics( mesh, params ) {
        if (['vertex-cloth', 'vertex-cloth-gpu'].includes(params.physicsSolver)) return new VertexClothPmxPhysics(mesh, params,
            (target, bodies, joints, options) => new MMDPhysics(target, bodies, joints, options));`),
        // 实例物理计时已由正式mmd-performance包装，独立后端不再重复包装。
        addSolverRuntime: text => once(text, '        setPhysicsSolver,', `        setVertexClothGroup: (id, enabled) => {
            const result = helper.current?.objects?.get(currentMesh)?.physics?.setGroupEnabled?.(id, enabled) === true;
            startRendering(); return result;
        },
        setVertexClothPreview: value => helper.current?.objects?.get(currentMesh)?.physics?.setPreview?.(value) || false,
        setPhysicsSolver,`),
        addSolverDisplay: text => once(text, '        setPhysicsSolver,', `        setVertexClothGroup: (id, enabled) => !physicsConfigurationBusy && (state.runtime?.setVertexClothGroup?.(id, enabled) || false),
        setVertexClothPreview: value => state.runtime?.setVertexClothPreview?.(value) || false,
        setPhysicsSolver,`)
    };
    let output = handlers[operation]?.(source) || source;
    if (operation === 'addSolverRuntime') output = once(output,
        '        const prepared = await createPmxMotionHelper({',
        '        mesh._aascVertexClothRenderer = renderer;\n        const prepared = await createPmxMotionHelper({');
    return output;
}

function addShadowDiagnostics(source, moduleUrl) {
    const diagnostic = `
    const shadowMapPreview = createShadowMapPreview({ THREE, renderer, lights: [keyLight, fillLight],
        getStatus: (index, enabled) => {
            if (!enabled) return '阴影已关闭';
            if (index === 0) return keyLight.castShadow ? '' : '主光阴影已关闭';
            if (!lightingState.fillEnabled) return '补光已关闭';
            if (shadowSource === 'key') return '沿用主光阴影（复用上图）';
            return fillLight.castShadow ? '' : '补光不生成阴影';
        } });
    const shadowMapDiagnostic = () => ({
        size: keyLight.shadow.mapSize.x, limit: shadowMapLimit,
        cameraScale: normalizeShadowCameraScale(window.MmdArTestShadowMapSettings?.cameraScale),
        jointFitEnabled: window.MmdArTestShadowMapSettings?.jointFit === true,
        jointFit: jointShadowCameraFitter.getState(),
        follow: { position: shadowFollowRoot ? shadowFollowPosition.toArray() : null,
            scale: shadowFollowRoot ? shadowFollowScale.toArray() : null,
            fitCount: shadowFitCount, translationCount: shadowTranslationCount, planePosition: shadowPlane.position.toArray() },
        maps: [keyLight, fillLight].map(light => ({ width: light.shadow.map?.width || 0,
            height: light.shadow.map?.height || 0, castShadow: light.castShadow,
            position: light.position.toArray(), target: light.target.position.toArray(),
            originPixel: (() => { const origin = new THREE.Vector3().project(light.shadow.camera);
                return [(origin.x * .5 + .5) * light.shadow.mapSize.x, (origin.y * .5 + .5) * light.shadow.mapSize.y]; })(),
            camera: { left: light.shadow.camera.left, right: light.shadow.camera.right,
                top: light.shadow.camera.top, bottom: light.shadow.camera.bottom,
                near: light.shadow.camera.near, far: light.shadow.camera.far } })),
        memory: { ...renderer.info.memory }, preview: shadowMapPreview.getState()
    });
    window.MmdArTestShadowMapDiagnostic = shadowMapDiagnostic;
`;
    let output = once(source, '    // 初次同步发生', diagnostic + '    // 初次同步发生');
    output = once(output, '    const applyShadowMode = () => {', `    const jointShadowCameraFitter = createJointShadowCameraFitter({
        THREE, camera, lights: [keyLight, fillLight],
        getRoot: () => currentRotationPivot || currentMesh,
        getModelBounds, receiver: shadowPlane,
        getCameraScale: () => normalizeShadowCameraScale(window.MmdArTestShadowMapSettings?.cameraScale),
        targetModelHeight: TARGET_MODEL_HEIGHT
    });
    const syncJointShadowFitMode = createJointShadowFitMode({
        getEnabled: () => window.MmdArTestShadowMapSettings?.jointFit === true,
        fitter: jointShadowCameraFitter,
        fitLegacy: () => fitShadowCamera(currentRotationPivot || currentMesh)
    });
    const applyShadowMode = () => {`);
    output = once(output, '            followTestShadowRoot();',
        '            followTestShadowRoot();\n            syncJointShadowFitMode();');
    output = once(output, '        syncTestShadowMapSize();',
        '        syncTestShadowMapSize();\n        shadowMapPreview.setEnabled(window.MmdArTestShadowMapSettings?.previewEnabled === true);');
    output = once(output, '        ambientOcclusion.dispose();', `        shadowMapPreview.dispose();
        if (window.MmdArTestShadowMapDiagnostic === shadowMapDiagnostic) delete window.MmdArTestShadowMapDiagnostic;
        ambientOcclusion.dispose();`);
    output = once(output, '            if (firstFramePivot) firstFramePivot.visible = firstFramePivotVisible;\n        }',
        '            if (firstFramePivot) firstFramePivot.visible = firstFramePivotVisible;\n        }\n        shadowMapPreview.update(now);');
    return `import { createShadowMapPreview, createJointShadowCameraFitter, createJointShadowFitMode } from '${moduleUrl}';\n${output}`;
}

module.exports = { addClothSupport, addShadowDiagnostics };
