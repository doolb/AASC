import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { evidenceFields, safeCode } from './daily-evidence.js';
import { join, resolve, basename } from 'node:path';
import { encodeRgbaToPng } from './vision-pipeline.js';
import { prepareScreenshot } from './screenshot-export.js';

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

const xmlEscape = (text) => String(text).replace(/[<>&]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[ch]);

const stage = (label) => /^(?:entity-|verify-equipped|increment-|quantity-|reward-|session-|combat-|goal-)/.test(label)
  && safeCode(label) ? label : 'step';

const buildDebugSvg = (pngBuffer, frameSize, regions = []) => {
  const { width, height } = frameSize;
  const shapes = regions
    .filter((item) => item?.bounds && Number.isFinite(item.bounds.x) && Number.isFinite(item.bounds.width))
    .map(({ bounds, label, confidence }) => {
      const text = Number.isFinite(confidence) ? `${label} ${confidence.toFixed(3)}` : String(label ?? '');
      return `  <rect x="${bounds.x}" y="${bounds.y}" width="${bounds.width}" height="${bounds.height}" fill="none" stroke="#ffdb4d" stroke-width="2"/>\n`
        + `  <text x="${bounds.x}" y="${Math.max(bounds.y - 4, 16)}" fill="#ffdb4d" stroke="#181818" stroke-width="2" paint-order="stroke">${xmlEscape(text)}</text>`;
    });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <image width="${width}" height="${height}" href="data:image/png;base64,${pngBuffer.toString('base64')}"/>`,
    '  <g font-family="sans-serif" font-size="14">',
    ...shapes,
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
};

/**
 * 脱敏执行证据与离线回归回放记录器。
 * 将单次目标执行的前后帧脱敏截图、识别依据、数值变化与失败原因保存至独立目录。
 */
export class ExecutionTraceRecorder {
  constructor(options = {}) {
    this.outputRoot = options.outputRoot ? resolve(options.outputRoot) : null;
    this.redactionPolicy = options.redactionPolicy;
    this.debugOverlay = options.debugOverlay === true;
    this.now = options.now ?? (() => Date.now());
  }

  /** 开启一次目标执行追踪会话；未配置 outputRoot 时退化为纯内存记录器。 */
  async beginSession(goal = {}, options = {}) {
    const startedAt = this.now();
    const policy = options.redactionPolicy !== undefined ? options.redactionPolicy : this.redactionPolicy;
    if (this.outputRoot) await mkdir(this.outputRoot, { recursive: true, mode: 0o700 });
    const dir = this.outputRoot ? await mkdtemp(join(this.outputRoot, 'daily-' + startedAt + '-')) : null;
    const sessionId = dir ? basename(dir) : 'memory-' + startedAt;
    const safeGoal = evidenceFields({ gameId: goal.gameId, profileId: goal.profileId, kind: goal.kind,
      moduleId: goal.moduleId, dryRun: goal.dryRun !== false });

    const records = [];
    let frameIndex = 0;

    return {
      sessionId,
      dir,
      records,
      recordFrame: async (label, packet, details = {}, overlayRegions) => {
        if (!packet) return null;
        label = stage(label);
        frameIndex += 1;
        const safeLabel = `${String(frameIndex).padStart(3, '0')}-${label}`;
        const rawPng = packet.rawBuffer?.length ? packet.rawBuffer : packet.image ? encodeRgbaToPng(packet.image) : null;
        const prepared = rawPng ? prepareScreenshot(rawPng, policy ?? null, details.scene ?? packet.scene)
          : { status: 'withheld', reason: 'missing-image' };
        const entry = {
          index: frameIndex,
          label,
          at: this.now(),
          ...evidenceFields({ frameSeq: packet.frameSeq, capturedAt: packet.capturedAt }),
          sourceSha256: rawPng ? sha256(rawPng) : undefined,
          screenshot: {
            status: prepared.status,
            ...(prepared.reason ? { reason: prepared.reason } : {}),
            ...(prepared.frameSize ? { frameSize: prepared.frameSize } : {}),
          },
          details: evidenceFields(details),
        };
        if (dir && prepared.buffer) {
          const pngName = `${safeLabel}.png`;
          await writeFile(join(dir, pngName), prepared.buffer);
          entry.screenshot.file = pngName;
          entry.screenshot.exportedSha256 = sha256(prepared.buffer);
          if ((this.debugOverlay || overlayRegions?.length) && overlayRegions?.length) {
            const svgName = `${safeLabel}.svg`;
            await writeFile(join(dir, svgName), buildDebugSvg(prepared.buffer, prepared.frameSize,
              overlayRegions.map((item, i) => ({ ...evidenceFields(item), label: 'region-' + i }))));
            entry.screenshot.overlay = svgName;
          }
        }
        records.push(entry);
        return entry;
      },
      recordEvent: (type, payload = {}) => {
        records.push({ type: stage(type), at: this.now(), payload: evidenceFields(payload) });
      },
      finalize: async (summary = {}) => {
        const trace = {
          schemaVersion: 2,
          sessionId,
          goal: safeGoal,
          startedAt,
          finishedAt: this.now(),
          summary: evidenceFields(summary),
          records,
        };
        if (dir) {
          await writeFile(join(dir, 'trace.json'), `${JSON.stringify(trace, null, 2)}\n`, 'utf8');
        }
        return trace;
      },
    };
  }
}

// 回放目录可能由其他机器导入。限制文件类型与路径，并核对脱敏后的字节摘要。
export async function readEvidenceFile(dir, file) {
  if (!/^[a-zA-Z0-9_-]+\.(?:json|png)$/.test(file) || basename(file) !== file) throw new Error('unsafe-evidence-path');
  const input = await open(join(dir, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await input.stat();
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('invalid-evidence-file');
    return await input.readFile();
  } finally { await input.close(); }
}

export async function loadReplayTrace(traceDir) {
  const dir = resolve(traceDir);
  const trace = JSON.parse(await readEvidenceFile(dir, 'trace.json'));
  const frames = [];
  let last = 0;
  for (const record of trace.records ?? []) {
    const image = record.screenshot;
    if (!image) continue;
    if (!Number.isSafeInteger(record.index) || record.index <= last) throw new Error('invalid-frame-index');
    last = record.index;
    if (image.status === 'redacted' && !image.file) throw new Error('missing-redacted-image');
    if (!image?.file) continue;
    if (image.status !== 'redacted' || !image.file.endsWith('.png')) throw new Error('unredacted-evidence');
    const buffer = await readEvidenceFile(dir, image.file);
    if (sha256(buffer) !== image.exportedSha256) throw new Error('evidence-digest-mismatch');
    frames.push({
      index: record.index, label: stage(record.label), buffer, frameSeq: record.frameSeq,
      observedAt: record.capturedAt, source: 'replay:' + image.file, details: evidenceFields(record.details),
    });
  }
  return { dir, trace, frames };
}
