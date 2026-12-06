import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameNavAgent, runGameNavLoop, gameNavGapFingerprint } from '../src/game-nav-host.js';

test('通用游戏导航宿主：中层可直接推进至完成，不调用高层模型', async () => {
  let step = 0;
  const actions = [];
  let highLevelCalled = 0;

  const agent = createGameNavAgent(null, {
    frameSource: { next: async () => ({ buffer: Buffer.from(`frame-${step}`), width: 1080, height: 1920 }) },
    ocrClient: { read: async () => ({ boxes: [{ text: step === 0 ? '开始游戏' : '主界面', score: 0.99 }], imageWidth: 1080, imageHeight: 1920 }) },
    yoloDetector: { detect: async () => [] },
    executor: { execute: async (act) => { actions.push(act); step += 1; return { ok: true }; } },
    planner: async (obs) => {
      if (obs.ocr.boxes[0]?.text === '开始游戏') return { pageId: 'start', action: { action: 'tap', x: 540, y: 1200 } };
      return { pageId: 'home', completed: true };
    },
  });
  agent.chat = async () => { highLevelCalled += 1; return { text: 'should-not-call', results: [] }; };

  const res = await runGameNavLoop(agent, { maxRounds: 5 });
  assert.equal(res.status, 'completed');
  assert.equal(actions.length, 1);
  assert.equal(highLevelCalled, 0);
});

test('通用游戏导航宿主：中层缺口按指纹去重且 planOnly 禁止执行点击', async () => {
  let chatCalls = 0;
  const agent = createGameNavAgent(null, {
    allowExecution: false,
    frameSource: { next: async () => ({ buffer: Buffer.from('same-frame'), width: 1080, height: 1920 }) },
    ocrClient: { read: async () => ({ boxes: [{ text: '未知弹窗', score: 0.95 }], imageWidth: 1080, imageHeight: 1920 }) },
    yoloDetector: { detect: async () => [{ label: 'rock', confidence: 0.9, bbox: [400, 1200, 200, 600] }] },
  });
  agent.chat = async () => {
    chatCalls += 1;
    return { text: '收到', results: [{ role: '游戏', result: { observed: true } }] };
  };

  // plan-only 禁止真实 tap
  await assert.rejects(() => agent.tool.execute({ action: 'tap', point: [100, 200] }), /plan-only/);

  // 相同画面缺口第二轮应触发去重停止，不重复调高层
  const res = await runGameNavLoop(agent, { planOnly: true, maxRounds: 4 });
  assert.equal(res.status, 'gap-deduplicated');
  assert.equal(chatCalls, 1);
  assert.equal(typeof gameNavGapFingerprint(res.middle), 'string');
});
