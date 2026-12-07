import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { decodeCapturedImage } from './image-decoder.js';

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const OPAQUE_BLACK = Buffer.from([0, 0, 0, 255]);

const validRegion = (region, frameSize) => Boolean(region)
  && [region.x, region.y, region.width, region.height].every(Number.isSafeInteger)
  && region.x >= 0 && region.y >= 0 && region.width > 0 && region.height > 0
  && region.x + region.width <= frameSize.width && region.y + region.height <= frameSize.height;

/**
 * 在解码产生的独立像素缓冲区上脱敏。undefined 表示调用方未配置脱敏，
 * null 表示调用方要求脱敏但没有可用配置，两种情况按不同规则处理。
 */
export const prepareScreenshot = (frameBuffer, policy) => {
  let image;
  try {
    image = decodeCapturedImage(frameBuffer);
  } catch {
    return { status: 'withheld', reason: 'frame-decode-failed' };
  }

  const frameSize = { width: image.width, height: image.height };
  if (policy === undefined) return { status: 'exported', frameSize, buffer: PNG.sync.write(image) };

  const profiles = policy?.profiles;
  if (!Array.isArray(profiles)) return { status: 'withheld', reason: 'redaction-profile-missing', frameSize };
  const candidates = profiles.filter((profile) => profile?.width === image.width && profile.height === image.height);
  if (candidates.length !== 1) {
    return { status: 'withheld', reason: candidates.length ? 'redaction-profile-ambiguous' : 'redaction-profile-missing', frameSize };
  }

  const { regions } = candidates[0];
  if (!Array.isArray(regions) || !regions.length || !regions.every((region) => validRegion(region, frameSize))) {
    return { status: 'withheld', reason: 'invalid-redaction-region', frameSize };
  }
  for (const { x, y, width, height } of regions) {
    for (let row = y; row < y + height; row += 1) {
      const offset = (row * image.width + x) * 4;
      // 用四字节 RGBA 重复填充，确保黑框包含不透明 Alpha。
      image.data.fill(OPAQUE_BLACK, offset, offset + width * 4);
    }
  }
  return { status: 'redacted', frameSize, buffer: PNG.sync.write(image) };
};

const xmlText = (value) => String(value).replace(/[<>&]/g, (character) => ({
  '<': '&lt;', '>': '&gt;', '&': '&amp;',
})[character]);

const renderOverlay = (buffer, frameSize, regions) => {
  const { width, height } = frameSize;
  const labels = regions.filter(({ bounds }) => validRegion(bounds, frameSize)).map(({ bounds, label, confidence }) => {
    const { x, y, width: regionWidth, height: regionHeight } = bounds;
    const text = Number.isFinite(confidence) ? `${label} ${confidence.toFixed(3)}` : label;
    return `  <rect x="${x}" y="${y}" width="${regionWidth}" height="${regionHeight}" fill="none" stroke="#ffdb4d" stroke-width="2"/>\n`
      + `  <text x="${x}" y="${Math.max(y - 4, 16)}" fill="#ffdb4d" stroke="#181818" stroke-width="2" paint-order="stroke">${xmlText(text)}</text>`;
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <image width="${width}" height="${height}" href="data:image/png;base64,${buffer.toString('base64')}"/>`,
    '  <g font-family="sans-serif" font-size="14">',
    ...labels,
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
};

/** 每次输出一个独立目录，以 observation.json 表示该次回放记录已写完。 */
export async function writeReplayEvidence(outputRoot, {
  screenshot, sourceSha256, navigationPackage, observation, overlayRegions,
}) {
  const root = resolve(outputRoot);
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'observe-'));
  const { buffer, frameSize, status, reason } = screenshot;
  const frame = { sourceSha256, ...frameSize };
  if (buffer) {
    frame.file = 'frame.png';
    frame.exportedSha256 = sha256(buffer);
    await writeFile(join(directory, frame.file), buffer);
    if (overlayRegions) {
      frame.overlay = 'debug.svg';
      await writeFile(join(directory, frame.overlay), renderOverlay(buffer, frameSize, overlayRegions));
    }
  }
  const record = {
    schemaVersion: 1,
    frame,
    navigationPackage: navigationPackage ? {
      id: navigationPackage.metadata.id,
      revision: navigationPackage.revision ?? null,
      version: navigationPackage.metadata.version ?? null,
    } : null,
    screenshot: { status, ...(reason ? { reason } : {}) },
    observation,
  };
  await writeFile(join(directory, 'observation.json'), `${JSON.stringify(record, null, 2)}\n`);
  return { directory, ...record.screenshot };
}
