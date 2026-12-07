#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { NavigationPackageRepository } from '../../aasc-hie/src/package/package-repository.js';
import { writeReplayEvidence } from '../../aasc-hie/src/recognition/screenshot-export.js';
import { createGameNavAgent, runEndfieldMap, runGameNavLoop } from './game-nav-host.js';

const args = process.argv.slice(2);
const readArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
};

const exploreEndfield = args.includes('--endfield-explore');
const patrolEndfield = args.includes('--endfield-map');
const trainEndfield = args.includes('--endfield-train');
if (patrolEndfield || exploreEndfield || trainEndfield) {
  const endpoint = readArg('--remote-gamepad', process.env.AASC_GAMEPAD_URL);
  const token = process.env.AASC_GAMEPAD_TOKEN;
  const resumePath = readArg('--resume-frontier', '');
  const waypoints = readArg('--waypoints', 'mine-edge,origin').split(',').map((id) => id.trim());
  if (!endpoint || !token || !args.includes('--execute') || args.includes('--plan-only') || waypoints.some((id) => !id)
    || (exploreEndfield && (patrolEndfield || args.includes('--waypoints')))
    || (args.includes('--resume-frontier') && (!exploreEndfield || !resumePath || resumePath.startsWith('--')))
    || (trainEndfield && (patrolEndfield || exploreEndfield || args.includes('--waypoints') || resumePath))) {
    console.error('用法：设置 AASC_GAMEPAD_TOKEN，再运行 node src/game-nav-cli.js --endfield-map、--endfield-explore 或 --endfield-train，附加 --remote-gamepad <WebSocket 地址> --execute');
    process.exit(1);
  }
  try {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const resume = resumePath ? JSON.parse(await readFile(resumePath, 'utf8')) : undefined;
    const result = await runEndfieldMap({
      endpoint, token, waypoints, explore: exploreEndfield, train: trainEndfield, resume,
      signal: controller.signal,
      onProgress: (progress) => process.stderr.write(JSON.stringify(progress) + '\n'),
    });
    await new Promise((resolve, reject) => {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n', (error) => error ? reject(error) : resolve());
    });
    process.exit(result.status === 'complete' ? 0 : 2);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

const imagePath = readArg('--image', '');
const baseUrl = readArg('--base-url', process.env.AASC_URL || 'https://127.0.0.1:8081');
const shortSide = Number(readArg('--short-side', '736'));
const yoloModel = readArg('--yolo-model', 'yolo11n');
const displayId = readArg('--display', undefined);
const endfieldCollection = args.includes('--endfield-collection');
const evidenceDir = readArg('--evidence-dir', undefined);
const debugOverlay = args.includes('--debug-overlay');
const planOnly = endfieldCollection || args.includes('--plan-only') || !args.includes('--execute');

if (!imagePath || (args.includes('--evidence-dir') && (!endfieldCollection || !evidenceDir || evidenceDir.startsWith('--')))
  || (debugOverlay && !evidenceDir)) {
  console.error('用法: node src/game-nav-cli.js --image <图片路径> [--endfield-collection [--evidence-dir <目录> [--debug-overlay]]] [--base-url https://127.0.0.1:8081] [--short-side 736] [--yolo-model yolo11n] [--display server-gpu] [--plan-only]');
  process.exit(1);
}

const buffer = await readFile(imagePath);
const endfieldCollectionPackage = endfieldCollection
  ? await new NavigationPackageRepository().load(new URL('../../aasc-hie/data/packages/cloud-endfield-daily.nav.md', import.meta.url))
  : undefined;
const agent = createGameNavAgent(null, {
  baseUrl,
  shortSide,
  yoloModel,
  displayId,
  endfieldCollectionPackage,
  allowExecution: !planOnly,
  frameSource: { next: async () => ({ buffer, observedAt: Date.now() }) },
});

if (endfieldCollection) {
  const { collectionPrompt, screenshotExport, screenshotBase64, source_sha256, observedAt } = await agent.observeScene();
  const evidence = collectionPrompt.evidence ?? {};
  const templates = evidence.templates ?? (evidence.template ? [evidence.template] : []);
  const overlayRegions = debugOverlay ? [
    ...templates.map((template) => ({ bounds: template.bounds, label: template.stateId, confidence: template.confidence })),
    ...(evidence.ocrRegion ? [{
      bounds: evidence.ocrRegion,
      label: evidence.ocr?.map(({ text, confidence }) => `${text} ${confidence.toFixed(3)}`).join(' / ') || 'OCR 区域',
    }] : []),
  ] : undefined;
  const replayEvidence = evidenceDir ? await writeReplayEvidence(evidenceDir, {
    screenshot: { ...screenshotExport, buffer: screenshotBase64 ? Buffer.from(screenshotBase64, 'base64') : undefined },
    sourceSha256: source_sha256,
    navigationPackage: endfieldCollectionPackage,
    observation: { observedAt, collectionPrompt },
    overlayRegions,
  }) : undefined;
  console.log(JSON.stringify({ ...collectionPrompt, ...(replayEvidence ? { replayEvidence } : {}) }, null, 2));
} else {
  const result = await runGameNavLoop(agent, { planOnly, maxRounds: 1 });
  const obs = result.middle;
  console.log(JSON.stringify({
    status: result.status,
    ocrBoxes: (obs?.ocr?.boxes ?? []).length,
    ocrSample: (obs?.ocr?.boxes ?? []).slice(0, 8).map((b) => b.text),
    yoloCount: (obs?.detections ?? []).length,
    yoloSample: (obs?.detections ?? []).slice(0, 8).map((d) => ({ label: d.label, confidence: d.confidence, bbox: d.bbox })),
    terrain: obs?.terrain,
    localization: obs?.localization,
  }, null, 2));
}
