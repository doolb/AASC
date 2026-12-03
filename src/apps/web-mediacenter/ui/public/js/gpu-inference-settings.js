(function () {
    'use strict';
    const kinds = [['asr', '移动 ASR'], ['voiceprint', '移动声纹']];
    const configurations = new Map();
    const runtimes = new Map();
    const pending = new Set();
    const errors = new Map();
    const defaults = () => ({ enabled: true, asr: { backend: 'opengl-mrt4-fp16', smooth: false }, voiceprint: { backend: 'opengl-mrt4-fp16', smooth: false } });
    function configFor(display) { return configurations.get(display.id) || display.gpuInference || defaults(); }
    function refresh(displayId) {
        const panel = document.getElementById('gpuInferenceSettings');
        if (!panel || panel.dataset.displayId !== displayId) return;
        const display = window.DeviceList?.list?.find(value => value.id === displayId)
            || window.DisplayList?.list?.find(value => value.id === displayId) || { id: displayId };
        const config = configFor(display);
        const busy = pending.has(displayId);
        const enabled = panel.querySelector('[data-gpu-enabled]'); enabled.checked = config.enabled; enabled.disabled = busy;
        // 旧设备能力保存入口与设备GPU开关读取同一值，不能因引擎尚未ready而误保存为关闭。
        const legacy = document.querySelector('#capabilityModal [data-cap="voiceRecognition"]');
        if (legacy) {
            legacy.checked = config.enabled;
            const row = legacy.closest('label'); row.hidden = true; row.style.display = 'none';
        }
        for (const [kind] of kinds) {
            const select = panel.querySelector(`[data-gpu-kind="${kind}"]`);
            const smooth = panel.querySelector(`[data-gpu-smooth="${kind}"]`);
            select.value = config[kind].backend; smooth.checked = config[kind].smooth;
            select.disabled = busy || !config.enabled; smooth.disabled = busy || !config.enabled;
        }
        const runtime = runtimes.get(displayId) || display.gpuInferenceStatus;
        const describe = kind => {
            const value = runtime?.[kind] || {};
            return `${kind === 'asr' ? 'ASR' : '声纹'}：${value.ready ? value.backend : '未就绪'}${value.error ? ' · ' + value.error : ''}`;
        };
        let text = config.enabled ? `${describe('asr')}；${describe('voiceprint')}。移动 LLM 使用 CPU。` : '本机语音推理已关闭；仍可录音，由服务端或其他已启用设备识别。';
        if (runtime && runtime.protocolVersion !== 2) text = '请更新 APK，以支持设备级语音启停。';
        panel.querySelector('[data-gpu-status]').textContent = errors.get(displayId) || (busy ? '正在保存…' : text);
    }
    function mount(display, parent) {
        if (!parent || !(display.capabilities?.nativeAudioCapture || display.gpuInferenceStatus)) return;
        const panel = document.createElement('section');
        panel.id = 'gpuInferenceSettings'; panel.dataset.displayId = display.id;
        panel.style.cssText = 'padding:12px;margin:12px 0;border:1px solid currentColor;border-radius:8px;';
        const heading = document.createElement('strong'); heading.textContent = '本机语音 GPU'; panel.append(heading);
        const switchLabel = document.createElement('label'); switchLabel.style.cssText = 'display:block;margin:10px 0;';
        const enabled = document.createElement('input'); enabled.type = 'checkbox'; enabled.dataset.gpuEnabled = '1';
        switchLabel.append(enabled, ' 启用本机 ASR／声纹推理'); panel.append(switchLabel);
        for (const [kind, label] of kinds) {
            const row = document.createElement('div'); row.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:10px;';
            const name = document.createElement('label'); name.textContent = label + ' ';
            const select = document.createElement('select'); select.dataset.gpuKind = kind;
            for (const [value, title] of [['opengl-mrt4-fp16', 'OpenGL MRT4-FP16'], ['vulkan-mrt4-fp16', 'Vulkan MRT4-FP16']]) {
                const option = document.createElement('option'); option.value = value; option.textContent = title; select.append(option);
            }
            const smoothLabel = document.createElement('label');
            const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.dataset.gpuSmooth = kind;
            smoothLabel.append(checkbox, ' 防卡顿'); name.append(select); row.append(name, smoothLabel); panel.append(row);
        }
        const note = document.createElement('div'); note.dataset.gpuStatus = '1'; note.style.marginTop = '8px'; panel.append(note);
        panel.addEventListener('change', () => {
            const ws = window.WebSocketManager?.ws;
            if (!ws || ws.readyState !== 1) { errors.set(display.id, '未连接，设置未保存'); refresh(display.id); return; }
            const config = defaults(); config.enabled = enabled.checked;
            for (const [kind] of kinds) {
                config[kind].backend = panel.querySelector(`[data-gpu-kind="${kind}"]`).value;
                config[kind].smooth = panel.querySelector(`[data-gpu-smooth="${kind}"]`).checked;
            }
            pending.add(display.id); errors.delete(display.id);
            ws.send(JSON.stringify({ type: 'setGpuInferenceConfig', displayId: display.id, config }));
            refresh(display.id);
        });
        parent.replaceChildren(panel); refresh(display.id);
    }
    function apply(message) {
        if (!message.displayId) return;
        configurations.set(message.displayId, message.config || defaults()); pending.delete(message.displayId);
        if (message.success === false) errors.set(message.displayId, message.error || '保存失败');
        else errors.delete(message.displayId);
        for (const list of [window.DeviceList?.list, window.DisplayList?.list]) {
            const display = list?.find(value => value.id === message.displayId);
            if (display) display.gpuInference = message.config;
        }
        refresh(message.displayId);
    }
    function applyAll(message) { for (const entry of message.devices || []) apply(entry); }
    function applyStatus(message) { runtimes.set(message.displayId, message.status || {}); refresh(message.displayId); }
    function disconnected() {
        for (const id of pending) { errors.set(id, '连接中断，等待重连同步设备配置'); }
        const ids = [...pending]; pending.clear(); ids.forEach(refresh);
    }
    window.GpuInferenceSettings = { apply, applyAll, applyStatus, mount, disconnected, configFor };
}());
