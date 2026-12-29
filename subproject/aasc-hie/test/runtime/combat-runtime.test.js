import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { RemoteGamepadClient } from '../../src/execution/remote-gamepad-client.js';
import { InputActionMapper } from '../../src/execution/input-action-mapper.js';
import { CombatExecutor } from '../../src/execution/combat-executor.js';
import { VisionPipeline, encodeRgbaToPng, resolveRoiRect } from '../../src/recognition/vision-pipeline.js';
import { CombatSensor } from '../../src/recognition/combat-sensor.js';
import { CombatRuntime } from '../../src/runtime/combat-runtime.js';

const loadEndfieldProfile = async () => {
  const path = fileURLToPath(new URL('../../data/combat/endfield/pc.profile.json', import.meta.url));
  return JSON.parse(await readFile(path, 'utf8'));
};

const paintRoi = (image, roi, [r, g, b, a = 255], widthFrac = 1) => {
  const rect = resolveRoiRect(roi, image);
  const fillW = Math.max(1, Math.round(rect.width * widthFrac));
  for (let y = rect.y; y < rect.y + rect.height; y += 1) {
    for (let x = rect.x; x < rect.x + fillW; x += 1) {
      const i = (y * image.width + x) * 4;
      image.data[i] = r; image.data[i + 1] = g; image.data[i + 2] = b; image.data[i + 3] = a;
    }
  }
};

const makeCombatFrame = (profile, {
  width = 320, height = 200, enemy = true, locked = true, bars = 1.5, link = false, ultSlot = -1, currentSlot = 0, ultColor = [245, 205, 40],
} = {}) => {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 28; data[i + 1] = 32; data[i + 2] = 40; data[i + 3] = 255;
  }
  const image = { width, height, data };
  const s = profile.sensors;
  if (enemy) paintRoi(image, [0.35, 0.25, 0.50, 0.27], [220, 40, 40]);
  if (locked) paintRoi(image, [0.48, 0.40, 0.52, 0.45], [245, 200, 35]);
  if (currentSlot >= 0) paintRoi(image, s.slotArrows.slots[currentSlot], [240, 240, 220]);
  if (bars >= 1) paintRoi(image, s.skillBar.segments[0], [245, 205, 50], 1);
  if (bars >= 2) paintRoi(image, s.skillBar.segments[1], [245, 205, 50], 1);
  if (bars > 1 && bars < 2) paintRoi(image, s.skillBar.segments[1], [245, 205, 50], bars - 1);
  if (link) paintRoi(image, s.linkSkill.roi, ultColor);
  if (ultSlot >= 0) paintRoi(image, s.ults[ultSlot].roi, ultColor);
  return image;
};

describe('终末地本机 PC 原生战斗闭环（离线合成帧 + Mock VirtualDesktop）', () => {
  it('CombatSensor 精确识别终末地 1.5 格技力、敌方血条、锁敌与主控槽位', async () => {
    const profile = await loadEndfieldProfile();
    const vision = new VisionPipeline();
    const sensor = new CombatSensor(vision);
    const img = makeCombatFrame(profile, { bars: 1.5, currentSlot: 2, ultSlot: 1, link: true });
    const packet = vision.normalizeFrame({ image: img, observedAt: 1000, source: 'synthetic' });
    const obs = await sensor.observe(packet, profile);
    expect(obs.enemyPresent).toBe(true);
    expect(obs.targetLocked).toBe(true);
    expect(obs.currentSlot).toBe(2);
    expect(obs.linkReady).toBe(true);
    expect(obs.ultsReady[1]).toBe(true);
    expect(obs.skillBar).toBeGreaterThanOrEqual(1.3);
    expect(obs.skillBar).toBeLessThanOrEqual(1.7);
  });

  it('通过 Mock VirtualDesktop WS 服务完成入战→连携→大招→战技→结算并强制 ReleaseAll', async () => {
    const profile = await loadEndfieldProfile();
    const settlementImg = makeCombatFrame(profile, { enemy: false, locked: false, bars: 0 });
    // 结算帧在结算 ROI 内绘制明显亮色横幅，模拟真实画面变化以穿透 ROI OCR 缓存
    paintRoi(settlementImg, [0.35, 0.16, 0.65, 0.28], [240, 235, 210]);
    const frameImgs = [
      makeCombatFrame(profile, { bars: 1.5, link: true }),
      makeCombatFrame(profile, { bars: 1.5, link: true }),
      makeCombatFrame(profile, { bars: 1.5, link: false, ultSlot: 0 }),
      makeCombatFrame(profile, { bars: 1.5, link: false, ultSlot: -1 }),
      settlementImg,
    ];
    let frameIdx = 0;
    const sentInputs = [];

    const server = new WebSocketServer({ port: 0 });
    await once(server, 'listening');
    server.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw);
        if (msg.type === 'session.authenticate') {
          socket.send(JSON.stringify({ type: 'session.ready', id: msg.id }));
        } else if (msg.type === 'desktop.snapshot') {
          const img = frameImgs[Math.min(frameIdx++, frameImgs.length - 1)];
          const png = encodeRgbaToPng(img);
          socket.send(Buffer.concat([Buffer.from([3]), png]));
          socket.send(JSON.stringify({ type: 'desktop.ready', id: msg.id, data: JSON.stringify({ width: img.width, height: img.height }) }));
        } else if (msg.type === 'input.send') {
          sentInputs.push(msg.kind === 'KeyDown' ? `KeyDown:${msg.code}` : msg.kind);
          socket.send(JSON.stringify({ type: 'input.accepted', id: msg.id }));
        }
      });
    });

    let remote;
    try {
      remote = await RemoteGamepadClient.connect({ endpoint: `ws://127.0.0.1:${server.address().port}`, token: 'test' });
      let ocrCall = 0;
      const vision = new VisionPipeline({
        frameSource: remote,
        ocrClient: {
          read: async () => {
            ocrCall += 1;
            return {
              imageWidth: 128,
              imageHeight: 46,
              // 第 1 次为战斗中背景（后续 3 帧命中缓存不再调 OCR），第 2 次为结算横幅
              boxes: ocrCall >= 2 ? [{ text: '作战成功', score: 0.99, points: [] }] : [],
            };
          },
        },
      });
      const mapper = new InputActionMapper({
        transportKind: 'windows-vd',
        transport: remote,
        inputProfile: { ...profile.inputProfile, ultHoldMs: 15, keyDownTimeMs: 10 },
      });
      const executor = new CombatExecutor({ mapper, dryRun: false, minActionIntervalMs: 0 });
      const runtime = new CombatRuntime({ vision, executor, sleep: async () => {} });

      const result = await runtime.runBattle({ ...profile, pollIntervalMs: 10 }, { timeoutMs: 10_000 });
      expect(result.status).toBe('completed');
      expect(result.settlement.text).toContain('作战成功');
      expect(result.actions.map((a) => a.action.type)).toEqual(['combat.link', 'combat.ult', 'combat.skill']);
      expect(vision.stats.ocrCalls).toBe(2);
      expect(vision.stats.ocrCacheHits).toBeGreaterThanOrEqual(2);
      expect(sentInputs.at(-1)).toBe('ReleaseAll');
    } finally {
      remote?.close();
      await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});

describe('多游戏原生战斗配置与跨端策略验证（蓝色星原/异环 ADB 触控 + 二重螺旋 PC 挂机）', () => {
  it('蓝色星原与异环通过 android-adb 触控映射运行 priority-switch 切人与技能战斗闭环', async () => {
    for (const { relPath, ultColor } of [
      { relPath: '../../data/combat/blue-star/cloud-android.profile.json', ultColor: [245, 205, 40] },
      { relPath: '../../data/combat/yihuan/cloud-android.profile.json', ultColor: [235, 65, 165] },
    ]) {
      const profile = JSON.parse(await readFile(fileURLToPath(new URL(relPath, import.meta.url)), 'utf8'));
      const settlementImg = makeCombatFrame(profile, { enemy: false, locked: false, bars: 0 });
      paintRoi(settlementImg, [0.30, 0.16, 0.70, 0.30], [240, 235, 210]);

      // 槽位 1 大招就绪且当前在槽位 0 -> 触发 priority-switch 切人，随后结算退出
      const frame1 = makeCombatFrame(profile, { enemy: true, locked: true, currentSlot: 0, ultSlot: 1, bars: 0, ultColor });
      const frame2 = makeCombatFrame(profile, { enemy: true, locked: true, currentSlot: 0, ultSlot: 1, bars: 0, ultColor });
      const frame3 = makeCombatFrame(profile, { enemy: true, locked: true, currentSlot: 1, ultSlot: 1, bars: 0, ultColor });
      const frames = [frame1, frame2, frame3, settlementImg];
      let idx = 0;
      let nowMs = 1000;
      const adbTaps = [];

      const vision = new VisionPipeline({
        now: () => nowMs,
        frameSource: {
          next: async () => ({
            image: frames[Math.min(idx++, frames.length - 1)],
            observedAt: (nowMs += 20),
            source: 'mock-adb',
          }),
        },
        ocrClient: {
          read: async () => ({
            imageWidth: 160,
            imageHeight: 56,
            boxes: idx >= frames.length ? [{ text: '挑战成功', score: 0.98, points: [] }] : [],
          }),
        },
      });
      const mockAdb = {
        tap: async (x, y) => adbTaps.push({ x, y }),
        swipe: async () => {},
      };
      const mapper = new InputActionMapper({
        transportKind: 'android-adb',
        transport: mockAdb,
        inputProfile: profile.inputProfile,
        screenSize: { width: 2220, height: 1080 },
      });
      const executor = new CombatExecutor({ mapper, dryRun: false, minActionIntervalMs: 0, now: () => nowMs });
      const runtime = new CombatRuntime({ vision, executor, now: () => nowMs, sleep: async () => { nowMs += 10; } });

      const result = await runtime.runBattle({ ...profile, pollIntervalMs: 10 }, { timeoutMs: 5000 });
      expect(result.status).toBe('completed');
      expect(result.actions.some((a) => a.action.type === 'combat.switch_char')).toBe(true);
      expect(result.actions.some((a) => a.action.type === 'combat.ult')).toBe(true);
      expect(adbTaps.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('二重螺旋 PC 配置运行 periodic-skill 定时释放技能挂机并校验全部 11 份配置文件结构合法', async () => {
    const dnaCombat = JSON.parse(await readFile(fileURLToPath(new URL('../../data/combat/dna/pc-periodic.profile.json', import.meta.url)), 'utf8'));
    const enemyImg = makeCombatFrame(dnaCombat, { enemy: true, locked: false, currentSlot: -1, bars: 0 });
    const settleImg = makeCombatFrame(dnaCombat, { enemy: false, locked: false, currentSlot: -1, bars: 0 });
    paintRoi(settleImg, [0.30, 0.16, 0.70, 0.30], [240, 235, 210]);
    const frames = [enemyImg, enemyImg, enemyImg, settleImg];
    let idx = 0;
    let nowMs = 1000;
    const dispatchedKeys = [];

    const vision = new VisionPipeline({
      now: () => nowMs,
      frameSource: {
        next: async () => ({
          image: frames[Math.min(idx++, frames.length - 1)],
          observedAt: (nowMs += 30),
          source: 'mock-vd',
        }),
      },
      ocrClient: {
        read: async () => ({
          imageWidth: 160,
          imageHeight: 56,
          boxes: idx >= frames.length ? [{ text: '委托完成', score: 0.99, points: [] }] : [],
        }),
      },
    });
    const mockRemote = {
      tap: async (vk) => dispatchedKeys.push(`tap:${vk}`),
      click: async () => dispatchedKeys.push('click'),
      releaseAll: async () => dispatchedKeys.push('ReleaseAll'),
    };
    const mapper = new InputActionMapper({
      transportKind: 'windows-vd',
      transport: mockRemote,
      inputProfile: dnaCombat.inputProfile,
    });
    const executor = new CombatExecutor({ mapper, dryRun: false, minActionIntervalMs: 0, now: () => nowMs });
    const runtime = new CombatRuntime({ vision, executor, now: () => nowMs, sleep: async () => { nowMs += 10; } });

    const result = await runtime.runBattle({ ...dnaCombat, pollIntervalMs: 10 }, { timeoutMs: 5000 });
    expect(result.status).toBe('completed');
    expect(result.actions[0].action.type).toBe('combat.skill');
    expect(dispatchedKeys.at(-1)).toBe('ReleaseAll');

    // 校验 7 份日常配置 + 4 份战斗配置全部可解析且含 UID 脱敏策略
    const allProfiles = [
      '../../data/profiles/endfield-pc-daily.profile.json',
      '../../data/profiles/cloud-blue-star-daily.profile.json',
      '../../data/profiles/cloud-huanta-daily.profile.json',
      '../../data/profiles/cloud-yihuan-daily.profile.json',
      '../../data/profiles/cloud-infinity-nikki-daily.profile.json',
      '../../data/profiles/cloud-dna-daily.profile.json',
      '../../data/profiles/netease-cloud-ad-time.profile.json',
      '../../data/combat/endfield/pc.profile.json',
      '../../data/combat/blue-star/cloud-android.profile.json',
      '../../data/combat/yihuan/cloud-android.profile.json',
      '../../data/combat/dna/pc-periodic.profile.json',
    ];
    for (const rel of allProfiles) {
      const json = JSON.parse(await readFile(fileURLToPath(new URL(rel, import.meta.url)), 'utf8'));
      expect(json.schemaVersion).toBe(1);
      expect(typeof json.id).toBe('string');
      expect(typeof json.gameId).toBe('string');
      expect(Array.isArray(json.screenshotExport?.profiles)).toBe(true);
      expect(json.screenshotExport.profiles.length).toBeGreaterThan(0);
    }
  });
});
