'use strict';

// 伪代码：docs/spec/device-speech-inference.md。
// 录音来源与识别执行器分开，所有调用方继续使用同一HTTP音频契约。
function createAsrExecutorRouter({ server, displays, enabled, prefer, requiresVoiceprint, executeDisplay }) {
    function candidates(context = {}) {
        const needVoiceprint = requiresVoiceprint(context);
        const deviceCandidates = [...displays.entries()]
            .filter(([, display]) => {
                const caps = display.state?.capabilities;
                const runtime = display.state?.gpuInferenceStatus;
                if (!enabled(display) || display.ws?.readyState !== 1 || caps?.voiceRecognition !== true) return false;
                if (caps.nativeAudioCapture === true && (runtime?.protocolVersion !== 2 || runtime.enabled !== true || runtime.asr?.ready !== true)) return false;
                return !needVoiceprint || (caps?.voiceprintAvailable === true
                    && (caps.nativeAudioCapture !== true || runtime.voiceprint?.ready === true));
            })
            .map(([id, display]) => ({ id, kind: 'display', display, needVoiceprint }));
        const local = server.ready() ? [{ id: '@server-gpu', kind: 'server', needVoiceprint }] : [];
        return prefer() === 'display' ? [...deviceCandidates, ...local] : [...local, ...deviceCandidates];
    }
    function select(context) {
        const target = candidates(context)[0];
        if (!target) throw Object.assign(new Error('没有已启用且就绪的语音识别执行器'), { statusCode: 503, code: 'asr_unavailable' });
        return target;
    }
    async function recognize(audio, context = {}, signal) {
        const target = select(context);
        // 只在执行前选择一次，开始后遇到失败不向另一设备重放。
        const result = target.kind === 'server'
            ? await server.recognize(audio, context, target.needVoiceprint)
            : await executeDisplay(target, audio, context, signal);
        return { ...result, executorId: target.id };
    }
    return { candidates, select, recognize };
}
function matchEmbedding(embedding, speakers, threshold) {
    const scores = {};
    let bestName = null, bestScore = -1;
    const norm = Math.hypot(...embedding);
    for (const [name, reference] of Object.entries(speakers || {})) {
        if (!Array.isArray(reference) || reference.length !== embedding.length) continue;
        const denominator = norm * Math.hypot(...reference);
        const score = denominator > 0 ? embedding.reduce((sum, value, index) => sum + value * reference[index], 0) / denominator : -1;
        if (!Number.isFinite(score)) continue;
        Object.defineProperty(scores, name, { value: score, enumerable: true });
        if (score > bestScore) { bestScore = score; bestName = name; }
    }
    return { speaker: bestScore >= threshold ? bestName : null,
        similarityScore: bestName ? bestScore : null, similarityScores: scores, threshold };
}
module.exports = { createAsrExecutorRouter, matchEmbedding };
