'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const puppeteer = require('puppeteer-core');
const chrome = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium';

test('录音能力保存不会把尚未就绪的移动GPU误设为关闭', () => {
    const context = vm.createContext({ window: {} });
    vm.runInContext(fs.readFileSync('src/apps/web-mediacenter/ui/public/js/device-list.js', 'utf8'), context);
    const display = { capabilities: { nativeAudioCapture: true, voiceRecognition: false, voiceRecording: true }, gpuInference: { enabled: true } };
    const value = context.window.DeviceList.getVoiceCapabilities(display);
    assert.equal(value.voiceRecognition, true); assert.equal(value.voiceRecording, true);
    display.gpuInference.enabled = false;
    assert.equal(context.window.DeviceList.getVoiceCapabilities(display).voiceRecognition, false);
});

test('关闭推理或缺少声纹库时都不能上报声纹可用', () => {
    const source = fs.readFileSync('src/apps/web-mediacenter/ui/public/display.html', 'utf8');
    const start = source.indexOf('function updateVoiceprintReadiness()');
    const end = source.indexOf('function resolveVoiceprintReadyWaiters()', start);
    for (let mask = 0; mask < 16; mask++) {
        const context = { nativeSpeechEnabled: !!(mask & 1), voiceprintEnabled: !!(mask & 2),
            voiceprintEngineReady: !!(mask & 4), voiceprintDbReady: !!(mask & 8), nativeAsrReady: true,
            voiceprintReady: true, reportLocalAsrProviderAvailability() {} };
        vm.runInNewContext(source.slice(start, end) + ';updateVoiceprintReadiness();', context);
        assert.equal(context.voiceprintReady, mask === 15);
    }
});

test('强制重新配置声纹时先撤销旧引擎及声纹库就绪状态', () => {
    const source = fs.readFileSync('src/apps/web-mediacenter/ui/public/display.html', 'utf8');
    const start = source.indexOf('function configureNativeVoiceprint()');
    const end = source.indexOf('function applyVoiceprintConfig(', start);
    const context = { nativeSpeechEnabled: true, nativeVoiceprintAvailable: true,
        voiceprintEngineReady: true, voiceprintDbReady: true, voiceprintEnabled: true,
        voiceprintThreshold: 0.3, voiceprintMultiSpeaker: false, voiceprintMultiMode: 'fast', voiceprintSpeakerCount: 'AUTO',
        updateVoiceprintReadiness() {}, syncNativeVoiceprintDb() {}, nativeBridge: { voiceprintConfigure: () => '{"ok":true}' } };
    vm.runInNewContext(source.slice(start, end) + ';configureNativeVoiceprint();', context);
    assert.equal(context.voiceprintEngineReady, false); assert.equal(context.voiceprintDbReady, false);
});

test('设备GPU面板隔离两台设备，保存失败回退且只显示本设备状态', { skip: !fs.existsSync(chrome), timeout: 30000 }, async () => {
    const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
    try {
        const page = await browser.newPage();
        await page.setContent('<style>.capability-item{display:flex}</style><div id="panel-voiceprint"></div><div id="capabilityModal"><label class="capability-item"><input data-cap="voiceRecognition" type="checkbox"></label><div id="device-settings"></div></div>');
        await page.evaluate(() => {
            const config = () => ({ enabled: true, asr: { backend: 'opengl-mrt4-fp16', smooth: false }, voiceprint: { backend: 'opengl-mrt4-fp16', smooth: false } });
            window.DeviceList = { list: ['a', 'b'].map(id => ({ id, capabilities: { nativeAudioCapture: true }, gpuInference: config() })) };
            window.sent = []; window.WebSocketManager = { ws: { readyState: 1, send: raw => window.sent.push(JSON.parse(raw)) } };
        });
        await page.addScriptTag({ path: path.resolve('src/apps/web-mediacenter/ui/public/js/gpu-inference-settings.js') });
        assert.equal(await page.$('#panel-voiceprint #gpuInferenceSettings'), null);
        await page.evaluate(() => GpuInferenceSettings.mount(DeviceList.list[0], document.getElementById('device-settings')));
        assert.equal(await page.$eval('[data-cap="voiceRecognition"]', input => getComputedStyle(input.closest('label')).display), 'none');
        await page.$eval('[data-gpu-enabled]', input => input.click());
        const outgoing = await page.evaluate(() => sent.at(-1));
        assert.equal(outgoing.displayId, 'a'); assert.equal(outgoing.config.enabled, false);
        assert.equal(await page.$eval('[data-gpu-enabled]', input => input.disabled), true);
        await page.evaluate(() => GpuInferenceSettings.apply({ displayId: 'a', config: DeviceList.list[0].gpuInference, success: false, error: '磁盘写入失败' }));
        assert.equal(await page.$eval('[data-gpu-enabled]', input => input.checked), true);
        assert.match(await page.$eval('[data-gpu-status]', element => element.textContent), /磁盘写入失败/);
        await page.evaluate(() => {
            GpuInferenceSettings.apply({ displayId: 'a', config: { ...DeviceList.list[0].gpuInference, enabled: false }, success: true });
            GpuInferenceSettings.mount(DeviceList.list[1], document.getElementById('device-settings'));
            GpuInferenceSettings.applyStatus({ displayId: 'a', status: { protocolVersion: 2, error: 'A专属错误' } });
        });
        assert.equal(await page.$eval('[data-gpu-enabled]', input => input.checked), true);
        assert.doesNotMatch(await page.$eval('[data-gpu-status]', element => element.textContent), /A专属错误/);
        await page.$eval('[data-gpu-kind="asr"]', input => { input.value = 'vulkan-mrt4-fp16'; input.dispatchEvent(new Event('change', { bubbles: true })); });
        const next = await page.evaluate(() => sent.at(-1)); assert.equal(next.displayId, 'b'); assert.equal(next.config.asr.backend, 'vulkan-mrt4-fp16');
    } finally { await browser.close(); }
});
