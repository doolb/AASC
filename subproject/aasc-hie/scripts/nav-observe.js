import { ProfileRegistry } from '../src/runtime/profile-registry.js';
import { navigationScene } from '../src/recognition/daily-evidence.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NavigationPackageRepository } from '../src/package/package-repository.js';
import { NavigationPageRecognizer } from '../src/recognition/navigation-page-recognizer.js';
import { prepareScreenshot, writeReplayEvidence } from '../src/recognition/screenshot-export.js';

// 只从已保存的当前截图生成观察结果，便于远程抓屏与中层识别分别使用。
let recognizer;
try {
  const [packagePath, framePath, ...options] = process.argv.slice(2);
  const evidenceIndex = options.indexOf('--evidence-dir');
  const evidenceDir = evidenceIndex >= 0 ? options[evidenceIndex + 1] : undefined;
  const debugOverlay = options.includes('--debug-overlay');
  if (!packagePath || !framePath || (evidenceIndex >= 0 && (!evidenceDir || evidenceDir.startsWith('--')))
    || (debugOverlay && !evidenceDir)) {
    throw new Error('用法：npm run nav-observe -- <导航包路径> <截图路径> [--evidence-dir <目录> [--debug-overlay]]');
  }
  const navigationPackage = await new NavigationPackageRepository().load(packagePath);
  recognizer = new NavigationPageRecognizer({ navigationPackage });
  const buffer = await readFile(framePath);
  const observedAt = Date.now();
  let observation;
  try {
    observation = await recognizer.observe({ buffer, observedAt, source: 'saved-frame' }, { includeMarkerBounds: Boolean(evidenceDir) });
  } catch (error) {
    if (!evidenceDir) throw error;
    observation = { observedAt, source: 'saved-frame', status: 'error', reason: error.message };
    process.exitCode = 1;
  }
  const overlayRegions = debugOverlay ? (observation.markerBounds ?? []).map((marker) => ({
    bounds: marker.bounds,
    confidence: marker.confidence,
    label: marker.stateId,
  })) : undefined;
  let policy = navigationPackage.screenshotExport;
  let scene;
  if (evidenceDir && navigationPackage.dailyProfileId) {
    const registry = await ProfileRegistry.load();
    const profile = registry.resolve({
      profileId: navigationPackage.dailyProfileId, navigationPackage: navigationPackage.metadata.id,
    });
    // 采集模板来自 PC，手机日常模板按自己平台脱敏。未识别时仅输出诊断。
    const pc = profile.gameId === 'endfield' && observation.topmost?.startsWith('pickup-');
    policy = pc ? registry.resolve({ profileId: 'endfield-pc-daily' }).screenshotExport : profile.screenshotExport;
    scene = navigationScene(profile, observation);
  }
  const evidence = evidenceDir ? await writeReplayEvidence(evidenceDir, {
    screenshot: prepareScreenshot(buffer, policy, scene),
    sourceSha256: createHash('sha256').update(buffer).digest('hex'),
    navigationPackage,
    observation,
    overlayRegions,
  }) : undefined;
  console.log(JSON.stringify({ ...observation, ...(evidence ? { replayEvidence: evidence } : {}) }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  recognizer?.dispose();
}
