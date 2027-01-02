'use strict';

// 每次调用独立计时。UTF-8 分片可能合并多个 Token，流式数字只作估算。
function createInferenceMeter(now = () => performance.now()) {
    const start = now();
    let first;
    let chunks = 0;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
    function sample(final, response) {
        const end = now();
        const outputTokens = count(response?.usage?.output_tokens);
        const decodeMs = response?.aasc_decode_ms;
        const exact = final && outputTokens !== null && Number.isFinite(decodeMs) && decodeMs > 0;
        // 用首字作起点时，首个 Token 已生成，不能计入后续间隔。
        const duration = exact ? decodeMs : end - first;
        const tokens = exact ? outputTokens : (outputTokens ?? chunks) - 1;
        const speed = duration > 0 && tokens > 0 ? Math.round(tokens * 10000 / duration) / 10 : null;
        return { final, estimated: !exact, tokensPerSecond: Number.isFinite(speed) ? speed : null,
            ttftMs: first === undefined ? null : Math.round(first - start),
            totalMs: Math.round(end - start), inputTokens: count(response?.usage?.input_tokens), outputTokens };
    }
    return {
        push(text) {
            if (!text || (!chunks && text.trim() === '<think>')) return null;
            first ??= now();
            chunks++;
            return sample(false);
        },
        finish: response => sample(true, response)
    };
}

module.exports = { createInferenceMeter };
