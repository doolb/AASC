// 暂停与卡死共用原风格的页面面板，主画布作为冻结背景，不另建三维场景。
export function createGameDialogs({ onBusy, onResume, onRestart, onUndo, onMenu }) {
    const dialog = document.createElement('dialog');
    dialog.id = 'gameDialog'; dialog.className = 'workshop-dialog game-dialog';
    dialog.setAttribute('aria-labelledby', 'gameDialogTitle'); dialog.setAttribute('aria-describedby', 'gameDialogText');
    dialog.innerHTML = `<small>迷途猪</small><h2 id="gameDialogTitle"></h2><p id="gameDialogText"></p>
        <div class="game-dialog-actions"><button data-game="resume" class="accent">继续旅途</button><button data-game="undo" class="accent">回退一步</button><button data-game="restart">重新开始</button><button data-game="menu">返回主菜单</button></div>`;
    document.body.append(dialog);
    let mode = null;
    function close() {
        if (!mode) return;
        mode = null; dialog.close(); document.body.classList.remove('game-overlay-open'); onBusy('rescue', false);
    }
    function open(next, canUndo = false) {
        if (mode) return;
        mode = next; dialog.dataset.mode = next;
        dialog.querySelector('h2').textContent = next === 'pause' ? '⏸ 旅途暂停' : '暂时走不动了';
        dialog.querySelector('p').textContent = next === 'pause' ? '休息一下，小猪会在这里等你。' : '当前没有能安全推进的动作，试试回退一步，或重新开始这一关。';
        for (const button of dialog.querySelectorAll('[data-game]')) {
            const action = button.dataset.game;
            button.hidden = next === 'pause' ? action === 'undo' : ['resume', 'menu'].includes(action);
            button.disabled = action === 'undo' && !canUndo;
        }
        document.body.classList.add('game-overlay-open'); onBusy('rescue', true); dialog.showModal();
    }
    const actions = {
        resume() { close(); onResume(); }, restart() { close(); onRestart(); },
        undo() { close(); onUndo(); }, menu() { onMenu(); close(); }
    };
    dialog.addEventListener('click', event => {
        const button = event.target.closest('[data-game]');
        if (!button || button.disabled || button.hidden) return;
        actions[button.dataset.game]?.();
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); if (mode === 'pause') actions.resume(); });
    return { open, close, getMode: () => mode, resume: actions.resume };
}
