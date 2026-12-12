/*
 * 显示端 VRM/PMX 舞台模块。
 *
 * VRM 和 PMX 运行时通过动态 import 按需加载，模型与动作由同源服务端白名单清单
 * 提供；网络、WebGL 或模型解析失败时回退到轻量 Canvas 占位，确保聊天和媒体仍然可用。
 * 任何动作计划都必须经过 display-mmd-command-adapter.js。
 */
(function exposeDisplayMmd(root) {
    // 首次加载前解析，覆盖仅在本页有效，避免恢复顶点偏好后才有机会关物理。
    const query = typeof URLSearchParams === 'function' ? new URLSearchParams(root.location?.search || '') : null;
    const safe = query?.get('safe') === '1';
    const physics = query?.get('physics');
    const startup = Object.freeze({
        safe,
        ikDisabled: safe || query?.get('ik') === '0',
        physicsEnabled: safe || physics === '0' ? false : physics === 'wasm' ? true : null,
        solver: safe || physics === '0' || physics === 'wasm' ? 'wasm-pgs'
            : query?.get('safePhysics') === '1' ? 'ammo' : null
    });
    const DEFAULT_STATIC_MODEL_FILE = 'default-vroid.vrm.zst';
    const STATIC_MODEL_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:vrm|glb)(?:\.zst)?$/u;
    const DEFAULT_MMD_RESOURCE_ID = 'miya-default';
    const MMD_MODEL_PREFIXES = Object.freeze([
        '/models/mmd/', '/mmd/',
        '/api/mmd/static/mmd/'
    ]);
    const DEFAULT_MODEL_PROFILE = Object.freeze({
        roleId: 'default-miya',
        name: '米娅',
        resourceId: DEFAULT_MMD_RESOURCE_ID,
        modelType: 'pmx'
    });
    const DEFAULT_MMD_LIGHTING = Object.freeze({
        ambientColor: '#ffffff',
        ambientIntensity: 1.8,
        keyColor: '#ffffff',
        keyIntensity: 2.3,
        keyDirection: Object.freeze({ longitude: 31, latitude: 46 }),
        keyShadowEnabled: true,
        fillEnabled: false,
        fillColor: '#ffffff',
        fillIntensity: 1,
        fillDirection: Object.freeze({ longitude: -45, latitude: 25 }),
        shadowSource: 'key',
        shadowEnabled: true,
        rimLights: Object.freeze([
            Object.freeze({ enabled: false, color: '#8acbff', intensity: 1, direction: Object.freeze({ longitude: -130, latitude: 25 }) }),
            Object.freeze({ enabled: false, color: '#ffb6d9', intensity: 1, direction: Object.freeze({ longitude: 130, latitude: 25 }) })
        ]),
        pmxToonEnabled: false,
        physicsFps: 90,
        rotationPhysicsLimit: 720,
        pmxAoEnabled: true,
        pmxAoColor: '#931231',
        pmxAoIntensity: 0.6,
        pmxAoRadiusPercent: 6,
        pmxAoResolution: 'half',
        pmxAoSampleCount: 24,
        pmxAoBlurPassCount: 1,
        pmxAoBlurRadii: [3, 3, 3]
    });
    const POINTER_DRAG_THRESHOLD = 8;
    const ROTATION_RADIANS_PER_PIXEL = Math.PI / 360;
    function clamp(value, minimum, maximum, fallback) {
        const number = Number(value);
        if (!Number.isFinite(number)) return fallback;
        return Math.min(maximum, Math.max(minimum, number));
    }
    function normalizeColor(value, fallback = '#ffffff') {
        const color = String(value || '').trim().toLowerCase();
        return /^#[0-9a-f]{6}$/u.test(color) ? color : fallback;
    }
    function directionFromLegacyPosition(position) {
        const x = Number(position?.x);
        const y = Number(position?.y);
        const z = Number(position?.z);
        const distance = Math.hypot(x, y, z);
        if (!Number.isFinite(distance) || distance <= 0) return DEFAULT_MMD_LIGHTING.keyDirection;
        return {
            longitude: Math.atan2(x, z) * 180 / Math.PI,
            latitude: Math.asin(y / distance) * 180 / Math.PI
        };
    }
    function normalizePhysicsFps(value) {
        // 缺失或空白频率恢复测试默认，避免Number(null/空串)被当作0后落到30Hz。
        if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
            return DEFAULT_MMD_LIGHTING.physicsFps;
        }
        const clamped = clamp(value, 30, 180, DEFAULT_MMD_LIGHTING.physicsFps);
        return Math.round(clamped / 5) * 5;
    }
    function normalizeRotationPhysicsLimit(value) {
        const clamped = clamp(value, 30, 1440, DEFAULT_MMD_LIGHTING.rotationPhysicsLimit);
        return Math.round(clamped / 10) * 10;
    }
    function normalizeMmdLighting(input = {}) {
        const source = input && typeof input === 'object' ? input : {};
        const shadowSource = ['none', 'key', 'fill'].includes(source.shadowSource)
            ? source.shadowSource : source.shadowEnabled === false ? 'none' : 'key';
        const direction = source.keyDirection && typeof source.keyDirection === 'object'
            ? source.keyDirection
            : directionFromLegacyPosition(source.keyPosition);
        return {
            ambientColor: normalizeColor(source.ambientColor, DEFAULT_MMD_LIGHTING.ambientColor),
            ambientIntensity: clamp(source.ambientIntensity, 0, 4, DEFAULT_MMD_LIGHTING.ambientIntensity),
            keyColor: normalizeColor(source.keyColor, DEFAULT_MMD_LIGHTING.keyColor),
            keyIntensity: clamp(source.keyIntensity, 0, 5, DEFAULT_MMD_LIGHTING.keyIntensity),
            keyDirection: {
                longitude: clamp(direction.longitude, -180, 180, DEFAULT_MMD_LIGHTING.keyDirection.longitude),
                latitude: clamp(direction.latitude, -90, 90, DEFAULT_MMD_LIGHTING.keyDirection.latitude)
            },
            fillEnabled: typeof source.fillEnabled === 'boolean' ? source.fillEnabled : DEFAULT_MMD_LIGHTING.fillEnabled,
            fillColor: normalizeColor(source.fillColor, DEFAULT_MMD_LIGHTING.fillColor),
            fillIntensity: clamp(source.fillIntensity, 0, 5, DEFAULT_MMD_LIGHTING.fillIntensity),
            fillDirection: {
                longitude: clamp(source.fillDirection?.longitude, -180, 180, DEFAULT_MMD_LIGHTING.fillDirection.longitude),
                latitude: clamp(source.fillDirection?.latitude, -90, 90, DEFAULT_MMD_LIGHTING.fillDirection.latitude)
            },
            rimLights: DEFAULT_MMD_LIGHTING.rimLights.map((defaults, index) => {
                const value = Array.isArray(source.rimLights) ? source.rimLights[index] : null;
                return {
                    enabled: typeof value?.enabled === 'boolean' ? value.enabled : defaults.enabled,
                    color: normalizeColor(value?.color, defaults.color),
                    intensity: clamp(value?.intensity, 0, 5, defaults.intensity),
                    direction: {
                        longitude: clamp(value?.direction?.longitude, -180, 180, defaults.direction.longitude),
                        latitude: clamp(value?.direction?.latitude, -90, 90, defaults.direction.latitude)
                    }
                };
            }),
            shadowSource,
            keyShadowEnabled: source.keyShadowEnabled !== false,
            shadowEnabled: source.keyShadowEnabled !== false || (source.fillEnabled === true && shadowSource === 'fill'),
            webFillShadowMode: true,
            pmxToonEnabled: typeof source.pmxToonEnabled === 'boolean'
                ? source.pmxToonEnabled
                : DEFAULT_MMD_LIGHTING.pmxToonEnabled,
            physicsFps: normalizePhysicsFps(source.physicsFps),
            rotationPhysicsLimit: normalizeRotationPhysicsLimit(source.rotationPhysicsLimit),
            pmxAoEnabled: typeof source.pmxAoEnabled === 'boolean'
                ? source.pmxAoEnabled
                : DEFAULT_MMD_LIGHTING.pmxAoEnabled,
            pmxAoColor: normalizeColor(source.pmxAoColor, DEFAULT_MMD_LIGHTING.pmxAoColor),
            pmxAoIntensity: clamp(source.pmxAoIntensity, 0, 2, DEFAULT_MMD_LIGHTING.pmxAoIntensity),
            pmxAoRadiusPercent: Math.round(clamp(
                source.pmxAoRadiusPercent, 1, 20, DEFAULT_MMD_LIGHTING.pmxAoRadiusPercent
            )),
            pmxAoResolution: source.pmxAoResolution === 'full' ? 'full' : 'half',
            pmxAoSampleCount: [12, 24, 32].includes(Number(source.pmxAoSampleCount))
                ? Number(source.pmxAoSampleCount)
                : DEFAULT_MMD_LIGHTING.pmxAoSampleCount,
            pmxAoBlurPassCount: Math.round(clamp(source.pmxAoBlurPassCount, 0, 3,
                DEFAULT_MMD_LIGHTING.pmxAoBlurPassCount)),
            pmxAoBlurRadii: DEFAULT_MMD_LIGHTING.pmxAoBlurRadii.map((defaultRadius, index) => (
                Math.round(clamp(source.pmxAoBlurRadii?.[index], 1, 5, defaultRadius))
            ))
        };
    }
    const state = {
        initialized: false,
        visible: false,
        pointerEnabled: false,
        canvas: null,
        context: null,
        status: null,
        onLoadProgress: null,
        bus: null,
        send: null,
        getState: null,
        width: 0,
        height: 0,
        devicePixelRatio: 1,
        modelReady: false,
        motionPlaybackEnabled: true,
        physicsEnabled: startup.physicsEnabled ?? true,
        modelProfile: null,
        pressedPoint: null,
        pointerRect: null,
        rotationDrag: null,
        translationDrag: null,
        activeTouchPointers: new Map(),
        suppressedTouchPointers: new Set(),
        touchGesture: null,
        pulseUntil: 0,
        lastInteractionAt: 0,
        animationFrame: null,
        runtime: null,
        runtimeType: null,
        runtimePromise: null,
        runtimeUnavailable: false,
        loadSequence: 0,
        lighting: normalizeMmdLighting(DEFAULT_MMD_LIGHTING),
        cameraViewRotation: { yaw: 0, pitch: 0 },
        holographicTilt: { modelYaw: 0, modelPitch: 0, modelX: 0, modelY: 0, cameraX: 0, cameraY: 0 },
        arCameraSettings: null
    };
    function setStatus(message, isError = false) {
        if (!state.status) return;
        state.status.textContent = message || '';
        state.status.classList.toggle('is-error', isError);
    }
    function ensureFallbackContext() {
        if (state.context || !state.canvas) return state.context;
        try {
            state.context = state.canvas.getContext('2d', { alpha: true });
        } catch (error) {
            console.warn('[显示端 MMD] Canvas 降级上下文不可用:', error);
        }
        return state.context;
    }
    function resizeCanvas(width = window.innerWidth, height = window.innerHeight) {
        if (!state.canvas) return;
        state.pointerRect = null;
        state.width = Math.max(1, Math.round(width));
        state.height = Math.max(1, Math.round(height));
        state.devicePixelRatio = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));
        state.canvas.style.width = `${state.width}px`;
        state.canvas.style.height = `${state.height}px`;
        if (state.runtime) {
            state.runtime.resize(state.width, state.height, state.devicePixelRatio);
            return;
        }
        state.canvas.width = Math.round(state.width * state.devicePixelRatio);
        state.canvas.height = Math.round(state.height * state.devicePixelRatio);
        if (state.runtimeUnavailable) drawFallback();
    }
    function drawFallback() {
        const context = ensureFallbackContext();
        if (!context) return;
        context.setTransform(state.devicePixelRatio, 0, 0, state.devicePixelRatio, 0, 0);
        context.clearRect(0, 0, state.width, state.height);
        if (!state.visible || state.runtime) return;
        // three-vrm 不可用时保留轻量可点击占位区，避免模型失败导致舞台空白。
        const centerX = state.width / 2;
        const centerY = state.height * 0.48;
        const scale = Math.min(state.width, state.height) * 0.2;
        const pulsing = state.pulseUntil > Date.now();
        context.save();
        context.globalAlpha = 0.88;
        context.strokeStyle = pulsing ? '#ffe082' : 'rgba(135, 206, 250, 0.86)';
        context.fillStyle = 'rgba(27, 39, 68, 0.38)';
        context.lineWidth = Math.max(2, scale * 0.025);
        context.beginPath();
        context.ellipse(centerX, centerY - scale * 0.48, scale * 0.46, scale * 0.55, 0, 0, Math.PI * 2);
        context.fill();
        context.stroke();
        context.beginPath();
        context.moveTo(centerX - scale * 0.3, centerY + scale * 0.05);
        context.quadraticCurveTo(centerX, centerY + scale * 0.62, centerX + scale * 0.3, centerY + scale * 0.05);
        context.stroke();
        context.restore();
        if (pulsing) state.animationFrame = requestAnimationFrame(drawFallback);
    }
    function getCanvasPoint(event, rect = state.canvas.getBoundingClientRect()) {
        const geometry = root.DisplayStage?.getRotationGeometry?.();
        if (geometry && typeof root.DisplayStage?.mapViewportPointToStage === 'function') {
            return root.DisplayStage.mapViewportPointToStage(event.clientX, event.clientY, rect, geometry);
        }
        return {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
            normalizedX: ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
            normalizedY: -(((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1)
        };
    }
    function fallbackHitTest(point) {
        const centerX = state.width / 2;
        const centerY = state.height * 0.48;
        const scale = Math.min(state.width, state.height) * 0.2;
        const dx = (point.x - centerX) / Math.max(1, scale * 0.54);
        const dy = (point.y - (centerY - scale * 0.48)) / Math.max(1, scale * 0.62);
        if ((dx * dx) + (dy * dy) <= 1) return 'head';
        const bodyTop = centerY - scale * 0.02;
        const bodyBottom = centerY + scale * 0.72;
        if (point.x >= centerX - scale * 0.5 && point.x <= centerX + scale * 0.5
            && point.y >= bodyTop && point.y <= bodyBottom) return 'body';
        return null;
    }
    function raycast(point) {
        if (state.runtime && typeof state.runtime.raycast === 'function') {
            return state.runtime.raycast(point);
        }
        return fallbackHitTest(point);
    }
    function triggerInteraction(hitPart, point) {
        const now = Date.now();
        if (now - state.lastInteractionAt < 250) return;
        state.lastInteractionAt = now;
        state.pulseUntil = now + 700;
        const stageState = typeof state.getState === 'function' ? state.getState() : {};
        const event = {
            type: 'mmd.interaction',
            roleId: state.modelProfile?.roleId || null,
            hitPart,
            gesture: 'tap',
            timestamp: now,
            localOnly: true,
            displayId: stageState.displayId || null,
            normalizedX: point.normalizedX,
            normalizedY: point.normalizedY
        };
        setStatus(`已触摸${hitPart === 'head' ? '头部' : '角色'} · 本地动作`);
        if (!state.runtime && state.runtimeUnavailable) drawFallback();
        if (state.bus) state.bus.publish('mmd.interaction', event);
    }
    function releasePointerCapture(pointerId) {
        if (state.canvas?.hasPointerCapture?.(pointerId)) {
            state.canvas.releasePointerCapture(pointerId);
        }
    }
    function finishRotationDrag(pointerId) {
        const drag = state.rotationDrag;
        if (!drag || drag.pointerId !== pointerId) return false;
        releasePointerCapture(pointerId);
        state.rotationDrag = null;
        state.canvas?.classList.remove('is-dragging');
        if (drag.didRotate && !drag.cameraControl && typeof state.runtime?.finishModelRotation === 'function') {
            state.runtime.finishModelRotation();
        }
        return drag.didRotate;
    }
    function finishTranslationDrag(pointerId) {
        const drag = state.translationDrag;
        if (!drag || drag.pointerId !== pointerId) return false;
        releasePointerCapture(pointerId);
        state.translationDrag = null;
        state.canvas?.classList.remove('is-translating');
        return drag.didTranslate;
    }
    function cancelPointerInteraction() {
        const rotationPointerId = state.rotationDrag?.pointerId;
        if (typeof rotationPointerId === 'number') finishRotationDrag(rotationPointerId);
        const translationPointerId = state.translationDrag?.pointerId;
        if (typeof translationPointerId === 'number') finishTranslationDrag(translationPointerId);
        for (const pointerId of state.activeTouchPointers.keys()) releasePointerCapture(pointerId);
        state.activeTouchPointers.clear();
        state.suppressedTouchPointers.clear();
        state.touchGesture = null;
        state.pressedPoint = null;
    }
    function beginRotationDrag(event, point) {
        // 蒙皮网格的射线检测开销很高，等抬手确认是轻点后再检测。
        state.pressedPoint = { point, pointerId: event.pointerId };
        state.rotationDrag = {
            pointerId: event.pointerId,
            startPoint: point,
            lastPoint: point,
            didRotate: false,
            cameraControl: isInteractiveIKEnabled()
        };
        state.canvas.setPointerCapture?.(event.pointerId);
    }
    function beginTouchGesture() {
        const activePointers = [...state.activeTouchPointers.entries()];
        const cameraControl = state.rotationDrag?.cameraControl ?? isInteractiveIKEnabled();
        state.pressedPoint = null;
        if (state.rotationDrag) finishRotationDrag(state.rotationDrag.pointerId);
        state.touchGesture = null;
        for (const [pointerId] of activePointers) {
            state.suppressedTouchPointers.add(pointerId);
            state.canvas.setPointerCapture?.(pointerId);
        }
        if (activePointers.length !== 2) return;
        const [first, second] = activePointers.map(([, point]) => point);
        const center = {
            x: (first.x + second.x) / 2,
            y: (first.y + second.y) / 2
        };
        state.touchGesture = {
            pointerIds: activePointers.map(([pointerId]) => pointerId),
            lastCenter: center,
            lastDistance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
            cameraControl
        };
    }
    function handlePointerDown(event) {
        if (!state.pointerEnabled || !state.visible) return;
        state.pointerRect = state.canvas.getBoundingClientRect();
        const point = getCanvasPoint(event, state.pointerRect);
        if (event.pointerType === 'touch') {
            state.activeTouchPointers.set(event.pointerId, point);
            state.canvas.setPointerCapture?.(event.pointerId);
            if (state.activeTouchPointers.size > 1) {
                beginTouchGesture();
                return;
            }
        }
        if (event.pointerType !== 'touch' && event.button === 2) {
            state.pressedPoint = null;
            if (state.rotationDrag) finishRotationDrag(state.rotationDrag.pointerId);
            state.translationDrag = {
                pointerId: event.pointerId,
                startPoint: point,
                lastPoint: point,
                didTranslate: false,
                cameraControl: isInteractiveIKEnabled()
            };
            state.canvas.setPointerCapture?.(event.pointerId);
            return;
        }
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        beginRotationDrag(event, point);
    }
    function updateTouchGesture() {
        const gesture = state.touchGesture;
        if (!gesture) return;
        const first = state.activeTouchPointers.get(gesture.pointerIds[0]);
        const second = state.activeTouchPointers.get(gesture.pointerIds[1]);
        if (!first || !second) return;
        const center = {
            x: (first.x + second.x) / 2,
            y: (first.y + second.y) / 2
        };
        const distance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
        const deltaX = center.x - gesture.lastCenter.x;
        const deltaY = center.y - gesture.lastCenter.y;
        if (Math.abs(deltaX) >= Number.EPSILON || Math.abs(deltaY) >= Number.EPSILON) {
            if (gesture.cameraControl) state.runtime?.panCameraByPixels?.(deltaX, deltaY);
            else state.runtime?.translateModelByPixels?.(deltaX, deltaY);
        }
        const scaleFactor = distance / gesture.lastDistance;
        if (Number.isFinite(scaleFactor) && Math.abs(scaleFactor - 1) >= Number.EPSILON) {
            state.runtime?.zoomCameraBy?.(scaleFactor);
        }
        gesture.lastCenter = center;
        gesture.lastDistance = distance;
    }
    function handlePointerMove(event) {
        if (!state.pointerEnabled || !state.visible) return;
        const trackedTouch = event.pointerType === 'touch' && state.activeTouchPointers.has(event.pointerId);
        const translation = state.translationDrag;
        const drag = state.rotationDrag;
        // 先过滤悬停和无关指针，手势期间仅在画布尺寸改变后重新读取布局。
        if (!trackedTouch && translation?.pointerId !== event.pointerId && drag?.pointerId !== event.pointerId) return;
        state.pointerRect ??= state.canvas.getBoundingClientRect();
        const point = getCanvasPoint(event, state.pointerRect);
        if (trackedTouch) {
            state.activeTouchPointers.set(event.pointerId, point);
            if (state.touchGesture?.pointerIds.includes(event.pointerId)) {
                updateTouchGesture();
                return;
            }
            if (state.suppressedTouchPointers.has(event.pointerId)) return;
        }
        if (translation && translation.pointerId === event.pointerId) {
            const travelled = Math.hypot(point.x - translation.startPoint.x, point.y - translation.startPoint.y);
            if (!translation.didTranslate && travelled < POINTER_DRAG_THRESHOLD) return;
            const deltaX = point.x - translation.lastPoint.x;
            const deltaY = point.y - translation.lastPoint.y;
            translation.lastPoint = point;
            state.pressedPoint = null;
            if (!translation.didTranslate) {
                translation.didTranslate = true;
                state.canvas.classList.add('is-translating');
            }
            if (Math.abs(deltaX) >= Number.EPSILON || Math.abs(deltaY) >= Number.EPSILON) {
                if (translation.cameraControl) state.runtime?.panCameraByPixels?.(deltaX, deltaY);
                else state.runtime?.translateModelByPixels?.(deltaX, deltaY);
            }
            return;
        }
        if (!drag || drag.pointerId !== event.pointerId) return;
        const travelled = Math.hypot(point.x - drag.startPoint.x, point.y - drag.startPoint.y);
        if (!drag.didRotate && travelled < POINTER_DRAG_THRESHOLD) return;
        const deltaX = point.x - drag.lastPoint.x;
        const deltaY = point.y - drag.lastPoint.y;
        drag.lastPoint = point;
        // 一旦确认为拖动，松手也不能再触发角色触摸。
        state.pressedPoint = null;
        if (!drag.didRotate) {
            drag.didRotate = true;
            state.canvas.classList.add('is-dragging');
        }
        if (Math.abs(deltaX) < Number.EPSILON && Math.abs(deltaY) < Number.EPSILON) return;
        if (drag.cameraControl) {
            rotateCameraViewByPixels(deltaX, deltaY);
        } else {
            state.runtime?.rotateModelBy?.(deltaX * ROTATION_RADIANS_PER_PIXEL, deltaY * ROTATION_RADIANS_PER_PIXEL);
        }
    }

    function handlePointerUp(event) {
        if (!state.pointerEnabled || !state.visible) return;
        if (event.pointerType === 'touch' && state.activeTouchPointers.has(event.pointerId)) {
            const wasGesturePointer = state.touchGesture?.pointerIds.includes(event.pointerId) === true;
            state.activeTouchPointers.delete(event.pointerId);
            releasePointerCapture(event.pointerId);
            if (wasGesturePointer) {
                state.touchGesture = null;
                state.pressedPoint = null;
                for (const pointerId of state.activeTouchPointers.keys()) {
                    state.suppressedTouchPointers.add(pointerId);
                }
                if (state.rotationDrag) finishRotationDrag(state.rotationDrag.pointerId);
                return;
            }
            if (state.suppressedTouchPointers.delete(event.pointerId)) return;
        }
        if (finishTranslationDrag(event.pointerId)) {
            state.pressedPoint = null;
            return;
        }
        if (finishRotationDrag(event.pointerId)) {
            state.pressedPoint = null;
            return;
        }
        const pressedPoint = state.pressedPoint;
        if (!pressedPoint || pressedPoint.pointerId !== event.pointerId) return;
        const point = getCanvasPoint(event);
        const distance = Math.hypot(point.x - pressedPoint.point.x, point.y - pressedPoint.point.y);
        state.pressedPoint = null;
        if (distance >= POINTER_DRAG_THRESHOLD) return;
        releasePointerCapture(event.pointerId);
        const hitPart = raycast(point);
        if (hitPart) triggerInteraction(hitPart, point);
    }

    function handlePointerCancel(event) {
        if (event.pointerType === 'touch' && state.activeTouchPointers.has(event.pointerId)) {
            state.activeTouchPointers.delete(event.pointerId);
            state.suppressedTouchPointers.delete(event.pointerId);
            releasePointerCapture(event.pointerId);
            if (state.touchGesture?.pointerIds.includes(event.pointerId)) {
                state.touchGesture = null;
                for (const pointerId of state.activeTouchPointers.keys()) {
                    state.suppressedTouchPointers.add(pointerId);
                }
            }
        }
        finishTranslationDrag(event.pointerId);
        finishRotationDrag(event.pointerId);
        state.pressedPoint = null;
    }

    function handleWheel(event) {
        if (!state.pointerEnabled || !state.visible || typeof state.runtime?.zoomCameraBy !== 'function') return false;
        const deltaY = Number(event.deltaY);
        if (!Number.isFinite(deltaY) || deltaY === 0) return false;
        event.preventDefault?.();
        state.runtime.zoomCameraBy(Math.exp(-deltaY * 0.001));
        return true;
    }

    function handleContextMenu(event) {
        if (!state.pointerEnabled || !state.visible) return false;
        event.preventDefault?.();
        return true;
    }

    function setPointerEnabled(enabled) {
        state.pointerEnabled = enabled === true;
        if (!state.pointerEnabled) cancelPointerInteraction();
        if (state.canvas) state.canvas.classList.toggle('is-interactive', state.pointerEnabled);
    }

    function setVisible(visible) {
        state.visible = visible === true;
        root.dispatchEvent(new CustomEvent('display-mmd-visibility', { detail: { visible: state.visible } }));
        if (!state.visible) cancelPointerInteraction();
        if (state.runtime) state.runtime.setVisible(state.visible);
        if (state.visible && !state.modelReady && !state.runtime) {
            setStatus('正在准备角色模型…');
        }
        if (!state.runtime && state.runtimeUnavailable) drawFallback();
    }

    function setLighting(lighting) {
        const current = state.lighting || DEFAULT_MMD_LIGHTING;
        // 旧配置只有 shadowEnabled 时先转成来源，避免展开当前设置后被默认来源覆盖。
        const shadowSource = ['none', 'key', 'fill'].includes(lighting?.shadowSource)
            ? lighting.shadowSource
            : typeof lighting?.shadowEnabled === 'boolean'
                ? lighting.shadowEnabled ? 'key' : 'none'
                : current.shadowSource;
        state.lighting = normalizeMmdLighting({
            ...current,
            ...(lighting && typeof lighting === 'object' ? lighting : {}),
            shadowSource,
            keyDirection: lighting?.keyDirection && typeof lighting.keyDirection === 'object'
                ? lighting.keyDirection
                : lighting?.keyPosition && typeof lighting.keyPosition === 'object'
                    ? directionFromLegacyPosition(lighting.keyPosition)
                    : current.keyDirection
        });
        if (state.runtime && typeof state.runtime.setLighting === 'function') {
            state.runtime.setLighting(effectiveLighting());
        }
        return getLighting();
    }

    function effectiveLighting() {
        return startup.safe ? { ...state.lighting, shadowSource: 'none', shadowEnabled: false,
            keyShadowEnabled: false, pmxAoEnabled: false } : state.lighting;
    }

    function getLighting() {
        return {
            ...effectiveLighting(),
            keyDirection: { ...state.lighting.keyDirection },
            fillDirection: { ...state.lighting.fillDirection },
            rimLights: state.lighting.rimLights.map((rim) => ({ ...rim, direction: { ...rim.direction } })),
            pmxAoBlurRadii: [...state.lighting.pmxAoBlurRadii]
        };
    }

    function normalizeCameraViewRotation(yaw, pitch) {
        const safeYaw = Number(yaw);
        const safePitch = Number(pitch);
        return {
            yaw: Number.isFinite(safeYaw) ? Math.max(-Math.PI, Math.min(Math.PI, safeYaw)) : 0,
            pitch: Number.isFinite(safePitch)
                ? Math.max(-Math.PI / 4, Math.min(Math.PI / 4, safePitch))
                : 0
        };
    }

    const mmdSettings = root.createDisplayMmdSettings({ state });
    const { setModelGravityRotation, setModelGravitySettings, setPhysicsStabilityReference, setWindSettings } = mmdSettings;

    function setHolographicTilt(value = {}) {
        for (const key of Object.keys(state.holographicTilt)) {
            const amount = Number(value[key]);
            // 角色与相机的量纲和限幅不同；入口必须与两个渲染运行时保持一致。
            const limit = (key === 'modelYaw' || key === 'modelPitch') ? 0.28 : 0.14;
            state.holographicTilt[key] = Number.isFinite(amount) ? Math.max(-limit, Math.min(limit, amount)) : 0;
        }
        state.runtime?.setHolographicTilt?.(state.holographicTilt);
    }

    function setCameraViewRotation(yaw, pitch) {
        state.cameraViewRotation = normalizeCameraViewRotation(yaw, pitch);
        state.runtime?.setCameraViewRotation?.(
            state.cameraViewRotation.yaw,
            state.cameraViewRotation.pitch
        );
        return { ...state.cameraViewRotation };
    }

    function rotateCameraViewByPixels(deltaX, deltaY) {
        const nextRotation = state.runtime?.rotateCameraViewBy?.(
            -deltaX * ROTATION_RADIANS_PER_PIXEL,
            deltaY * ROTATION_RADIANS_PER_PIXEL
        );
        if (!nextRotation || typeof nextRotation !== 'object') return false;
        state.cameraViewRotation = normalizeCameraViewRotation(nextRotation.yaw, nextRotation.pitch);
        return true;
    }

    function isInteractiveIKEnabled() {
        return state.runtime?.getHumanInterface?.()?.getInteractiveIKState?.().enabled === true;
    }

    function resetCameraViewRotation() {
        return setCameraViewRotation(0, 0);
    }

    function setArPose(pose, calibration) {
        if (!state.visible || !state.modelReady) return false;
        return state.runtime?.setArPose?.(pose, calibration) === true;
    }

    function translateModelByPixels(deltaX, deltaY) {
        return state.runtime?.translateModelByPixels?.(deltaX, deltaY) === true;
    }

    function zoomCameraBy(factor) {
        return state.runtime?.zoomCameraBy?.(factor) === true;
    }

    function resetArPose() {
        state.runtime?.resetArPose?.();
    }

    function setArCameraPose(pose) {
        if ((!root.MmdArAframeMode && root.MmdArTestAframeMode !== true) || !state.visible || !state.modelReady) return false;
        return state.runtime?.setArCameraPose?.(pose) === true;
    }

    function setArCameraSettings(settings) {
        if ((!root.MmdArAframeMode && root.MmdArTestAframeMode !== true) || !settings || typeof settings !== 'object') return false;
        state.arCameraSettings = { ...settings };
        state.runtime?.setArCameraSettings?.(state.arCameraSettings);
        return true;
    }

    function setMotionPlaybackEnabled(enabled) {
        state.motionPlaybackEnabled = enabled === true;
        state.runtime?.setMotionPlaybackEnabled?.(state.motionPlaybackEnabled);
        return state.motionPlaybackEnabled;
    }

    let physicsSolver = 'wasm-pgs';
    function normalizePhysicsSolver() { return 'wasm-pgs'; }
    // 初始偏好在首次加载前读取，面板恢复无需异步重载，避免和“启用物理”恢复互相抢锁。
    try {
        const key = 'aasc.display.mmd.physicsSolver.v1', saved = localStorage.getItem(key);
        physicsSolver = normalizePhysicsSolver(saved);
        if (!startup.solver && saved === 'three-xpbd') localStorage.setItem(key, physicsSolver);
    } catch (error) { /* 保留已读取的选择；无法读取时默认Ammo。 */ }
    if (startup.solver) physicsSolver = normalizePhysicsSolver(startup.solver);
    let physicsConfigurationBusy = false;
    async function setPhysicsSolver(value) {
        const next = normalizePhysicsSolver(startup.solver ?? value);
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
    async function setPhysicsEnabledBase(enabled) {
        const nextEnabled = startup.physicsEnabled ?? (enabled === true);
        if (nextEnabled === state.physicsEnabled) return true;
        const previousEnabled = state.physicsEnabled;
        state.physicsEnabled = nextEnabled;
        state.runtime?.setPhysicsEnabled?.(nextEnabled);
        if (state.runtimeType !== 'pmx' || !state.modelProfile) return true;

        // 重新创建 PMX helper；仅暂停物理会保留旧布料形变，不能用于穿模对照。
        const profile = state.modelProfile;
        if (await loadModel(profile)) return true;
        state.physicsEnabled = previousEnabled;
        state.runtime?.setPhysicsEnabled?.(previousEnabled);
        await loadModel(profile);
        return false;
    }

    function suspendArCameraPose() {
        if (root.MmdArAframeMode || root.MmdArTestAframeMode === true) state.runtime?.suspendArCameraPose?.();
    }

    function resetArCameraPose() {
        if (root.MmdArAframeMode || root.MmdArTestAframeMode === true) state.runtime?.resetArCameraPose?.();
    }

    async function ensureRuntime(modelType = 'vrm') {
        if (state.runtime && state.runtimeType === modelType) return state.runtime;
        if (state.runtime && state.runtimeType !== modelType) {
            try {
                state.runtime.dispose?.();
            } catch (error) {
                console.warn('[显示端 MMD] 切换运行时释放失败:', error);
            }
            state.runtime = null;
            state.runtimeType = null;
            state.runtimePromise = null;
        }
        if (state.runtimePromise) return state.runtimePromise;
        const runtimeModule = modelType === 'pmx' ? './display-pmx-runtime.js' : './display-vrm-runtime.js';
        state.runtimePromise = import(runtimeModule)
            .then((runtimeExports) => {
                const createRuntime = modelType === 'pmx'
                    ? runtimeExports.createDisplayPmxRuntime
                    : runtimeExports.createDisplayVrmRuntime;
                state.runtime = createRuntime({
                    canvas: state.canvas,
                    onStatus: (message) => setStatus(message),
                    onProgress: state.onLoadProgress
                });
                state.runtimeType = modelType;
                state.runtime.setMotionPlaybackEnabled?.(state.motionPlaybackEnabled);
                state.runtime.setCameraMotionPlaybackEnabled?.(state.cameraMotionPlaybackEnabled === true);
                state.runtime.setPhysicsSolver?.(physicsSolver);
                state.runtime.setPhysicsEnabled?.(state.physicsEnabled);
                state.runtime.setLighting?.(effectiveLighting());
                if (state.arCameraSettings) state.runtime.setArCameraSettings?.(state.arCameraSettings);
                state.runtime.setPhysicsStabilityReference?.(mmdSettings.physicsStabilityReference);
                state.runtime.setWindSettings?.(mmdSettings.windSettings);
                state.runtime.setVisible(state.visible);
                state.runtime.setModelGravitySettings?.(mmdSettings.modelGravitySettings);
                state.runtime.setModelGravityRotation?.(mmdSettings.modelGravityRotation, mmdSettings.modelGravityForce);
                state.runtime.setCameraViewRotation?.(
                    state.cameraViewRotation.yaw,
                    state.cameraViewRotation.pitch
                );
                state.runtime.setHolographicTilt?.(state.holographicTilt);
                resizeCanvas(state.width, state.height);
                return state.runtime;
            })
            .catch((error) => {
                state.runtimePromise = null;
                state.runtimeUnavailable = true;
                setStatus(`${modelType === 'pmx' ? 'PMX' : 'VRM'} 运行时不可用：${error.message}`, true);
                drawFallback();
                return null;
            });
        return state.runtimePromise;
    }

    function isSameOriginMmdAsset(url, extension) {
        if (typeof url !== 'string' || url.includes('://') || url.startsWith('//')
            || url.includes('..') || /[?#\\]/u.test(url)) return false;
        const isVersionedStaticAsset = /^\/api\/mmd\/static\/[a-f0-9]{64}\/mmd\//iu.test(url);
        return (MMD_MODEL_PREFIXES.some((prefix) => url.startsWith(prefix)) || isVersionedStaticAsset)
            && url.toLowerCase().endsWith(extension);
    }

    async function resolvePmxProfile(profile) {
        if (typeof profile.modelUrl === 'string' && profile.modelUrl.startsWith('./mmd/__local__/')) {
            const { isRegisteredLocalAsset } = await import('./mmd-local-assets.mjs');
            if (!isRegisteredLocalAsset(profile.modelUrl, '.pmx')) throw new Error('本地模型未注册或已释放');
            return { ...profile };
        }
        if (profile.modelType === 'pmx'
            && isSameOriginMmdAsset(profile.modelUrl, '.pmx')
            && (!profile.motionUrl || isSameOriginMmdAsset(profile.motionUrl, '.vmd'))
            && typeof profile.motionResourceId === 'string') {
            return { ...profile };
        }
        const response = await fetch('/api/mmd/resources', {
            cache: 'no-store',
            credentials: 'same-origin'
        });
        const payload = await response.json();
        if (!response.ok || payload.status !== 'success' || !Array.isArray(payload.resources)) {
            throw new Error(payload.message || `MMD profile 返回 HTTP ${response.status}`);
        }
        const resource = payload.resources.find((entry) => entry.resourceId === profile.resourceId)
            || payload.resources[0];
        if (!resource || resource.modelType !== 'pmx'
            || !isSameOriginMmdAsset(resource.modelUrl, '.pmx')
            || !isSameOriginMmdAsset(resource.motionUrl, '.vmd')) {
            throw new Error('服务端没有返回有效的 PMX 资源清单');
        }
        return { ...profile, ...resource, ...(profile.resourceId === DEFAULT_MMD_RESOURCE_ID && !profile.motionUrl && !profile.motionResourceId ?
            { motionUrl: '/mmd/motions/miya-idle.vmd', motionResourceId: 'miya-idle-motion' } : {}) };
    }

    async function resolveProfile(profile) {
        if (profile?.modelType === 'pmx') return resolvePmxProfile(profile);
        if (typeof profile.modelUrl === 'string'
            && (profile.modelUrl.startsWith('/api/vrm/model/file?')
                || profile.modelUrl.startsWith('/api/vrm/model/static?'))) {
            return { ...profile };
        }
        if (typeof profile.fileName === 'string' && STATIC_MODEL_FILE_PATTERN.test(profile.fileName)) {
            return {
                ...profile,
                modelUrl: `/api/vrm/model/static?file=${encodeURIComponent(profile.fileName)}`
            };
        }
        const sourceUrl = typeof profile.sourceUrl === 'string' ? profile.sourceUrl : '';
        const response = await fetch(`/api/vrm/model?url=${encodeURIComponent(sourceUrl)}`, {
            cache: 'no-store',
            credentials: 'same-origin'
        });
        const payload = await response.json();
        if (!response.ok || payload.status !== 'success' || !payload.model) {
            throw new Error(payload.message || `VRoid profile 返回 HTTP ${response.status}`);
        }
        return { ...profile, ...payload.model };
    }

    async function loadModel(profile, reportProgress = state.onLoadProgress) {
        if (!profile || typeof profile !== 'object') {
            state.modelProfile = null;
            state.modelReady = false;
            setStatus('未配置角色模型');
            return false;
        }
        const previousProfile = state.modelProfile;
        const previousReady = state.modelReady;
        const sequence = ++state.loadSequence;
        state.modelProfile = { ...profile };
        state.modelReady = false;
        cancelPointerInteraction();
        setStatus('正在准备角色模型…');
        try {
            const resolvedProfile = await resolveProfile(state.modelProfile);
            if (sequence !== state.loadSequence) return false;
            const modelType = resolvedProfile.modelType === 'pmx' ? 'pmx' : 'vrm';
            const runtime = await ensureRuntime(modelType);
            if (!runtime || sequence !== state.loadSequence) return false;
            const loaded = await runtime.load(modelType === 'pmx' ? resolvedProfile : resolvedProfile.modelUrl, reportProgress || undefined);
            if (loaded === false) return false;
            if (sequence !== state.loadSequence) return false;
            state.modelProfile = resolvedProfile;
            state.modelReady = true;
            setStatus(`${modelType === 'pmx' ? 'PMX' : 'VRM'} 模型已加载`);
            reportProgress?.({ phase: '模型已加载', percent: 100 });
            return true;
        } catch (error) {
            if (sequence !== state.loadSequence) return false;
            state.modelProfile = previousProfile;
            state.modelReady = previousReady;
            if (!previousReady) state.runtime?.showFallback?.();
            setStatus(`角色模型加载失败：${error.message}`, true);
            reportProgress?.({ phase: '加载失败', error: error.message });
            if (!state.runtime) drawFallback();
            return false;
        }
    }

    function handleServerMessage(message) {
        if (!message || typeof message !== 'object') return false;
        if (message.type === 'mmd.model.profile' || message.type === 'vrm.model.profile') {
            loadModel(message.profile || message.model || null);
            return true;
        }
        if (message.type === 'mmd.action.plan' && root.DisplayMmdCommandAdapter) {
            root.DisplayMmdCommandAdapter.execute(message.plan || message);
            return true;
        }
        return false;
    }

    function init(options = {}) {
        if (state.initialized || !options.canvas) return;
        state.canvas = options.canvas;
        state.status = options.status || null;
        state.onLoadProgress = typeof options.onLoadProgress === 'function' ? options.onLoadProgress : null;
        state.bus = options.bus || null;
        state.send = typeof options.send === 'function' ? options.send : () => false;
        state.getState = typeof options.getState === 'function' ? options.getState : () => ({});
        if (state.bus) {
            state.bus.subscribe('server.message', handleServerMessage);
            state.bus.subscribe('mmd.action.local', ({ plan }) => {
                if (plan) handleActionPlan(plan);
            });
        }
        state.canvas.addEventListener('pointerdown', handlePointerDown, { passive: true });
        state.canvas.addEventListener('pointermove', handlePointerMove, { passive: true });
        state.canvas.addEventListener('pointerup', handlePointerUp, { passive: true });
        state.canvas.addEventListener('pointercancel', handlePointerCancel, { passive: true });
        state.canvas.addEventListener('wheel', handleWheel, { passive: false });
        state.canvas.addEventListener('contextmenu', handleContextMenu);
        state.initialized = true;
        resizeCanvas();
        setStatus('正在准备角色模型…');
        loadModel(DEFAULT_MODEL_PROFILE);
    }

    async function loadSelectedMotion(motion, reportProgress = state.onLoadProgress) {
        if (!state.modelReady || state.runtimeType !== 'pmx') throw new Error('请先加载 PMX 模型');
        const loaded = await state.runtime.loadSelectedMotion(motion, reportProgress || undefined);
        if (loaded) state.modelProfile = { ...state.modelProfile,
            motionUrl: motion.motionUrl, motionResourceId: motion.motionResourceId };
        return loaded;
    }

    async function loadSelectedCameraMotion(motion, reportProgress = state.onLoadProgress) {
        if (!state.modelReady || state.runtimeType !== 'pmx') throw new Error('请先加载 PMX 模型');
        const loaded = await state.runtime.loadCameraMotion(motion, reportProgress || undefined);
        return loaded;
    }

    function setCameraMotionPlaybackEnabled(enabled) {
        state.cameraMotionPlaybackEnabled = enabled === true;
        state.runtime?.setCameraMotionPlaybackEnabled?.(state.cameraMotionPlaybackEnabled);
        return state.cameraMotionPlaybackEnabled;
    }

    function getCameraMotionProgress() {
        return state.runtime?.getCameraMotionProgress?.() ?? null;
    }

    function clearCameraMotion() {
        return state.runtime?.clearCameraMotion?.() === true;
    }

    function handleActionPlan(plan) {
        if (!plan || typeof plan !== 'object') return false;
        const action = plan.fallbackAction || plan.action || 'idle';
        if (state.runtime?.handleActionPlan) state.runtime.handleActionPlan(plan);
        state.pulseUntil = Date.now() + 800;
        setStatus(`动作：${String(action).slice(0, 64)}`);
        if (!state.runtime && state.runtimeUnavailable) drawFallback();
        return true;
    }

    root.DisplayMmd = Object.freeze({
        startup,
        setLipSyncExpressions: (token, weights) => state.modelReady && state.runtimeType === 'pmx'
            && state.runtime?.setLipSyncExpressions?.(token, weights),
        getHumanInterface: () => state.modelReady && state.runtimeType === 'pmx' ? state.runtime?.getHumanInterface?.() : null,
        ...root.DisplayMmdHumanBridge?.create(() => root.DisplayMmd.getHumanInterface()),
        getManualExpressions: () => state.modelReady && state.runtimeType === 'pmx'
            ? state.runtime?.getManualExpressions?.() : { token: '', ready: false, items: [] },
        DEFAULT_MMD_LIGHTING,
        normalizeLightingPreset: normalizeMmdLighting,
        getArCameraState: () => root.MmdArAframeMode || root.MmdArTestAframeMode === true ? state.runtime?.getArCameraState?.() : null,
        getArCameraSyncState: () => root.MmdArAframeMode || root.MmdArTestAframeMode === true ? state.runtime?.getArCameraSyncState?.() : null,
        getState: () => ({
            visible: state.visible,
            modelReady: state.modelReady,
            motionPlaybackEnabled: state.motionPlaybackEnabled,
            physicsEnabled: state.physicsEnabled
        }),
        getLighting,
        getPerformanceState: () => state.runtime?.getPerformanceState?.() ?? null,
        getMotionProgress: () => state.runtime?.getMotionProgress?.() ?? null,
        handleActionPlan,
        init,
        loadModel,
        loadSelectedMotion,
        getModelProfile: () => state.modelProfile ? { ...state.modelProfile } : null,
        loadSelectedCameraMotion,
        setCameraMotionPlaybackEnabled,
        getCameraMotionProgress,
        clearCameraMotion,
        restoreDefaultModel: (reportProgress) => loadModel(DEFAULT_MODEL_PROFILE, reportProgress),
        restoreDefaultMotion: async (reportProgress) => {
            const profile = await resolvePmxProfile(DEFAULT_MODEL_PROFILE);
            return loadSelectedMotion(profile, reportProgress);
        },
        resize: resizeCanvas,
        resetArCameraPose,
        resetArPose,
        resetCameraViewRotation,
        setArPose,
        translateModelByPixels,
        zoomCameraBy,
        setArCameraPose,
        setArCameraSettings,
        setCameraViewRotation,
        setHolographicTilt,
        setModelGravityRotation,
        setModelGravitySettings,
        getModelGravityState: () => state.runtime?.getModelGravityState?.() ?? null,
        setLighting,
        setPhysicsStabilityReference,
        setWindSettings,
        getWindSettings: () => ({ ...mmdSettings.windSettings }),
        setPhysicsSolver,
        getPhysicsSolver: () => physicsSolver,
        getPhysicsSolverState: () => state.runtime?.getPhysicsSolverState?.() || { solver: physicsSolver, active: false, bodyCount: 0, frameMs: 0 },
        setMotionPlaybackEnabled,
        setPhysicsEnabled,
        setPointerEnabled,
        setVisible,
        suspendArCameraPose
    });
}(window));

/* aasc-shared:addGravityDisplay */

/* aasc-shared:addLocalDisplay */

/* aasc-shared:addPhysicsRateDisplay */

/* aasc-shared:addCameraMotionDisplay */

/* aasc-shared:addStabilityDisplay */

/* aasc-shared:addWindDisplay */

/* aasc-shared:addSolverDisplay */

// 共用文字预览与TTS调度器，口型模块失败不能阻止媒体和语音。
import('./mmd-lipsync-ui.mjs').catch(error => console.warn('[MMD] 口型面板加载失败:', error));
