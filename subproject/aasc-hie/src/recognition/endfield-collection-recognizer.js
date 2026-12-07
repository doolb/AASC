import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { decodeImage } from './image-decoder.js';
import { OpenCvImageMatcher } from './image-matcher.js';

const FRAME_SIZE = { width: 1280, height: 800 };
// 保留提示框周边少量上下文。历史中黯石提示裁得过紧时，OCR 会漏掉中间字。
const PROMPT_REGION = { x: 790, y: 518, width: 345, height: 88 };
const RESOURCE_NAMES = new Map([
  ['pickup-glowbug', '萤壳虫'],
  ['pickup-mid-onyx', '中黯石'],
]);
const OCR_MIN_CONFIDENCE = 0.8;
const errorText = (error) => error instanceof Error ? error.message : String(error);

export class EndfieldCollectionRecognizer {
  constructor({ navigationPackage, ocrClient, matcher = new OpenCvImageMatcher() }) {
    this.ocrClient = ocrClient;
    this.matcher = matcher;
    this.templates = [...RESOURCE_NAMES.keys()].map((stateId) => {
      const state = navigationPackage.states.find((candidate) => candidate.id === stateId);
      const marker = state?.markers?.find((candidate) => candidate.assetId === `${stateId}-marker`);
      const asset = navigationPackage.assets.find((candidate) => candidate.id === marker?.assetId);
      if (!asset || asset.disabled || !asset.dataBase64) throw new Error(`缺少终末地拾取提示模板: ${stateId}`);
      return { stateId, buffer: Buffer.from(asset.dataBase64, 'base64'), threshold: marker.threshold ?? 0.94 };
    });
  }

  async observe(frameBuffer) {
    let image;
    try {
      const buffer = Buffer.isBuffer(frameBuffer) ? frameBuffer : Buffer.from(frameBuffer);
      const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
      image = isJpeg ? jpeg.decode(buffer) : decodeImage(buffer, 'frame.png');
    } catch (error) {
      return { status: 'unconfirmed', reason: 'frame-decode-failed', error: errorText(error) };
    }

    const frameSize = { width: image.width, height: image.height };
    if (image.width !== FRAME_SIZE.width || image.height !== FRAME_SIZE.height) {
      return { status: 'unconfirmed', reason: 'unsupported-frame-size', frameSize };
    }

    const { x, y, width, height } = PROMPT_REGION;
    const crop = new PNG({ width, height });
    PNG.bitblt(image, crop, x, y, width, height, 0, 0);
    const promptBuffer = PNG.sync.write(crop);
    let matches;
    try {
      matches = await this.matcher.matchAll(promptBuffer, this.templates);
    } catch (error) {
      return { status: 'unconfirmed', reason: 'template-match-failed', frameSize, error: errorText(error) };
    }
    const hits = matches.flatMap((match, index) => {
      if (!match.matched || !match.rect) return [];
      return [{
        stateId: this.templates[index].stateId,
        confidence: match.score,
        bounds: { ...match.rect, x: x + match.rect.x, y: y + match.rect.y },
      }];
    });
    if (!hits.length) return { status: 'absent', reason: 'collection-prompt-not-found', frameSize };
    if (hits.length > 1) return { status: 'unconfirmed', reason: 'ambiguous-template', frameSize, evidence: { templates: hits } };

    const [template] = hits;
    const evidence = { template };
    if (!this.ocrClient) return { status: 'unconfirmed', reason: 'ocr-disabled', frameSize, evidence };

    let boxes;
    try {
      // 复用匹配命中的同一张局部图，避免移动后读取到另一份交互提示。
      ({ boxes = [] } = await this.ocrClient.read(promptBuffer, { shortSide: 256 }));
    } catch (error) {
      return { status: 'unconfirmed', reason: 'ocr-failed', frameSize, evidence, error: errorText(error) };
    }
    const name = RESOURCE_NAMES.get(template.stateId);
    const resourceNames = new Set(RESOURCE_NAMES.values());
    const recognized = boxes
      .filter(({ score }) => Number.isFinite(score) && score >= OCR_MIN_CONFIDENCE)
      .map(({ text, score }) => ({ text: text.replace(/\s/gu, ''), confidence: score }))
      .filter(({ text }) => resourceNames.has(text));
    const distinctNames = new Set(recognized.map(({ text }) => text));
    const combinedEvidence = { ...evidence, ocr: recognized };
    if (distinctNames.size !== 1 || !distinctNames.has(name)) {
      return { status: 'unconfirmed', reason: 'resource-name-unconfirmed', frameSize, evidence: combinedEvidence };
    }
    return {
      status: 'confirmed',
      reason: 'collection-prompt-confirmed',
      stateId: template.stateId,
      resourceName: name,
      frameSize,
      evidence: combinedEvidence,
    };
  }
}
