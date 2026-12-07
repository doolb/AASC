#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { NavigationPackageRepository } from '../../aasc-hie/src/package/package-repository.js';
import { createGameNavAgent, runGameNavLoop } from './game-nav-host.js';

const args = process.argv.slice(2);
const readArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
};

const imagePath = readArg('--image', '');
const baseUrl = readArg('--base-url', process.env.AASC_URL || 'https://127.0.0.1:8081');
const shortSide = Number(readArg('--short-side', '736'));
const yoloModel = readArg('--yolo-model', 'yolo11n');
const displayId = readArg('--display', undefined);
const endfieldCollection = args.includes('--endfield-collection');
const planOnly = endfieldCollection || args.includes('--plan-only') || !args.includes('--execute');

if (!imagePath) {
  console.error('用法: node src/game-nav-cli.js --image <图片路径> [--endfield-collection] [--base-url https://127.0.0.1:8081] [--short-side 736] [--yolo-model yolo11n] [--display server-gpu] [--plan-only]');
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
  const { collectionPrompt } = await agent.observeScene();
  console.log(JSON.stringify(collectionPrompt, null, 2));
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
