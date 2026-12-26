'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

function readPasture() {
    const path = join(__dirname, '../web/pig-level/assets/startup/pasture-v1');
    const atlas = readFileSync(path + '.atlas', 'utf8');
    const data = JSON.parse(readFileSync(path + '.json', 'utf8'));
    // 含透明通道的图集是扩展 WebP，画幅按减一后的 24 位小端整数记录。
    const image = readFileSync(path + '.webp');
    assert.equal(image.toString('ascii', 8, 16), 'WEBPVP8X');
    const texture = { naturalWidth: image.readUIntLE(24, 3) + 1, naturalHeight: image.readUIntLE(27, 3) + 1 };
    return { data, atlas, texture };
}

test('启动 Spine 原画坐标、父子运动、换眼、固定轮轴和完整循环', async () => {
    const { createPastureScene } = await import('../web/pig-level/startup-spine.mjs');
    const { data, atlas, texture } = readPasture();
    const scene = createPastureScene(data, atlas, texture);
    assert.deepEqual([scene.width, scene.height, scene.duration], [1344, 756, 12]);
    const names = new Map([...atlas.matchAll(/([\w-]+)\n\s+bounds: (\d+), (\d+), (\d+), (\d+)/g)]
        .map(([, name, ...bounds]) => [bounds.join(), name]));
    // 记录真实绘制指令，防止退化成整幅图平移或只切换两张立绘。
    function pose(time, target = scene) {
        const parts = {}, cleared = [];
        let matrix;
        target.draw({
            resetTransform() { cleared.push('reset'); },
            clearRect(...values) { cleared.push(...values); },
            setTransform(...values) { matrix = values; },
            drawImage(page, u, v, w, h, x, y) {
                assert.equal(page, texture);
                const name = names.get([u, v, w, h].join());
                assert.ok(name && !parts[name] && matrix.every(Number.isFinite));
                parts[name] = { matrix, x, y };
            }
        }, time);
        if (target === scene.portrait) assert.deepEqual(cleared, ['reset', 0, 0, target.width, target.height]);
        return parts;
    }
    const rest = pose(0), wave = pose(0.57), smile = pose(1.98), grazing = pose(2.2);
    assert.deepEqual(pose(scene.duration), rest);
    assert.equal(Object.keys(rest)[0], 'meadow');
    assert.ok(rest['eyes-open'] && !rest['eyes-smile'] && smile['eyes-smile'] && !smile['eyes-open']);
    assert.deepEqual(wave.boots, rest.boots);
    assert.deepEqual(wave.meadow, rest.meadow);
    assert.deepEqual(wave.hub, rest.hub);
    for (const part of ['head', 'bodice', 'skirt', 'wave-forearm', 'wave-hand', 'hair-l', 'hair-r']) {
        assert.notDeepEqual(wave[part], rest[part], part);
    }
    assert.ok(wave['wave-hand'].matrix[4] < rest['wave-hand'].matrix[4] - 4);
    // 半身像只画腰部往上的插槽，和同一时刻的完整人物使用相同的挥手、眨眼和遮挡关系。
    const portrait = pose(0, scene.portrait);
    assert.deepEqual(Object.keys(portrait), Object.keys(rest).slice(Object.keys(rest).indexOf('boots') + 1));
    assert.deepEqual(pose(scene.duration, scene.portrait), portrait);
    assert.ok(pose(1.98, scene.portrait)['eyes-smile']);
    const gesture = pose(0.57, scene.portrait);
    assert.notDeepEqual(gesture['wave-hand'], portrait['wave-hand']);
    for (const [name, part] of Object.entries(gesture)) {
        const [a, b, c, d, x, y] = wave[name].matrix;
        assert.deepEqual(part.matrix, [a, b, c, d, x - 486, y - 94]);
    }
    assert.notEqual(grazing['lamb-front-face'].matrix[1], grazing['lamb-back-face'].matrix[1]);
    assert.ok(Math.abs(grazing['pasture-west-head'].matrix[1]) > 0.25);
    // 分别记录六只羊的朝向。每只至少动过一次，且不能复用同步的点头姿势。
    const flock = ['lamb-front-face', 'lamb-back-face', 'pasture-west-head', 'pasture-east-head',
        'hill-west-head', 'hill-east-head'];
    const angles = flock.map(() => []);
    for (let step = 0; step < 360; step++) {
        const parts = pose(step / 30);
        flock.forEach((name, i) => angles[i].push(parts[name].matrix[1]));
        const [a, b, , , x, y] = parts.sails.matrix, angle = step * Math.PI / 180;
        assert.ok(Math.abs(a - Math.cos(angle)) < 1e-6 && Math.abs(b - Math.sin(angle)) < 1e-6);
        assert.deepEqual([x, y], rest.hub.matrix.slice(4));
        assert.deepEqual(parts.boots, rest.boots);
    }
    angles.forEach((track, i) => assert.ok(Math.max(...track) - Math.min(...track) > 0.05, flock[i]));
    assert.equal(new Set(angles.map(track => track.join(','))).size, flock.length);
});

test('拒绝损坏的 Spine 骨架、关键帧、图集和换图引用', async () => {
    const { createPastureScene } = await import('../web/pig-level/startup-spine.mjs');
    const { data, atlas, texture } = readPasture();
    const load = (rig, page = atlas) => createPastureScene(rig, page, texture);
    assert.throws(() => load(data, atlas.replace('1344, 756', '9000, 756')), /区域/);
    assert.throws(() => load(data, atlas.replace('pasture-v1.webp', 'missing.png')), /图集页/);
    const badParent = structuredClone(data);
    badParent.bones.find(bone => bone.name === 'wave-wrist').parent = 'missing';
    assert.throws(() => load(badParent), /骨骼/);
    const badPivot = structuredClone(data);
    badPivot.bones.find(bone => bone.name === 'windmill').x = '偏移错误';
    assert.throws(() => load(badPivot), /骨骼/);
    const badKey = structuredClone(data);
    badKey.animations.idle.bones.rotor.rotate[1].time = -1;
    assert.throws(() => load(badKey), /关键帧/);
    const badSlot = structuredClone(data);
    badSlot.animations.idle.slots.expression.attachment[1].name = 'missing';
    assert.throws(() => load(badSlot), /换图/);
    const badBlink = structuredClone(data);
    badBlink.animations.idle.slots.expression.attachment[1].time = -1;
    assert.throws(() => load(badBlink), /换图/);
});

test('两套全部关卡逐步存档恢复与规则状态一致', async () => {
    const { createState, movePig } = await import('../web/pig-level/engine.mjs');
    const { makeCheckpoint, parseCheckpoint, restoreCheckpoint } = await import('../web/pig-level/progress.mjs');
    let count = 0;
    for (const campaign of ['original', 'variant']) {
        const directory = join(__dirname, '../web/pig-level', campaign === 'original' ? 'original' : '');
        for (const name of readdirSync(directory).filter(name => /^level-\d+\.json$/.test(name))) {
            const level = JSON.parse(readFileSync(join(directory, name)));
            let state = createState(level), cursor = 0;
            function roundTrip() {
                const saved = parseCheckpoint(JSON.stringify(makeCheckpoint({ level, state, cursor, campaign, customLevel: false })), [String(level.id)]);
                assert.deepEqual(restoreCheckpoint(level, saved, campaign, false), { state, cursor }, `${campaign}/${name}/${cursor}`);
            }
            roundTrip();
            for (const step of level.steps) {
                const result = movePig(level, state, step.id);
                assert.ok(result.ok); state = result.state; cursor++; roundTrip();
            }
            count++;
        }
    }
    assert.equal(count, 216);
});

test('拒绝损坏、过期布局、非法机关与占格；不同目标不套用存档', async () => {
    const { createState } = await import('../web/pig-level/engine.mjs');
    const { makeCheckpoint, parseCheckpoint, restoreCheckpoint, MAX_PROGRESS_LENGTH } = await import('../web/pig-level/progress.mjs');
    const level = JSON.parse(readFileSync(join(__dirname, '../web/pig-level/level-2.json')));
    const saved = makeCheckpoint({ level, state: createState(level), cursor: 0, campaign: 'variant', customLevel: false });
    const restore = value => restoreCheckpoint(level, value, 'variant', false);
    for (const raw of ['{', '{}', 'x'.repeat(MAX_PROGRESS_LENGTH + 1)]) assert.throws(() => parseCheckpoint(raw, ['2']));
    assert.equal(restoreCheckpoint(level, saved, 'original', false), null);
    assert.throws(() => restore({ ...saved, identity: 'old' }));
    assert.throws(() => restore({ ...saved, cursor: -1 }));
    assert.throws(() => restore({ ...saved, pigs: saved.pigs.slice(1) }));
    const overlap = structuredClone(saved); overlap.pigs[1][1] = overlap.pigs[0][1]; overlap.pigs[1][2] = overlap.pigs[0][2];
    assert.throws(() => restore(overlap));
    for (const kind of ['bomb', 'timer_bomb']) {
        const map = { id: 0, columns: 4, rows: 4, pigs: [{ id: 1, x: 0, y: 0, direction: 'west', length: 2, kind, bombCount: 3, timerSeconds: 30 }], ducks: [], steps: [] };
        const state = createState(map);
        const field = kind === 'bomb' ? 'bombCount' : 'timerSeconds';
        state.pigs[0][field] = 0; state.failed = true;
        const checkpoint = makeCheckpoint({ level: map, state, cursor: null, campaign: 'variant', customLevel: true });
        assert.deepEqual(restoreCheckpoint(map, checkpoint, 'variant', true).state, state);
        const broken = structuredClone(checkpoint); broken.pigs[0][kind === 'bomb' ? 4 : 5] = 9999;
        assert.throws(() => restoreCheckpoint(map, broken, 'variant', true));
    }
});
