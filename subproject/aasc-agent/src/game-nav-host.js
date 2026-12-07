import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { OcrClient } from '../../aasc-hie/src/recognition/ocr-client.js';
import { EndfieldCollectionRecognizer } from '../../aasc-hie/src/recognition/endfield-collection-recognizer.js';
import { prepareScreenshot } from '../../aasc-hie/src/recognition/screenshot-export.js';
import { VisionApiYoloBackend } from '../../aasc-hie/src/recognition/yolo-client.js';
import { YoloDetector } from '../../aasc-hie/src/recognition/yolo-detector.js';
import { TerrainObserver } from '../../aasc-hie/src/recognition/terrain-observer.js';
import { Localizer } from '../../aasc-hie/src/computation/navigation/localizer.js';
import { createConfiguredAgent } from './configured-agent.js';

async function saveEndfieldExploration(store, map, result) {
  const surveyUrl = new URL('../../aasc-hie/data/navmesh/surveys/endfield-yinglongguan-south-mineral.json', import.meta.url);
  const [{ NavMeshBuilder }, source] = await Promise.all([
    import('../../aasc-hie/src/computation/navigation/navmesh-builder.js'),
    readFile(surveyUrl, 'utf8'),
  ]);
  const base = JSON.parse(source);
  const now = new Date().toISOString();
  const session = {
    id: 'endfield-frontier-' + now,
    date: now,
    platform: 'windows',
    navigationRevision: map.revision,
    probes: result.probes,
    returnedPosition: result.position,
    movementSteps: result.steps.map(({ target, start, end, mapConfidence, verification, movement }) => ({
      target, start, end, mapConfidence, verification,
      sampleCount: movement.samples?.length ?? 0,
      peakProgress: movement.peakProgress,
      settledProgress: movement.progress,
    })),
    verifiedGridExtension: {
      observations: result.newCells.map(({ position, mapConfidence }) => ({ position, region: 'walkable', confidence: mapConfidence })),
      transitions: result.newCells.flatMap(({ from, id }) => [{ from, to: id }, { from: id, to: from }]),
      blockedTransitions: result.blockedTransitions,
    },
  };
  const next = new NavMeshBuilder(base.builderOptions).build({
    ...base, mapId: map.mapId, sourceSessions: [...map.sourceSessions, session], revision: map.revision + 1,
  });
  try {
    const saved = await store.replaceDocument(map.mapId, next, map.revision);
    return { ...result, savedRevision: saved.revision };
  } catch (error) {
    return { ...result, status: 'blocked', reason: error.code ?? 'frontier-map-save-failed' };
  }
}

export async function runEndfieldMap({ endpoint, token, waypoints = ['mine-edge', 'origin'], explore = false, train = false, resume, signal, onProgress } = {}) {
  const [{ RemoteGamepadClient }, { EndfieldMapTracker }, { NavMeshStore }, { runEndfieldMapPatrol }] = await Promise.all([
    import('../../aasc-hie/src/execution/remote-gamepad-client.js'),
    import('../../aasc-hie/src/recognition/endfield-map-tracker.js'),
    import('../../aasc-hie/src/computation/navigation/navmesh-store.js'),
    import('../../aasc-hie/src/execution/endfield-map-patrol.js'),
  ]);
  const rootDir = fileURLToPath(new URL('../../aasc-hie/data/navmesh/maps/', import.meta.url));
  const store = new NavMeshStore({ rootDir });
  const map = await store.load('endfield-yinglongguan-south-mineral');
  const tracker = await EndfieldMapTracker.create();
  let remote;
  try {
    remote = await RemoteGamepadClient.connect({ endpoint, token, timeoutMs: 16000 });
    if (train) {
      const { runEndfieldMapTraining } = await import('../../aasc-hie/src/execution/endfield-map-training.js');
      const save = async (current, result) => await saveEndfieldExploration(store, current, result);
      const loadMap = async () => await store.load(map.mapId);
      return await runEndfieldMapTraining({ remote, tracker, map, save, loadMap, signal, onProgress });
    }
    if (!explore) return await runEndfieldMapPatrol({ remote, tracker, map, waypoints });
    const { runEndfieldMapExplore } = await import('../../aasc-hie/src/execution/endfield-map-explore.js');
    const result = await runEndfieldMapExplore({ remote, tracker, map, resume });
    if (!result.returnedToStart || (!result.newCells.length && !result.blockedTransitions.length)) return result;
    return await saveEndfieldExploration(store, map, result);
  } finally {
    remote?.close();
    tracker.close();
  }
}

const TOOL_DESCRIPTION = '通用游戏导航工具输入为 JSON 对象。action=run 执行中层观察与自动推进；action=tap 提交 point=[x,y] 与 reason 点击屏幕坐标；action=camera_turn 提交 direction(left|right) 与 deltaYaw 旋转 3D 视角；action=back 返回上一页；action=wait 提交 durationMs 等待动画。plan-only 禁止真实执行动作。';

const ALLOWED_ACTIONS = new Set(['run', 'tap', 'back', 'wait', 'camera_turn']);

/** 基于页面状态、OCR 关键文本、YOLO 类别与缺口原因计算稳定指纹，避免同现场重复请求高层。 */
export function gameNavGapFingerprint(middle = {}) {
  const ocrTexts = (middle.ocr?.boxes ?? [])
    .map((box) => String(box?.text ?? '').trim())
    .filter(Boolean)
    .slice(0, 20)
    .sort();
  const yoloLabels = (middle.detections ?? [])
    .map((det) => String(det?.label ?? det?.className ?? '').trim())
    .filter(Boolean)
    .sort();
  return createHash('sha256').update(JSON.stringify([
    middle.pageId ?? 'unknown',
    middle.reason ?? '',
    middle.terrain?.preferredTurn ?? 'straight',
    middle.localization?.stuck === true,
    ocrTexts,
    yoloLabels,
  ])).digest('hex');
}

/**
 * 创建基于 AASC-HIE（新 Vulkan OCR + 新 Vulkan YOLO + 2.5D/3D 地形定位）的通用游戏导航宿主。
 * 遵循 aasc-agent.md 分层原则：中层优先识别与执行，仅遇缺口/未知页面时按指纹去重上报高层。
 */
export function createGameNavAgent(config, options = {}) {
  const {
    baseUrl,
    shortSide = 736,
    yoloModel = 'yolo11n',
    endfieldCollectionPackage,
    enableOcr = true,
    enableYolo = !endfieldCollectionPackage,
    displayId,
    allowExecution = true,
    frameSource,
    executor,
    planner,
    map,
    ocrClient = new OcrClient({ baseUrl, shortSide }),
    yoloBackend = new VisionApiYoloBackend({ baseUrl, model: yoloModel, displayId }),
    yoloDetector = new YoloDetector({
      models: [{ id: yoloModel, backend: yoloBackend.id, modelPath: `remote:${yoloModel}`, labels: [], inputWidth: 640, inputHeight: 640 }],
      backends: [yoloBackend],
    }),
    terrainObserver = new TerrainObserver(options.terrainOptions),
    localizer = new Localizer(options.localizerOptions),
    fetchImpl,
  } = options;

  if (!frameSource || typeof frameSource.next !== 'function') {
    throw new Error('通用游戏导航宿主需要提供 frameSource.next()');
  }

  const collectionRecognizer = endfieldCollectionPackage && new EndfieldCollectionRecognizer({
    navigationPackage: endfieldCollectionPackage,
    ocrClient: enableOcr ? ocrClient : undefined,
  });
  let latestObservation = null;
  const claimedGaps = new Set();

  const observeScene = async (poseHint = {}) => {
    const frame = await frameSource.next();
    if (!frame || !(Buffer.isBuffer(frame.buffer) || frame.buffer instanceof Uint8Array)) {
      return { ok: false, reason: 'frame-unavailable' };
    }
    const imageHash = createHash('sha256').update(frame.buffer).digest('hex');
    const observedAt = frame.observedAt ?? Date.now();
    const [ocr, detections, collectionPrompt] = await Promise.all([
      enableOcr && !collectionRecognizer ? ocrClient.read(frame.buffer, { shortSide }) : { boxes: [] },
      enableYolo ? yoloDetector.detect(frame.buffer, yoloModel) : Promise.resolve([]),
      collectionRecognizer?.observe(frame.buffer),
    ]);
    const imageWidth = ocr.imageWidth ?? collectionPrompt?.frameSize?.width ?? frame.width ?? 1080;
    const imageHeight = ocr.imageHeight ?? collectionPrompt?.frameSize?.height ?? frame.height ?? 1920;
    const localization = localizer.update({
      ...(frame.pose ?? {}),
      ...poseHint,
      observedAt,
    }, map ?? {});
    const terrain = terrainObserver.observe({
      detections,
      depthMap: frame.depthMap,
      imageWidth,
      imageHeight,
      position: localization.position,
      yaw: localization.yaw,
    });
    const { buffer: screenshot, ...screenshotExport } = collectionRecognizer
      ? prepareScreenshot(frame.buffer, endfieldCollectionPackage.screenshotExport ?? null)
      : { buffer: frame.buffer };
    latestObservation = {
      ok: true,
      source_sha256: imageHash,
      observedAt,
      imageWidth,
      imageHeight,
      ocr,
      detections,
      localization,
      terrain,
      ...(collectionPrompt ? { collectionPrompt } : {}),
      ...(collectionRecognizer ? { screenshotExport } : {}),
      ...(screenshot ? { screenshotBase64: Buffer.from(screenshot).toString('base64') } : {}),
    };
    return latestObservation;
  };

  const executeAction = async (actionObj) => {
    if (!allowExecution) throw new Error('plan-only 禁止真实执行动作');
    if (!executor || typeof executor.execute !== 'function') {
      throw new Error('未配置游戏执行器 executor.execute()');
    }
    return await executor.execute(actionObj);
  };

  const runMiddle = async () => {
    const obs = await observeScene();
    if (!obs.ok) return { completed: false, reason: obs.reason ?? 'frame-unavailable' };

    if (typeof planner === 'function') {
      const plan = await planner(obs);
      if (plan?.completed) {
        return { ...obs, completed: true, pageId: plan.pageId, reason: plan.reason ?? 'goal-completed' };
      }
      if (plan?.action) {
        if (!allowExecution) {
          return { ...obs, completed: false, next: 'execute', executionDisabled: true, plannedAction: plan.action, pageId: plan.pageId };
        }
        const execResult = await executeAction(plan.action);
        return { ...obs, completed: false, executed: true, action: plan.action, execResult, pageId: plan.pageId };
      }
      return {
        ...obs,
        completed: false,
        pageId: plan?.pageId ?? 'unknown',
        reason: plan?.reason ?? 'no-middle-plan',
      };
    }

    if (obs.collectionPrompt) {
      const { stateId, reason } = obs.collectionPrompt;
      return { ...obs, completed: false, pageId: stateId ?? 'unknown', reason };
    }

    // 未注入外部 planner 时，若地形阻断或卡墙直接返回结构化避障建议，否则作为中层缺口等待高层决策
    if (obs.localization.stuck || obs.terrain.hasObstacle) {
      return {
        ...obs,
        completed: false,
        pageId: 'terrain-obstacle',
        reason: obs.localization.stuck ? 'localization-stuck' : 'terrain-blocked',
      };
    }
    return { ...obs, completed: false, pageId: 'unknown', reason: 'no-middle-plan' };
  };

  const tool = {
    async execute(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('通用游戏工具参数无效');
      if (!ALLOWED_ACTIONS.has(input.action)) throw new Error(`不支持的游戏动作: ${input.action}`);
      if (input.action === 'run') return await runMiddle();
      if (input.action === 'tap') {
        if (!Array.isArray(input.point) || input.point.length !== 2 || !input.point.every(Number.isFinite)) {
          throw new Error('tap 需要有效坐标 point=[x,y]');
        }
        const execResult = await executeAction({ action: 'tap', x: input.point[0], y: input.point[1], reason: input.reason ?? 'high-level-tap' });
        const after = await observeScene({ moving: false });
        return { executed: true, action: 'tap', point: input.point, execResult, after: compactObservation(after) };
      }
      if (input.action === 'camera_turn') {
        if (!['left', 'right'].includes(input.direction)) throw new Error('camera_turn 需要 direction=left|right');
        const execResult = await executeAction({ action: 'camera-turn', direction: input.direction, deltaYaw: Number(input.deltaYaw ?? 0.6) });
        const after = await observeScene({ moving: false });
        return { executed: true, action: 'camera_turn', execResult, after: compactObservation(after) };
      }
      if (input.action === 'back') {
        const execResult = await executeAction({ action: 'back' });
        const after = await observeScene({ moving: false });
        return { executed: true, action: 'back', execResult, after: compactObservation(after) };
      }
      const durationMs = Math.max(100, Math.min(10000, Number(input.durationMs ?? 1000)));
      await sleep(durationMs);
      const after = await observeScene({ moving: false });
      return { executed: true, action: 'wait', durationMs, after: compactObservation(after) };
    },
  };

  const agent = config
    ? createConfiguredAgent(config, {
      tools: { hie: tool },
      toolDescriptions: { hie: TOOL_DESCRIPTION },
      fetchImpl,
      maxChatTurns: 1,
      maxCommandsPerTurn: 1,
    })
    : { chat: async () => ({ text: '未配置高层模型', results: [] }) };

  agent.runMiddle = runMiddle;
  agent.observeScene = observeScene;
  agent.claimGap = (fingerprint) => {
    if (claimedGaps.has(fingerprint)) return false;
    claimedGaps.add(fingerprint);
    return true;
  };
  agent.latestObservation = () => latestObservation;
  agent.tool = tool;
  return agent;
}

function compactObservation(obs) {
  if (!obs || !obs.ok) return obs;
  return {
    source_sha256: obs.source_sha256,
    imageWidth: obs.imageWidth,
    imageHeight: obs.imageHeight,
    ocrTexts: (obs.ocr?.boxes ?? []).map((b) => ({ text: b.text, score: b.score })),
    detections: (obs.detections ?? []).map((d) => ({ label: d.label, confidence: d.confidence, bbox: d.bbox })),
    localization: obs.localization,
    terrain: obs.terrain,
    ...(obs.collectionPrompt ? { collectionPrompt: obs.collectionPrompt } : {}),
    ...(obs.screenshotExport ? { screenshotExport: obs.screenshotExport } : {}),
  };
}

/** 中层优先循环：常规动作由中层直接推进，仅遇新缺口时交由高层单步决策后立即交还中层。 */
export async function runGameNavLoop(agent, {
  goal = '完成当前游戏导航目标',
  planOnly = false,
  retryGap = false,
  maxRounds = 20,
  onResult,
} = {}) {
  let lastResult = null;
  for (let round = 0; round < maxRounds; round += 1) {
    const middle = await agent.runMiddle();
    lastResult = { round, middle };
    await onResult?.({ text: '中层观察/执行结果', results: [{ role: '游戏', result: compactObservation(middle) }] });

    if (middle.completed) return { status: 'completed', round, middle };
    if (planOnly && (middle.next === 'execute' || middle.executionDisabled)) {
      return { status: 'plan-ready', round, middle };
    }
    if (middle.executed) continue;

    const fingerprint = gameNavGapFingerprint(middle);
    const fresh = retryGap || (typeof agent.claimGap === 'function' ? agent.claimGap(fingerprint) : true);
    if (!fresh) {
      return { status: 'gap-deduplicated', round, fingerprint, middle };
    }

    const highLevelPrompt = `目标：${goal}。中层遇到缺口（reason=${middle.reason}，pageId=${middle.pageId}）。请基于 OCR 文本、YOLO 检测与地形扇区，输出下一条单个合法工具指令。${planOnly ? '当前 plan-only 禁止真实执行。' : ''}`;
    const reply = await agent.chat(highLevelPrompt, {
      initialToolResults: [{ role: '游戏', result: compactObservation(middle) }],
    });
    await onResult?.(reply);
    if (!reply?.results?.length) {
      return { status: 'blocked', round, fingerprint, middle, reply };
    }
  }
  return { status: 'max-rounds-reached', lastResult };
}
