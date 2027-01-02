'use strict';

// 只使用经过游戏和 SubAI 过滤的快照。闭合标签本身没有可见增量，单独补发一次结束状态。
function createReasoningPreview(send, now = () => performance.now()) {
    let first;
    let duration;
    let last;
    function finish() {
        if (first === undefined || duration !== undefined) return;
        duration = Math.round(now() - first);
    }
    const timing = () => duration === undefined ? {} : { reasoningMs: duration };
    return {
        chunk(chunk, message, reasoning) {
            if (reasoning && reasoning !== last?.reasoning && (first === undefined || duration !== undefined)) {
                first = now();
                duration = undefined;
            }
            last = { message, reasoning };
            if (message?.trim()) finish();
            send({ chunk, ...last, ...timing() });
        },
        end() {
            if (first === undefined || duration !== undefined) return;
            finish();
            send({ chunk: '', ...last, ...timing() });
        },
        complete() {
            finish();
            return timing();
        }
    };
}
module.exports = { createReasoningPreview };
