import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

const DEFAULT_VISION_URL = 'https://127.0.0.1:8081';
const DEFAULT_TIMEOUT_MS = 60_000;
const YOLO_ROUTE = '/api/vision/yolo';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

const positiveInteger = (value, field) => {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${field} must be a positive integer`);
  return value;
};

const optionalProbability = (value, field) => {
  if (value === undefined) return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 1) throw new Error(`${field} must be between 0 and 1`);
  return num;
};

const resolveYoloUrl = (value) => {
  const candidate = value?.trim() || process.env.AASC_URL?.trim() || DEFAULT_VISION_URL;
  let url;
  try { url = new URL(candidate); } catch (error) { throw new Error(`invalid YOLO URL: ${candidate}`, { cause: error }); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`unsupported YOLO URL protocol: ${url.protocol}`);
  return new URL(YOLO_ROUTE, url).toString();
};

const readResponse = (response) => new Promise((resolve, reject) => {
  const chunks = [];
  response.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
  response.once('error', reject);
  response.once('end', () => resolve({ statusCode: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
});

const requestJson = async (urlString, body, options) => {
  const url = new URL(urlString);
  const requestOptions = {
    hostname: url.hostname,
    port: url.port || undefined,
    path: `${url.pathname}${url.search}`,
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    timeout: options.timeoutMs,
  };
  return await new Promise((resolve, reject) => {
    const client = url.protocol === 'https:'
      ? httpsRequest({ ...requestOptions, rejectUnauthorized: options.rejectUnauthorized })
      : httpRequest(requestOptions);
    client.once('error', reject);
    client.setTimeout(options.timeoutMs, () => client.destroy(new Error(`YOLO request timed out after ${options.timeoutMs} ms`)));
    client.once('response', (response) => readResponse(response).then(resolve).catch(reject));
    client.end(body);
  });
};

// 将主服务端 /api/vision/yolo 返回的检测框规范化为 aasc-hie 通用检测结构
const normalizeDetection = (item, labels = []) => {
  if (!isObject(item)) return null;
  const left = Number(item.left);
  const top = Number(item.top);
  const right = Number(item.right);
  const bottom = Number(item.bottom);
  if (![left, top, right, bottom].every(Number.isFinite)) return null;
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  const classId = Number.isInteger(item.classId) ? item.classId : undefined;
  const label = (typeof item.className === 'string' && item.className.trim())
    ? item.className.trim()
    : (classId !== undefined && typeof labels[classId] === 'string' ? labels[classId] : `class_${classId ?? 0}`);
  const confidence = Number.isFinite(Number(item.confidence)) ? Number(item.confidence) : 0;
  return {
    label,
    ...(classId !== undefined ? { classId } : {}),
    confidence,
    bbox: [left, top, width, height],
    center: [left + width / 2, top + height / 2],
    left,
    top,
    right,
    bottom,
  };
};

/** 通过主服务端 /api/vision/yolo 调用 Vulkan GPU（server-gpu 或 Android 显示端）的 YOLO 后端。 */
export class VisionApiYoloBackend {
  id = 'vision-api-yolo11';

  constructor(options = {}) {
    this.url = resolveYoloUrl(options.baseUrl);
    this.defaultModel = typeof options.model === 'string' && options.model.trim() ? options.model.trim() : 'yolo11n';
    this.displayId = typeof options.displayId === 'string' && options.displayId.trim() ? options.displayId.trim() : undefined;
    this.timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : positiveInteger(options.timeoutMs, 'YOLO timeout');
    this.rejectUnauthorized = options.rejectUnauthorized ?? process.env.AASC_INSECURE === '0';
    this.request = options.request ?? requestJson;
  }

  async detect(frame, model = {}, options = {}) {
    if (!Buffer.isBuffer(frame) && !(frame instanceof Uint8Array)) {
      throw new Error('YOLO image must be a Buffer or Uint8Array');
    }
    const modelName = (typeof options.model === 'string' && options.model.trim())
      || (typeof model?.remoteModel === 'string' && model.remoteModel.trim())
      || (typeof model?.id === 'string' && model.id.trim())
      || this.defaultModel;
    const confidence = optionalProbability(options.confidenceThreshold ?? model?.confidenceThreshold, 'YOLO confidence threshold');
    const iou = optionalProbability(options.iouThreshold ?? model?.iouThreshold, 'YOLO IoU threshold');
    const displayId = (typeof options.displayId === 'string' && options.displayId.trim()) ? options.displayId.trim() : this.displayId;

    const requestBody = {
      imageBase64: Buffer.from(frame).toString('base64'),
      model: modelName,
      ...(confidence !== undefined ? { confidence } : {}),
      ...(iou !== undefined ? { iou } : {}),
      ...(displayId ? { displayId } : {}),
    };

    let response;
    try {
      response = await this.request(this.url, JSON.stringify(requestBody), {
        timeoutMs: options.timeoutMs === undefined ? this.timeoutMs : positiveInteger(options.timeoutMs, 'YOLO timeout'),
        rejectUnauthorized: options.rejectUnauthorized ?? this.rejectUnauthorized,
      });
    } catch (error) {
      throw new Error(`YOLO request failed: ${errorMessage(error)}`, { cause: error });
    }

    let payload;
    try {
      payload = JSON.parse(response.body);
    } catch (error) {
      throw new Error(`YOLO API returned invalid JSON: ${errorMessage(error)}`, { cause: error });
    }

    if (response.statusCode < 200 || response.statusCode >= 300 || (isObject(payload) && payload.status === 'error')) {
      const message = isObject(payload) && typeof payload.message === 'string' && payload.message.trim()
        ? payload.message.trim() : `YOLO API returned HTTP ${response.statusCode}`;
      throw new Error(message);
    }
    if (!isObject(payload)) throw new Error('YOLO API response must be a JSON object');

    const labels = Array.isArray(model?.labels) ? model.labels : [];
    const rawList = Array.isArray(payload.detections) ? payload.detections : [];
    return rawList.map((item) => normalizeDetection(item, labels)).filter(Boolean);
  }
}
