(function () {
    'use strict';
    const kinds = [['asr', '移动 ASR'], ['voiceprint', '移动声纹']];
    const makeDefaults = () => Object.fromEntries(kinds.map(([kind]) => [kind, { backend: 'opengl-mrt4-fp16', smooth: false }]));
    let current = makeDefaults();
    let status = '';
    function render() {
        const parent = document.getElementById('panel-voiceprint');
        if (!parent) return;
        let panel = document.getElementById('gpuInferenceSettings');
        if (!panel) {
            panel = document.createElement('section');
            panel.id = 'gpuInferenceSettings';
            panel.style.cssText = 'padding:12px;margin:12px 0;border:1px solid currentColor;border-radius:8px;';
            const heading = document.createElement('strong'); heading.textContent = '移动语音 GPU'; panel.append(heading);
            for (const [kind, label] of kinds) {
                const row = document.createElement('div'); row.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:10px;';
                const name = document.createElement('label'); name.textContent = label + ' ';
                const select = document.createElement('select'); select.dataset.gpuKind = kind;
                for (const [value, title] of [['opengl-mrt4-fp16', 'OpenGL MRT4-FP16'], ['vulkan-mrt4-fp16', 'Vulkan MRT4-FP16']]) {
                    const option = document.createElement('option'); option.value = value; option.textContent = title; select.append(option);
                }
                name.append(select);
                const smoothLabel = document.createElement('label');
                const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.dataset.gpuSmooth = kind;
                smoothLabel.append(checkbox, ' 防卡顿'); row.append(name, smoothLabel); panel.append(row);
            }
            const note = document.createElement('div'); note.dataset.gpuStatus = '1'; note.style.marginTop = '8px'; panel.append(note);
            panel.addEventListener('change', () => {
                const ws = window.WebSocketManager?.ws;
                if (!ws || ws.readyState !== 1) { status = '未连接，设置未保存'; render(); return; }
                const config = makeDefaults();
                for (const [kind] of kinds) {
                    config[kind].backend = panel.querySelector(`[data-gpu-kind="${kind}"]`).value;
                    config[kind].smooth = panel.querySelector(`[data-gpu-smooth="${kind}"]`).checked;
                }
                status = '正在保存…';
                current = config;
                ws.send(JSON.stringify({ type: 'setGpuInferenceConfig', config }));
                panel.querySelector('[data-gpu-status]').textContent = status;
            });
            parent.prepend(panel);
        }
        for (const [kind] of kinds) {
            panel.querySelector(`[data-gpu-kind="${kind}"]`).value = current[kind].backend;
            panel.querySelector(`[data-gpu-smooth="${kind}"]`).checked = current[kind].smooth;
        }
        panel.querySelector('[data-gpu-status]').textContent = status || '默认 OpenGL MRT4-FP16，防卡顿关闭；移动 LLM 使用 CPU。';
    }
    function apply(message) {
        current = message.config || makeDefaults();
        status = message.success === false ? message.error : '配置已同步；实际后端以设备状态为准。';
        render();
    }
    function applyStatus(message) {
        const runtime = message.status || {};
        if (runtime.supported === false) { status = `设备 ${message.displayId}：${runtime.error || '请更新APK'}`; render(); return; }
        const describe = kind => {
            const value = runtime[kind] || {};
            const label = kind === 'asr' ? 'ASR' : '声纹';
            return `${label}: ${value.ready ? value.backend : '未就绪'} · 防卡顿${value.smooth ? '开启' : '关闭'}${value.device ? ' · ' + value.device : ''}${value.error ? ' (' + value.error + ')' : ''}`;
        };
        status = `设备 ${message.displayId} · ${describe('asr')} · ${describe('voiceprint')} · LLM CPU`;
        render();
    }
    window.GpuInferenceSettings = { apply, applyStatus };
    document.addEventListener('DOMContentLoaded', render);
}());
