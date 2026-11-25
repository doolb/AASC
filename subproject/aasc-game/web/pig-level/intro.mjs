import { SUBJECTS } from './level-data.mjs?v=20261125n';

// 文字和出现时机均来自当前 JSON；只在玩家确认当前卡片后记为已读，刷新未读卡片仍会提示。
export function showLevelIntro(level, campaign, onBusy) {
    const queue = (level.intro || []).filter(card => {
        if (!card.once) return true;
        try { return localStorage.getItem(`pig3d.intro.${campaign}.${card.key}`) !== '1'; } catch (_) { return true; }
    });
    if (!queue.length) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'workshop-dialog intro-dialog'; dialog.id = 'levelIntro';
    dialog.innerHTML = `<div id="introPreview" class="intro-preview" aria-hidden="true"></div><small id="introProgress"></small><h2 id="introTitle"></h2><p id="introText"></p><button id="introContinue" class="accent">知道了，开始吧</button>`;
    document.body.append(dialog);
    let index = 0, preview = null, version = 0;
    const $ = id => dialog.querySelector(`#${id}`);
    async function draw() {
        const card = queue[index], currentVersion = ++version;
        preview?.dispose(); preview = null;
        $('introPreview').textContent = SUBJECTS[card.subject]?.[0] || '⭐';
        $('introTitle').textContent = card.title;
        $('introText').textContent = card.text;
        $('introProgress').textContent = `关卡小贴士 · ${index + 1} / ${queue.length}`;
        $('introContinue').textContent = index < queue.length - 1 ? '知道了，下一条' : '知道了，开始吧';
        if (!SUBJECTS[card.subject]) return;
        try {
            const { createIntroPreview } = await import('./3d/intro-preview.mjs?v=20261125n');
            if (version !== currentVersion || !dialog.open) return;
            preview = createIntroPreview($('introPreview'), card.subject);
        } catch (error) { console.warn('介绍模型不可用，保留图示', error); }
    }
    $('introContinue').addEventListener('click', () => {
        const card = queue[index];
        if (card.once) try { localStorage.setItem(`pig3d.intro.${campaign}.${card.key}`, '1'); } catch (_) {}
        index++;
        if (index >= queue.length) { dialog.close(); return; }
        draw();
    });
    // 必须确认才开始，防止 Escape 绕过规则说明后忘记倒计时已恢复。
    dialog.addEventListener('cancel', event => event.preventDefault());
    dialog.addEventListener('close', () => { version++; preview?.dispose(); dialog.remove(); onBusy('intro', false); });
    dialog.showModal(); onBusy('intro', true); draw();
}
