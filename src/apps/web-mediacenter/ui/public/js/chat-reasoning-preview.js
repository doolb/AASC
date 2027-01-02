'use strict';

// 两端共用同一个原生折叠控件，预览只显示尾部。正文重绘时不替换用户正在操作的节点。
window.ChatReasoningPreview = Object.freeze({
    label(ms) {
        return Number.isFinite(ms) ? '思考过程（' + (ms / 1000).toFixed(1) + ' 秒）' : '思考过程';
    },
    render(body, reasoning, { reasoningMs, done = false } = {}) {
        if (!body) return;
        let panel = body.parentElement?.querySelector(':scope > .chat-reasoning');
        if (!reasoning) {
            panel?.remove();
            return;
        }
        if (!panel) {
            panel = document.createElement('details');
            panel.className = 'chat-reasoning';
            panel.innerHTML = '<summary><span></span><span class="chat-reasoning-tail"></span></summary><div></div>';
            panel.addEventListener('toggle', () => {
                panel.lastElementChild.textContent = panel.open ? panel.fullText : '';
            });
            body.before(panel);
        }
        const finished = done || Number.isFinite(reasoningMs);
        if (finished && panel.dataset.finished !== 'true') panel.open = false;
        panel.dataset.finished = String(finished);
        panel.fullText = String(reasoning);
        const summary = panel.firstElementChild;
        summary.firstElementChild.textContent = finished ? this.label(reasoningMs) : '正在思考';
        const tail = summary.lastElementChild;
        tail.textContent = finished ? '' : panel.fullText.slice(-256).replace(/\s+/gu, ' ').trimEnd();
        if (!finished) tail.scrollLeft = tail.scrollWidth;
        if (panel.open) panel.lastElementChild.textContent = panel.fullText;
    }
});
