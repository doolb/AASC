// 同一套真实 DOM 控件同时用于游戏设置、四格样板与参考图对照，避免三份时钟风格漂移。
const RINGS = [
    { prefix: 'time', title: '时段', values: ['morning', 'noon', 'evening', 'night'], labels: ['早', '中', '晚', '夜'], inner: 99, outer: 150, offset: -Math.PI / 2 },
    { prefix: 'weather', title: '天气', values: ['cloudy', 'rain', 'sunny'], labels: ['阴', '雨', '晴'], inner: 57, outer: 97, offset: 0 },
    { prefix: 'season', title: '季节', values: ['spring', 'summer', 'autumn', 'winter'], labels: ['春', '夏', '秋', '冬'], inner: 0, outer: 55, offset: -Math.PI / 4 }
];
export function populateEnvironmentDial(dial, makeButton) {
    for (const ring of RINGS) ring.values.forEach((value, index) => {
        const angle = index * Math.PI * 2 / ring.values.length + ring.offset, half = Math.PI / ring.values.length, points = [];
        for (const [radius, direction] of [[ring.outer, 1], [ring.inner, -1]]) for (let step = 0; step <= 28; step++) {
            const a = angle + direction * (-half + step / 28 * half * 2);
            points.push(`${50 + Math.sin(a) * radius / 3}% ${50 - Math.cos(a) * radius / 3}%`);
        }
        const el = makeButton(ring.prefix + '-' + value, ring.prefix, value);
        el.classList.add('dial-sector'); el.dataset.ring = ring.prefix; el.dataset.pigment = index;
        el.setAttribute('aria-label', ring.title + '：' + ring.labels[index]); el.style.clipPath = `polygon(${points.join(',')})`;
        const label = document.createElement('span'); label.className = 'dial-label'; label.textContent = ring.labels[index];
        const radius = ring.inner === 0 ? 31 : (ring.inner + ring.outer) / 2;
        label.style.left = (50 + Math.sin(angle) * radius / 3) + '%';
        label.style.top = (50 - Math.cos(angle) * radius / 3) + '%'; el.append(label);
    });
}
export function createReferenceSample(caption = '春 · 晴 · 早') {
    const card = document.createElement('article'); card.className = 'workshop-dialog reference-specimen';
    card.innerHTML = `<div class="reference-caption sample-copy"></div><h3 class="reference-title">第2关</h3>
        <button class="reference-pause" type="button" data-sample-pause>暂停</button>
        <div class="environment-dial reference-dial" role="group" aria-label="环境时钟"><div class="dial-marker" aria-hidden="true"><i></i></div></div>
        <label class="sample-field"><span>地图名称</span><input type="text" value="迷途猪" maxlength="40" aria-label="地图名称"></label>
        <label class="sample-toggle"><span>天光流动</span><input type="checkbox" role="switch" aria-label="天光流动" checked><i aria-hidden="true"></i></label>
        <div class="sample-actions"><button type="button" data-sample-back>返回</button><button type="button" class="neo-primary" data-sample-button aria-pressed="false">继续旅途</button></div>
        <div class="sample-file"><button type="button" data-sample-file-button>选择文件</button><output data-sample-filename>未选择文件</output><input type="file" hidden aria-label="文件选择"></div>
        <p class="sample-status" role="status">仅演示界面，不影响地图</p>`;
    card.querySelector('.reference-caption').textContent = caption;
    const dial = card.querySelector('.environment-dial');
    populateEnvironmentDial(dial, (name, prefix, value) => {
        const button = document.createElement('button'); button.type = 'button'; button.dataset.sampleDial = name;
        button.dataset.value = value; button.dataset.prefix = prefix; dial.append(button); return button;
    });
    return card;
}
export function syncReferenceSample(card, env) {
    const phase = Number.isFinite(env.dayPhase) ? env.dayPhase : ['morning', 'noon', 'evening', 'night'].indexOf(env.timeSlot) / 4;
    card.querySelector('.environment-dial').style.setProperty('--clock-angle', (phase * 360 - 90) + 'deg');
    for (const button of card.querySelectorAll('[data-sample-dial]')) button.setAttribute('aria-pressed', String(env[button.dataset.prefix === 'time' ? 'timeSlot' : button.dataset.prefix] === button.dataset.value));
}
