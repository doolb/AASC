// 牧场启动页的 Canvas 2D 播放器。仅解析这份 Spine 4.2 资源使用的单页图集、
// 普通父子骨骼、区域附件和 idle 时间线。动作及绘制次序全部来自文件。
const ASSET = './assets/startup/pasture-v1';
const PAGE = 'pasture-v1.webp';
const REQUIRED_SLOTS = ['meadow', 'head', 'expression', 'wave-hand', 'lamb-front-face', 'sails'];

function check(ok, part) {
    if (!ok) throw new Error('牧场启动动画资源无效：' + part);
}

function readAtlas(text, width, height) {
    const [page, ...lines] = text.trim().split(/\r?\n/).map(line => line.trim());
    const regions = new Map();
    let name, sized = false;
    check(page === PAGE, '图集页');
    for (const line of lines) {
        const colon = line.indexOf(':');
        if (colon < 0) {
            check(sized && line && !name && !regions.has(line), '区域名');
            name = line;
            continue;
        }
        const field = line.slice(0, colon);
        const numbers = line.slice(colon + 1).split(',').map(Number);
        if (field === 'size') {
            sized = numbers[0] === width && numbers[1] === height;
            continue;
        }
        if (field === 'filter' || field === 'pma') continue;
        const [x, y, w, h] = numbers;
        check(name && field === 'bounds' && numbers.length === 4 && numbers.every(Number.isInteger) &&
            x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height, '区域 ' + name);
        regions.set(name, { x, y, w, h });
        name = null;
    }
    check(!name && sized && regions.size, '图集');
    return regions;
}

// Spine 曲线控制点使用绝对秒数和关键帧数值。加载时将每段三次贝塞尔
// 离散为十段直线，播放时只需查找相邻采样点，不在每帧创建曲线对象。
function cubic(a, b, c, d, t) {
    const u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
}

function channel(keys, axis, initial = 0) {
    if (!keys) return () => initial;
    const times = [], values = [], offset = axis === 'y' ? 4 : 0;
    for (const [i, key] of keys.entries()) {
        const time = key.time ?? 0, value = key[axis] ?? initial;
        check(Number.isFinite(time) && time >= 0 && Number.isFinite(value) && (!i || time > times.at(-1)), '关键帧');
        times.push(time);
        values.push(value);
        const next = keys[i + 1];
        if (!next || !key.curve) continue;
        const [x1, y1, x2, y2] = key.curve.slice(offset, offset + 4);
        check([x1, y1, x2, y2].every(Number.isFinite) && time <= x1 && x1 <= x2 && x2 <= next.time, '曲线');
        for (let step = 1; step < 10; step++) {
            times.push(cubic(time, x1, x2, next.time, step / 10));
            values.push(cubic(value, y1, y2, next[axis] ?? initial, step / 10));
        }
    }
    check(times.length, '空时间线');
    return time => {
        if (time < times[0]) return initial;
        let lo = 0, hi = times.length;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (times[mid] <= time) lo = mid;
            else hi = mid;
        }
        if (hi === times.length) return values[lo];
        const t = (time - times[lo]) / (times[hi] - times[lo]);
        return values[lo] + (values[hi] - values[lo]) * t;
    };
}

function createBone(setup, parent, timelines = {}) {
    const x = channel(timelines.translate, 'x'), y = channel(timelines.translate, 'y');
    const angle = channel(timelines.rotate, 'value');
    const sx = channel(timelines.scale, 'x', 1), sy = channel(timelines.scale, 'y', 1);
    return {
        update(time) {
            // 在 Spine 的 Y 向上坐标系内按父子顺序合成，保留非均匀缩放对后代的影响。
            const r = ((setup.rotation ?? 0) + angle(time)) * Math.PI / 180;
            const cos = Math.cos(r), sin = Math.sin(r);
            const u = (setup.x ?? 0) + x(time), v = (setup.y ?? 0) + y(time);
            const scaleX = (setup.scaleX ?? 1) * sx(time), scaleY = (setup.scaleY ?? 1) * sy(time);
            this.a = (parent.a * cos + parent.b * sin) * scaleX;
            this.b = (parent.b * cos - parent.a * sin) * scaleY;
            this.c = (parent.c * cos + parent.d * sin) * scaleX;
            this.d = (parent.d * cos - parent.c * sin) * scaleY;
            this.x = parent.x + parent.a * u + parent.b * v;
            this.y = parent.y + parent.c * u + parent.d * v;
        }
    };
}

export function createPastureScene(data, atlas, texture) {
    const { width, height, spine } = data.skeleton;
    check(spine.startsWith('4.2.') && width === 1344 && height === 756, '骨架版本或画幅');
    const regions = readAtlas(atlas, texture.naturalWidth, texture.naturalHeight);
    const { bones: tracks, slots: changes } = data.animations.idle;
    const skin = data.skins.find(item => item.name === 'default').attachments;
    const bones = new Map(), origin = { x: 0, y: 0, a: 1, b: 0, c: 0, d: 1 };
    const duration = Math.max(...Object.values(tracks).flatMap(track =>
        Object.values(track).map(keys => keys.at(-1).time)));
    check(Number.isFinite(duration) && duration > 0, '循环时长');
    for (const setup of data.bones) {
        const parent = setup.name === 'root' ? origin : bones.get(setup.parent);
        const valid = ['x', 'y', 'rotation', 'scaleX', 'scaleY'].every(key =>
            setup[key] === undefined || Number.isFinite(setup[key]));
        check(parent && valid && !bones.has(setup.name), '骨骼 ' + setup.name);
        const bone = createBone(setup, parent, tracks[setup.name]);
        // 腰部骨骼下含衣裙、头发、表情和双臂。靴子直接挂在 girl 上，不进入半身像。
        bone.upperBody = setup.name === 'waist' || parent.upperBody === true;
        bones.set(setup.name, bone);
    }
    check(Object.keys(tracks).every(name => bones.has(name)), '骨骼时间线');
    const slots = data.slots.map(slot => {
        const bone = bones.get(slot.bone);
        check(bone, '插槽 ' + slot.name);
        const attachments = new Map();
        for (const [name, item] of Object.entries(skin[slot.name])) {
            const region = regions.get(item.path ?? name);
            check(region && item.width === region.w && item.height === region.h &&
                Number.isFinite(item.x) && Number.isFinite(item.y), '附件 ' + name);
            attachments.set(name, { ...region, left: item.x - region.w / 2, top: -item.y - region.h / 2 });
        }
        const keys = changes[slot.name]?.attachment ?? [];
        check(attachments.has(slot.attachment) && keys.every((key, i) => attachments.has(key.name) &&
            Number.isFinite(key.time) && key.time >= 0 && key.time <= duration &&
            (!i || key.time > keys[i - 1].time)), '换图 ' + slot.name);
        return { bone, attachments, keys, initial: slot.attachment };
    });
    const names = new Set(data.slots.map(slot => slot.name));
    check(names.size === slots.length && data.slots[0]?.name === 'meadow' &&
        [...REQUIRED_SLOTS, ...Object.keys(changes)].every(name => names.has(name)), '缺少角色或场景');
    const upperBody = slots.filter(slot => slot.bone.upperBody);
    function drawParts(context, seconds, parts, left, top) {
        const time = seconds % duration;
        for (const bone of bones.values()) bone.update(time);
        for (const { bone, attachments, keys, initial } of parts) {
            let active = initial;
            for (const key of keys) {
                if (key.time > time) break;
                active = key.name;
            }
            const region = attachments.get(active);
            // 先按 Spine 的父子关系求世界坐标，再平移画框，保留原图的插槽遮挡次序。
            context.setTransform(bone.a, -bone.c, -bone.b, bone.d, bone.x - left, height - bone.y - top);
            context.drawImage(texture, region.x, region.y, region.w, region.h,
                region.left, region.top, region.w, region.h);
        }
    }
    return {
        width, height, duration,
        draw(context, seconds) { drawParts(context, seconds, slots, 0, 0); },
        portrait: {
            // 牧场原画中从发梢到腰带的范围，给挥手和头发摆动留出余量。
            width: 316, height: 304,
            draw(context, seconds) {
                context.resetTransform();
                context.clearRect(0, 0, this.width, this.height);
                drawParts(context, seconds, upperBody, 486, 94);
            }
        }
    };
}

export async function loadPastureScene() {
    const texture = new Image();
    texture.src = new URL(ASSET + '.webp', import.meta.url).href;
    async function read(extension) {
        const response = await fetch(new URL(ASSET + extension, import.meta.url));
        check(response.ok, extension);
        return response.text();
    }
    const [json, atlas] = await Promise.all([read('.json'), read('.atlas'), texture.decode()]);
    return createPastureScene(JSON.parse(json), atlas, texture);
}
