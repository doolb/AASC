import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AdbClient } from '../../src/execution/adb-client.js';
import { withInputMode } from '../../src/execution/input-guard.js';
import { RemoteGamepadClient } from '../../src/execution/remote-gamepad-client.js';
import { DailyJournal, ProfileRegistry, createDailyRuntime, dailyDriver, readResource, validateDailyProfile } from '../../src/index.js';
import { containsEntityName, parseLevelPair } from '../../src/runtime/entity-locator.js';

const registry = await ProfileRegistry.load();
const blue = registry.resolve({ gameId: 'blue-star' });
const cloud = registry.resolve({ gameId: 'endfield', platform: 'android-adb' });
const pc = registry.resolve({ gameId: 'endfield', platform: 'windows-vd' });
const context = (profile) => ({ date: '2026-12-29', account: 'test-account', accountVerified: true,
  stateVerified: true, gameId: profile.gameId, packageName: profile.packageName, remainingMinutes: 50 });

describe('游戏日常配置与只读隔离', () => {
  it('按平台、入口和包名取唯一配置，拒绝冲突及歧义', async () => {
    expect(() => validateDailyProfile({ ...blue, resetHour: 24 })).toThrow('invalid-profile-time');
    const policy = structuredClone(blue.screenshotExport);
    policy.sceneRegions['cloud-home'][0].width = 2;
    expect(() => validateDailyProfile({ ...blue, screenshotExport: policy })).toThrow('invalid-mask');
    expect(() => validateDailyProfile({ ...blue, shutdown: pc.shutdown })).toThrow('unsafe-cloud-exit');
    expect(registry.list()).toHaveLength(8);
    expect(() => registry.resolve({ gameId: 'endfield' })).toThrow(/ambiguous/);
    expect(() => registry.resolve({ packageName: cloud.packageName })).toThrow(/ambiguous/);
    expect(() => registry.resolve({ gameId: 'blue-star', packageName: cloud.packageName })).toThrow(/not-found/);
    expect(registry.resolve({ profileId: cloud.id })).toBe(cloud);
    expect(registry.resolve({ navigationPackage: 'netease-cloud-blue-star-daily' })).toBe(blue);
    expect(pc.shortcuts.pass).toBe('F9');
    expect(cloud.equippedTransitions.weapon.incrementOperation).toBe('weapon_level_up');
    expect(blue.packageName).toBe('com.manjuu.promilia.cloud');
    expect(blue.lists.kibo.columns).toBe(6);
    expect(blue.lists.character.scrollCalibrated).toBe(false);
    expect(new Set(Object.values(blue.details).map((d) => d.incrementOperation)).size).toBe(3);
  });

  it('禁止所有只读输入，子调用不能放宽，独立并发链不受影响', async () => {
    const runner = vi.fn(async () => ({ exitCode: 0, stdout: Buffer.from('') }));
    const adb = new AdbClient({ serial: 'fake', runner });
    const driver = dailyDriver({ adb });
    const remote = Object.create(RemoteGamepadClient.prototype);
    await Promise.all([
      withInputMode(true, () => withInputMode(false, async () => {
        for (const action of [() => adb.wakeup(), () => adb.tap(1, 1), () => adb.back(), () => adb.swipe(1, 2, 3, 4),
          () => adb.launch('test.a'), () => adb.forceStop('test.a'), () => adb.shell('rm', 'bad'),
          () => adb.shell('dumpsys', 'power; input tap 1 2')]) {
          await expect(action()).rejects.toThrow('dry-run-input-blocked');
        }
        expect(() => driver.tapPoint({ x: 1, y: 1 }, {})).toThrow('dry-run-input-blocked');
        expect(() => remote.key('KeyDown', 2)).toThrow('dry-run-input-blocked');
        await adb.screenshot();
      })),
      withInputMode(false, async () => adb.tap(22, 33)),
    ]);
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it('默认干跑连升级入口都不点，不能选择其他平台的驱动', async () => {
    const tapPoint = vi.fn();
    const runtime = await createDailyRuntime({ registry, driver: { tapPoint }, platform: 'android-adb',
      vision: { captureFresh: async () => ({ anomaly: 'none' }) } });
    expect(await runtime.incrementExecutor.execute(blue,
      { level: 20, name: '兰香子', nameMatched: true })).toMatchObject({ status: 'dry-run', reason: 'would-open-panel' });
    expect((await runtime.executeGoal({ profileId: pc.id, kind: 'claim_rewards' })).status).toBe('handoff-ai');
    expect(tapPoint).not.toHaveBeenCalled();
  });

  it('不从经验条或不完整素材推断等级和库存', () => {
    expect(containsEntityName('兰香子乙 19级', '兰香子')).toBe(false);
    expect(containsEntityName('兰香子Lv.19', '兰香子')).toBe(true);
    expect(containsEntityName('装备：来者何人 19级', '来者何人')).toBe(true);
    expect(containsEntityName('武器 兰香子(试) 19级', '兰香子(试)')).toBe(true);
    expect(parseLevelPair('Lv.19 Lv.20').current).toBeNull();
    expect(readResource('武器经验材料 21/4', '经验材料')).toBeNull();
    expect(parseLevelPair('Lv.19 40/175').current).toBe(19);
    expect(parseLevelPair('经验 40/175').current).toBeNull();
    expect(parseLevelPair('49/60 590/8580').current).toBe(49);
    expect(readResource('经验材料 8', '经验材料')).toBeNull();
    expect(readResource('经验材料 8/5 折金票 3/4', '经验材料')).toEqual({ held: 8, required: 5 });
    expect(readResource('活力需要30 持有360', '活力')).toEqual({ held: 360, required: 30 });
  });

  it('配置别名无法替换显式游戏，帧源仅在采集时调用适配器', async () => {
    const screenshot = vi.fn();
    const runtime = await createDailyRuntime({ registry, adb: { screenshot }, profiles: { dna: blue } });
    expect(screenshot).not.toHaveBeenCalled();
    expect((await runtime.executeGoal({ kind: 'claim_rewards', gameId: 'dna' })).reason).toBe('profile-selector-conflict');
    expect(screenshot).not.toHaveBeenCalled();
    await runtime.sessionGuard.vision.frameSource.next();
    expect(screenshot).toHaveBeenCalledOnce();
  });

  it('同账号跨平台互斥、跨重启保留，日期与账号隔离，磁盘无明文', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hie-reserve-'));
    try {
      let now = Date.parse('2026-12-29T15:59:00Z');
      const journal = new DailyJournal({ root, now: () => now });
      const second = new DailyJournal({ root, now: () => now });
      const token = journal.ticket(pc, context(pc), 'craft', '芽针粉末');
      expect(second.ticket(cloud, context(cloud), 'craft', '芽针粉末')).toEqual(token);
      const results = await Promise.all([journal.reserve(token, { stock: 1 }), second.reserve(token, { stock: 1 })]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect((await second.lookup(token)).status).toBe('pending');
      expect(journal.ticket(pc, { ...context(pc), account: 'other' }, 'craft', '芽针粉末')).not.toEqual(token);
      expect(await readFile(join(root, (await readdir(root))[0]), 'utf8')).not.toContain('test-account');
      now += 120000;
      expect(() => journal.ticket(pc, context(pc), 'craft', '芽针粉末')).toThrow('date-unverified');
      expect(journal.ticket(pc, { ...context(pc), date: '2026-12-30' }, 'craft', '芽针粉末')).not.toEqual(token);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('米娅同一余额在补充时刻前不重复，跨过时刻才允许由新预览核对', async () => {
    const p = registry.resolve({ gameId: 'huanta' });
    const hours = p.increments.mia_kitchen.refillHours;
    const root = await mkdtemp(join(tmpdir(), 'hie-tasting-'));
    try {
      let now = Date.parse('2026-12-29T03:55:00Z');
      const journal = new DailyJournal({ root, now: () => now });
      const ticket = journal.ticket(p, context(p), 'mia_kitchen', 'mia_kitchen');
      const state = await journal.reserve(ticket, { remaining: 1 });
      await journal.finish(ticket, state, 'completed');
      expect((await journal.tastingSlot(ticket, p, { remaining: 1 }, hours)).ticket).toEqual(ticket);
      now += 6 * 60_000;
      expect((await journal.tastingSlot(ticket, p, { remaining: 1 }, hours)).ticket).not.toEqual(ticket);
      expect((await journal.tastingSlot(ticket, p, { remaining: 2 }, hours)).ticket).toEqual(ticket);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
