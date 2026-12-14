import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createSession, SAVE_KEY } from '../minigame/pig-game/session.mjs';
import { createRewardedAds } from '../minigame/pig-game/ads.mjs';
import { verifyPlan } from '../web/pig-level/engine.mjs';

const level = JSON.parse(await fs.readFile(new URL('../web/pig-level/level-1.json', import.meta.url)));
level.intro = [];
const trap = { id: 2, columns: 6, rows: 2, pigs: [{ id: 1, x: 0, y: 0, length: 2, direction: 'east', kind: 'normal' }, { id: 2, x: 4, y: 0, length: 2, direction: 'west', kind: 'normal' }], steps: [], intro: [] };
const memory = () => { const map = new Map(); return { get: key => map.get(key), set: (key, value) => map.set(key, value) }; };
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const disabled = { available: () => false, watch: async () => ({ completed: false }) };
function fixture(options = {}) {
    const storage = options.storage || memory();
    const session = createSession({ levels: options.levels || [level, trap], storage, ads: options.ads || disabled, answerEnabled: options.answerEnabled ?? true, transitionLevel: options.transitionLevel });
    session.start(); return { session, storage };
}

test('上架版禁用答案和广告，并保留已有解锁记录', async () => {
    const storage = memory();
    const original = fixture({ storage, ads: { available: () => true, watch: async () => ({ completed: true }) } }).session;
    assert.equal(await original.requestAnswer(), true);
    const saved = JSON.parse(storage.get(SAVE_KEY)).unlocks;
    let calls = 0;
    const session = fixture({ storage, answerEnabled: false, ads: { available: () => { calls++; return true; }, watch: async () => { calls++; } } }).session;
    assert.equal(await session.requestAnswer(), false);
    assert.equal(session.openAnswer(), false);
    session.save();
    assert.equal(calls, 0);
    assert.deepEqual(JSON.parse(storage.get(SAVE_KEY)).unlocks, saved);
});

test('新版 108 关参考步骤全部校验，缺答案关卡单独标记', async () => {
    const dir = new URL('../web/pig-level/', import.meta.url), files = (await fs.readdir(dir)).filter(name => /^level-\d+\.json$/.test(name));
    assert.equal(files.length, 108);
    const missing = [];
    for (const file of files) { const data = JSON.parse(await fs.readFile(new URL(file, dir))); assert.equal(verifyPlan(data), true); if (!data.steps.length) missing.push(data.id); }
    assert.deepEqual(missing, [118]);
});
test('启动自动第一关；有效移动后重新进入恢复棋盘和最后一步', async () => {
    const { session, storage } = fixture(); assert.equal(session.get().overlay, null);
    assert.equal(session.move(1), true); const expected = structuredClone(session.get().state);
    const resumed = fixture({ storage }).session; assert.deepEqual(resumed.get().state, expected); assert.equal(resumed.get().steps, 1);
});
test('坏存档、布局变化和超长存档安全退回第一关', () => {
    for (const raw of ['not-json', 'x'.repeat(512001), JSON.stringify({ version: 1, levelId: 400, checkpoint: {} })]) {
        const storage = memory(); storage.set(SAVE_KEY, raw); const { session } = fixture({ storage }); assert.equal(session.get().level.id, 1); assert.equal(session.get().steps, 0);
    }
    const { session, storage } = fixture(); session.move(1);
    const revised = structuredClone(level); revised.columns++;
    const resumed = fixture({ storage, levels: [revised, trap] }).session;
    assert.equal(resumed.get().steps, 0); assert.equal(resumed.get().state.pigs.filter(p => p.gone).length, 0);
});
test('卡死一次免费回退，普通动作不能撤销，重开恢复次数', async () => {
    const { session } = fixture(); session.changeLevel(2); await settle();
    assert.equal(session.recover(), false); session.move(1); await settle();
    assert.equal(session.get().overlay, 'stuck'); assert.equal(session.get().canRecover, true); assert.equal(session.recover(), true);
    await settle(); assert.equal(session.get().undoUsed, true); session.move(2); await settle();
    assert.equal(session.get().overlay, 'stuck'); assert.equal(session.recover(), false);
    session.restart(); await settle(); assert.equal(session.get().undoUsed, false); session.move(1); await settle(); assert.equal(session.recover(), true);
});
test('退出重新进入恢复一次回退；单纯后台返回不刷新已用次数', async () => {
    const { session, storage } = fixture(); session.changeLevel(2); await settle(); session.move(1); await settle(); session.recover(); await settle();
    session.setPaused('background', true); session.setPaused('background', false); assert.equal(session.get().undoUsed, true);
    session.move(2); await settle(); const resumed = fixture({ storage }).session; await settle(); assert.equal(resumed.get().canRecover, true); assert.equal(resumed.recover(), true);
});
test('15 秒才提示直接离场；暂停和后台不累计', async () => {
    const { session } = fixture(); await settle(); session.tick(1000); session.pause(); for (let i = 0; i < 20; i++) session.tick(1000);
    assert.equal(session.get().hint, null); session.close(); for (let i = 0; i < 14; i++) session.tick(1000); session.tick(999); assert.equal(session.get().hint, null);
    session.tick(1); assert.equal(session.get().hint, 1);
    session.touchInput(); assert.equal(session.get().hint, null); session.tick(1000); assert.equal(session.get().hint, null);
});
test('缺广告位或无答案不能解锁，也不会调用广告', async () => {
    let calls = 0; const { session } = fixture({ ads: { available: () => false, watch: async () => { calls++; } } });
    assert.equal(await session.requestAnswer(), false); assert.equal(session.get().answerUnlocked, false); assert.equal(calls, 0);
    session.changeLevel(2); await session.requestAnswer(); assert.equal(calls, 0);
});
test('广告中断、失败均不解锁', async () => {
    for (const outcome of [{ completed: false, reason: 'interrupted' }, { completed: false, reason: 'error' }]) {
        const { session } = fixture({ ads: { available: () => true, watch: async () => outcome } });
        assert.equal(await session.requestAnswer(), false); assert.equal(session.get().answerUnlocked, false); assert.equal(session.get().pending, false);
    }
});
test('广告完整观看解锁并持久化，逐步答案不改变当前挑战', async () => {
    let calls = 0; const { session, storage } = fixture({ ads: { available: () => true, watch: async () => { calls++; return { completed: true }; } } });
    session.move(1); const current = structuredClone(session.get().state);
    assert.equal(await session.requestAnswer(), true); assert.equal(session.get().overlay, 'answer');
    for (let i = 0; i < level.steps.length; i++) session.answerStep(1);
    assert.ok(session.get().displayState.pigs.every(item => item.gone)); assert.deepEqual(session.get().state, current);
    session.answerStep(-1); session.close(); assert.deepEqual(session.get().state, current); assert.equal(session.get().steps, 1);
    session.restart(); await session.requestAnswer(); assert.equal(calls, 1);
    const resumed = fixture({ storage }).session; assert.equal(resumed.get().answerUnlocked, true); assert.equal(resumed.openAnswer(), true);
});
test('广告期间禁止切关与重开，重复点击不会多请求', async () => {
    let complete, calls = 0; const { session } = fixture({ ads: { available: () => true, watch: () => { calls++; return new Promise(resolve => { complete = resolve; }); } } });
    const waiting = session.requestAnswer(); assert.equal(await session.requestAnswer(), false); assert.equal(session.changeLevel(2), false); assert.equal(session.restart(), false);
    complete({ completed: true }); await waiting; assert.equal(calls, 1); assert.equal(session.get().answerUnlocked, true);
});
test('计时炸弹在暂停、后台与答案期间冻结；重开重置倒计时', async () => {
    const bomb = { id: 3, columns: 3, rows: 2, pigs: [{ id: 1, x: 0, y: 0, length: 2, kind: 'timer_bomb', timerSeconds: 20, direction: 'east' }], steps: [], intro: [] };
    const { session } = fixture({ levels: [bomb] }); await settle(); session.tick(1000); assert.equal(session.get().state.pigs[0].timerSeconds, 19);
    session.pause(); session.tick(1000); assert.equal(session.get().state.pigs[0].timerSeconds, 19); session.close();
    session.setPaused('background', true); session.tick(1000); assert.equal(session.get().state.pigs[0].timerSeconds, 19);
    session.setPaused('background', false); session.restart(); assert.equal(session.get().state.pigs[0].timerSeconds, 20);
});
function fakeAd() {
    let close, error, destroyed = 0, shows = 0;
    const instance = { onClose(fn) { close = fn; }, offClose() {}, onError(fn) { error = fn; }, offError() {}, destroy() { destroyed++; }, show: async () => { shows++; }, load: async () => {} };
    return { instance, close: result => close(result), error: () => error(), stats: () => ({ destroyed, shows }) };
}
test('真实广告适配器只接受 isEnded=true，重复回调只结算一次', async () => {
    const fake = fakeAd(), ads = createRewardedAds({ wx: { createRewardedVideoAd: () => fake.instance }, adUnitId: 'adunit-test' });
    const first = ads.watch(); assert.equal(ads.watch(), first); fake.close({ isEnded: true }); fake.close({ isEnded: false });
    assert.deepEqual(await first, { completed: true, reason: 'completed' }); assert.equal(fake.stats().destroyed, 1);
});
test('空关闭回调、中断及异常都不是广告观看成功', async () => {
    for (const result of [undefined, {}, { isEnded: false }]) {
        const fake = fakeAd(), ads = createRewardedAds({ wx: { createRewardedVideoAd: () => fake.instance }, adUnitId: 'adunit-test' });
        const promise = ads.watch(); fake.close(result); assert.equal((await promise).completed, false);
    }
    const fake = fakeAd(), ads = createRewardedAds({ wx: { createRewardedVideoAd: () => fake.instance }, adUnitId: 'adunit-test' });
    const promise = ads.watch(); fake.error(); assert.equal((await promise).completed, false);
});
test('销毁广告取消待处理请求；展示失败最多重新加载一次', async () => {
    const fake = fakeAd(), ads = createRewardedAds({ wx: { createRewardedVideoAd: () => fake.instance }, adUnitId: 'adunit-test' });
    const pending = ads.watch(); ads.dispose(); assert.equal((await pending).reason, 'cancelled');
    let calls = 0, loads = 0; const other = fakeAd(); other.instance.show = async () => { calls++; throw new Error('离线'); }; other.instance.load = async () => { loads++; };
    const retry = createRewardedAds({ wx: { createRewardedVideoAd: () => other.instance }, adUnitId: 'adunit-test' });
    assert.equal((await retry.watch()).reason, 'error'); assert.equal(calls, 2); assert.equal(loads, 1);
});
test('宿主广告清理抛错仍结算，不会永久停在广告暂停', async () => {
    const fake = fakeAd(); fake.instance.destroy = () => { throw new Error('宿主已释放'); };
    const ads = createRewardedAds({ wx: { createRewardedVideoAd: () => fake.instance }, adUnitId: 'adunit-test' });
    const pending = ads.watch(); fake.close({ isEnded: true }); assert.equal((await pending).completed, true);
});

function transitionFixture(options = {}) {
    const requests = [];
    const result = fixture({ ...options, transitionLevel: (next, context) => new Promise((resolve, reject) => requests.push({ next, ...context, resolve, reject })) });
    return { ...result, requests };
}
test('切关交换点之前不写目标存档，过渡冻结炸弹和冲突操作，入场后才显示介绍', async () => {
    const bomb = { id: 3, columns: 3, rows: 2, pigs: [{ id: 1, x: 0, y: 0, length: 2, kind: 'timer_bomb', timerSeconds: 20, direction: 'east' }], steps: [], intro: [{ key: 'bomb', title: '新机关', text: '计时炸弹', once: true }] };
    const { session, storage, requests } = transitionFixture({ levels: [level, bomb] });
    assert.equal(session.changeLevel(3), true); assert.equal(session.get().transitioning, true);
    assert.equal(JSON.parse(storage.get(SAVE_KEY)).levelId, 1); assert.equal(session.get().level.id, 1);
    assert.equal(session.move(1), false); assert.equal(await session.requestAnswer(), false);
    session.pause(); session.panel('environment'); assert.equal(session.get().overlay, null);
    requests[0].onSwap(); assert.equal(session.get().level.id, 3); assert.equal(Boolean(session.get().intro), false);
    for (let i = 0; i < 20; i++) session.tick(1000);
    assert.equal(session.get().state.pigs[0].timerSeconds, 20); assert.equal(session.get().hint, null);
    requests[0].resolve(); await settle(); assert.equal(session.get().transitioning, false); assert.equal(session.get().intro[0].key, 'bomb');
    session.close(); session.tick(1000); assert.equal(session.get().state.pigs[0].timerSeconds, 19);
});
test('快速切关仅最新请求可提交与解除暂停，旧完成不会触发介绍', async () => {
    const third = { ...structuredClone(level), id: 3 };
    const { session, requests } = transitionFixture({ levels: [level, trap, third] });
    session.changeLevel(2); session.changeLevel(3); assert.equal(requests[0].signal.aborted, true);
    requests[0].onSwap(); requests[0].resolve(); await settle();
    assert.equal(session.get().level.id, 1); assert.equal(session.get().transitioning, true);
    requests[1].onSwap(); requests[1].resolve(); await settle();
    assert.equal(session.get().level.id, 3); assert.equal(session.get().paused, false);
});
test('切关失败保留旧棋盘，重开及销毁会取消未提交目标', async () => {
    const { session, requests, storage } = transitionFixture(); session.move(1);
    const committed = structuredClone(session.get().state);
    session.changeLevel(2); requests[0].reject(new Error('资源准备失败')); await settle();
    assert.deepEqual(session.get().state, committed); assert.equal(session.get().paused, false); assert.equal(session.get().level.id, 1);
    session.changeLevel(2); session.restart(); assert.equal(requests[1].signal.aborted, true);
    requests[1].onSwap(); requests[1].resolve(); await settle(); assert.equal(session.get().level.id, 1); assert.equal(session.get().steps, 0);
    session.changeLevel(2); session.dispose(); assert.equal(requests[2].signal.aborted, true);
    requests[2].onSwap(); requests[2].resolve(); await settle(); assert.equal(JSON.parse(storage.get(SAVE_KEY)).levelId, 1);
});
