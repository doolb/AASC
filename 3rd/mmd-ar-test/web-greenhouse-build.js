'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { hashFile } = require('./apk-artifact');

// 花房只在独立构建的副本内接入。先更新各个叶模块，再按实际入口文件内容生成指纹。
async function stageGreenhouse(directory) {
    const entry = 'web-rainy-greenhouse.mjs';
    let source = await fs.readFile(path.join(__dirname,entry),'utf8');
    const imports = [...source.matchAll(/from '(\.\/web-greenhouse-[a-z-]+\.mjs)'/gu)];
    if (!imports.length) throw new Error('独立花房缺少场景模块依赖');
    for (const [,file] of imports) {
        const output = path.join(directory,file);
        await fs.copyFile(path.join(__dirname,file),output);
        const version = (await hashFile(output)).sha256.slice(0,12);
        source = source.replaceAll(`'${file}'`,`'${file}?v=${version}'`);
    }
    const target = path.join(directory,entry);
    await fs.writeFile(target,source);
    return `./${entry}?v=${(await hashFile(target)).sha256.slice(0,12)}`;
}

function injectGreenhouse(runtime, url) {
    function replace(anchor, code) {
        if (runtime.split(anchor).length !== 2) throw new Error(`花房缺少唯一的 PMX 注入点：${anchor}`);
        runtime = runtime.replace(anchor,() => code);
    }
    const threeImport = "import * as THREE from 'three';";
    replace(threeImport, `${threeImport}
import { createRainyGreenhouse } from '${url}';`);
    const cameraAnchor = '    const camera = new THREE.PerspectiveCamera(28, 1, PMX_CAMERA_NEAR, 100);';
    replace(cameraAnchor, `${cameraAnchor}
    const rainyGreenhouse = createRainyGreenhouse({ THREE, scene, renderer, camera, waitForModel: true,
        startRendering: () => startRendering(), onToggle: enabled => toggleGreenhouseView(enabled) });
    let greenhouseView = null;
    // 所有接管状态在用户事件或渲染时读取，创建花房时不访问尚未初始化的相机控制器。
    const manualGreenhouseView = () => !!greenhouseView && !!currentRotationPivot
        && !arCameraState.active && !editorCameraControl.view && !cameraMotion.isImageCameraOwned()
        && cameraDistance === greenhouseView.distance;
    const isGreenhouseFollowing = () => rainyGreenhouse.enabled && manualGreenhouseView()
        && cameraTarget.equals(greenhouseView.center);
    const syncGreenhouseShadows = () => rainyGreenhouse.syncShadows({
        model: currentRotationPivot, keyLight, fillLight, plane: shadowPlane, enabled: shadowEnabled,
        share: webFillShadowMode && keyShadowEnabled && lightingState.fillEnabled && shadowSource === 'key',
        multiplier: normalizeShadowCameraScale(window.MmdArTestShadowMapSettings?.cameraScale),
        restore: fitShadowCamera
    });
    function toggleGreenhouseView(enabled) {
        ambientOcclusion.invalidateTemporal();
        syncGreenhouseShadows();
        if (!manualGreenhouseView()) return;
        if (enabled) {
            greenhouseView = rainyGreenhouse.getInteriorView();
            cameraTarget.copy(greenhouseView.center);
            cameraDistance = greenhouseView.distance;
            rainyGreenhouse.follow.advance(0);
        } else {
            currentRotationPivot.getWorldPosition(cameraTarget);
        }
        applyCameraView();
        rainyGreenhouse.follow.setCutaway(camera, isGreenhouseFollowing());
        rainyGreenhouse.syncFog();
    }
    function moveGreenhouseCharacter(dx,dy) {
        if (!isGreenhouseFollowing()) return false;
        const move = rainyGreenhouse.follow.groundDelta(dx,dy,camera,cameraDistance/cameraZoomFactor,
            canvas.clientHeight,cameraViewState.currentYaw);
        return arFootAnchor.translateBy(move);
    }`);
    const viewAnchor = `        const cosPitch = Math.cos(cameraViewState.currentPitch);
        const distance = cameraDistance / cameraZoomFactor;
        const target = cameraTarget;`;
    replace(viewAnchor, `        const pose = isGreenhouseFollowing() ? rainyGreenhouse.follow.resolve(
            greenhouseView, cameraViewState.currentYaw, cameraViewState.currentPitch, cameraZoomFactor) : null;
        const pitch = pose?.pitch ?? cameraViewState.currentPitch;
        const cosPitch = Math.cos(pitch);
        const distance = cameraDistance / cameraZoomFactor;
        const target = pose?.target ?? cameraTarget;`);
    replace('target.y + Math.sin(cameraViewState.currentPitch) * distance', 'target.y + Math.sin(pitch) * distance');
    replace('        const yawDistance = cameraViewState.targetYaw - cameraViewState.currentYaw;',
        `        const following = isGreenhouseFollowing();
        const turn = cameraViewState.targetYaw - cameraViewState.currentYaw;
        const yawDistance = following ? Math.atan2(Math.sin(turn),Math.cos(turn)) : turn;
        // 切到目标角所在的同一周，即便环绕过界后立即关掉花房，也不会回转一整圈。
        if (following) cameraViewState.currentYaw = cameraViewState.targetYaw-yawDistance;`);
    replace('        applyCameraView();\n        return !settled;', `        // 跟随机位在本帧人物运动结束后统一应用，避免看到上一帧的人物坐标。
        if (!following) applyCameraView();
        return !settled;`);
    replace('        const frame = calculatePmxCameraFrame(bounds, {', `        // 裁剪保留花房全景深度。角色自身的包围盒继续用于 AO 半径和阴影。
        const viewBounds = bounds.clone();
        const includeRoom = root && root === currentRotationPivot;
        if (includeRoom) {
            rainyGreenhouse.fitToModelHeight(bounds.max.y - bounds.min.y);
            rainyGreenhouse.follow.bind(root, currentMesh);
            viewBounds.union(rainyGreenhouse.getBounds());
        }
        const frame = calculatePmxCameraFrame(viewBounds, {`);
    replace('        cameraClip.fit(root, bounds, frame.far);', `        cameraClip.fit(root, viewBounds, frame.far);
        if (includeRoom && !arCameraState.active) {
            const view = rainyGreenhouse.getInteriorView();
            if (!greenhouseView && !cameraViewState.targetPitch && !cameraViewState.currentPitch) {
                cameraViewState.targetPitch = cameraViewState.currentPitch = view.pitch;
            }
            greenhouseView = view;
            frame.center.copy(view.center);
            if (!rainyGreenhouse.enabled) root.getWorldPosition(frame.center);
            frame.distance = view.distance;
        }`);
    // 编辑器可能在模型就绪回调里直接绘制，不能等下一次 requestAnimationFrame 才按新相机同步雾距。
    replace('        applyAoRadius(bounds);', `        if (includeRoom) rainyGreenhouse.syncFog();
        applyAoRadius(bounds);`);
    const aspect = '        camera.aspect = safeWidth / safeHeight;';
    replace(aspect, `${aspect}
        // 仅在初始室内取景仍然有效时适配宽高比，不复位缩放量、用户环绕或接管视图。
        if (greenhouseView && currentRotationPivot && !arCameraState.active &&
            !cameraMotion.isImageCameraOwned() && !editorCameraControl.view &&
            cameraTarget.equals(greenhouseView.center) && cameraDistance === greenhouseView.distance) {
            greenhouseView = rainyGreenhouse.getInteriorView();
            cameraTarget.copy(greenhouseView.center);
            cameraDistance = greenhouseView.distance;
        }`);
    replace('            followTestShadowRoot();', `            const followsActor = isGreenhouseFollowing();
            if (followsActor) {
                rainyGreenhouse.follow.advance(delta);
                applyCameraView();
            }
            rainyGreenhouse.follow.setCutaway(camera, followsActor);
            rainyGreenhouse.update(now, delta);
            followTestShadowRoot();`);
    replace('            if (renderer.shadowMap.enabled) {', `            syncGreenhouseShadows();
            if (renderer.shadowMap.enabled) {`);
    const mode = `        shadowPlane.visible = shadowEnabled;
        applyShadowFlags(currentMesh);
        fitShadowCamera(currentRotationPivot || currentMesh);`;
    replace(mode, `        shadowPlane.visible = shadowEnabled && !rainyGreenhouse.enabled;
        applyShadowFlags(currentMesh);
        fitShadowCamera(currentRotationPivot || currentMesh);
        // 面板改光后编辑器可在同一事件内立即渲染。不要短暂回到原先仅覆盖角色的范围。
        if (currentRotationPivot && rainyGreenhouse.enabled && shadowEnabled) syncGreenhouseShadows();`);
    replace('        currentRotationPivot = null;\n        resetModelRotation();', `        currentRotationPivot = null;
        rainyGreenhouse.follow.bind(null,null);
        greenhouseView = null;
        resetModelRotation();`);
    replace('        translateModelByPixels: arFootAnchor.translateByPixels,', `        isGreenhouseFollowing, moveGreenhouseCharacter,
        translateModelByPixels: arFootAnchor.translateByPixels,`);
    replace('        ambientOcclusion.dispose();', `        rainyGreenhouse.dispose();
        ambientOcclusion.dispose();`);
    return runtime;
}

// 手势仍交给显示端做捕获、阈值与点击判定。这里只切换拖动分支，防止重复注册事件。
function injectGreenhouseControls(source) {
    function replace(anchor, replacement) {
        if (source.split(anchor).length !== 2) throw new Error(`花房缺少唯一的手势注入点：${anchor}`);
        source = source.replace(anchor, () => replacement);
    }
    replace('            didRotate: false,\n            cameraControl: isInteractiveIKEnabled()',
        `            didRotate: false,
            cameraControl: state.runtime?.isGreenhouseFollowing?.() || isInteractiveIKEnabled()`);
    const center = '        const deltaY = center.y - gesture.lastCenter.y;\n        if (Math.abs(deltaX) >= Number.EPSILON || Math.abs(deltaY) >= Number.EPSILON) {';
    replace(center, `        const deltaY = center.y - gesture.lastCenter.y;
        if (!state.runtime?.isGreenhouseFollowing?.() &&
            (Math.abs(deltaX) >= Number.EPSILON || Math.abs(deltaY) >= Number.EPSILON)) {`);
    replace('                if (translation.cameraControl) state.runtime?.panCameraByPixels?.(deltaX, deltaY);',
        `                if (state.runtime?.isGreenhouseFollowing?.()) state.runtime.moveGreenhouseCharacter(deltaX, deltaY);
                else if (translation.cameraControl) state.runtime?.panCameraByPixels?.(deltaX, deltaY);`);
    return source;
}

module.exports = { stageGreenhouse, injectGreenhouse, injectGreenhouseControls };
