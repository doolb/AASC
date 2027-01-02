'use strict';

// 性能行是正文的兄弟节点，Markdown 重绘、朗读和复制正文均不会包含它。
window.ChatInferenceMetrics = Object.freeze({
    render(body, metrics) {
        if (!body) return;
        let line = body.nextElementSibling;
        if (!line?.classList.contains('chat-inference-metrics')) line = null;
        if (!metrics) {
            line?.remove();
            return;
        }
        const parts = [];
        const valid = value => Number.isFinite(value) && value >= 0;
        if (valid(metrics.tokensPerSecond)) parts.push((metrics.estimated ? '约 ' : '') + metrics.tokensPerSecond + ' tok/s');
        if (valid(metrics.ttftMs)) parts.push('首字 ' + metrics.ttftMs + ' ms');
        if (valid(metrics.inputTokens)) parts.push('输入 ' + metrics.inputTokens);
        if (valid(metrics.outputTokens)) parts.push('输出 ' + metrics.outputTokens + ' tokens');
        if (valid(metrics.totalMs)) parts.push((metrics.final ? '总耗时 ' : '已用 ') + (metrics.totalMs / 1000).toFixed(2) + ' s');
        if (!parts.length) return line?.remove();
        if (!line) {
            line = document.createElement('div');
            line.className = 'chat-inference-metrics';
            line.style.cssText = 'font-size:12px;line-height:1.6;color:var(--text-secondary,#888);padding-top:4px;font-variant-numeric:tabular-nums';
            body.after(line);
        }
        line.textContent = parts.join(' · ');
    }
});
