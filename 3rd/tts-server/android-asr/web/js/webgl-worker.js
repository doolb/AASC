// WebGL2 Fragment Shader (MRT4 + FP16) SenseVoice 推理 Worker。
// 使用 OffscreenCanvas + 与 WASM 共享的本地 Cache Storage（sunlight-asr-model-v1），支持动态配置 Apache 模型目录。
import { WebGLSenseVoiceRuntime } from './webgl-asr.mjs';

const MODEL_CACHE_NAME = 'sunlight-asr-model-v1';

let modelRoot = new URL('/mnt/aimodel/', self.location.origin).href;
let runtime = null;
let loadedInfo = null;
let loadedModelRoot = null;

async function openModelCache() {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(MODEL_CACHE_NAME);
  } catch {
    return null;
  }
}

function normalizeRoot(value) {
  const nextRoot = new URL(value || '/mnt/aimodel/', self.location.origin);
  if (nextRoot.protocol !== 'http:' && nextRoot.protocol !== 'https:') {
    throw new Error('模型地址必须使用 HTTP 或 HTTPS');
  }
  nextRoot.search = '';
  nextRoot.hash = '';
  if (!nextRoot.pathname.endsWith('/')) nextRoot.pathname += '/';
  return nextRoot.href;
}

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载失败 (${res.status}): ${url}`);
  const total = Number(res.headers.get('content-length') || 0);
  if (!res.body || !total) {
    const buf = await res.arrayBuffer();
    onProgress?.(buf.byteLength, buf.byteLength, 100, false);
    return buf;
  }
  const reader = res.body.getReader();
  const out = new Uint8Array(total);
  let loaded = 0;
  let lastReport = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out.set(value, loaded);
    loaded += value.byteLength;
    const now = performance.now();
    if (now - lastReport > 120 || loaded >= total) {
      lastReport = now;
      onProgress?.(loaded, total, Math.round((loaded / total) * 100), false);
    }
  }
  return out.buffer;
}

async function fetchCachedBuffer(url, onProgress) {
  const cache = await openModelCache();
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const buf = await hit.arrayBuffer();
        if (buf && buf.byteLength > 0) {
          onProgress?.(buf.byteLength, buf.byteLength, 100, true);
          return { buffer: buf, fromCache: true, cacheSaved: false };
        }
      }
    } catch {}
  }

  const buffer = await fetchWithProgress(url, onProgress);
  let cacheSaved = false;
  if (cache && buffer && buffer.byteLength > 0) {
    try {
      await cache.put(url, new Response(new Uint8Array(buffer), {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(buffer.byteLength),
        },
      }));
      cacheSaved = true;
    } catch {}
  }
  return { buffer, fromCache: false, cacheSaved };
}

async function fetchCachedText(url) {
  const cache = await openModelCache();
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const txt = await hit.text();
        if (txt) return txt;
      }
    } catch {}
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`无法加载词表 (${res.status})`);
  const txt = await res.text();
  if (cache && txt) {
    try {
      await cache.put(url, new Response(txt, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      }));
    } catch {}
  }
  return txt;
}

async function ensureLoaded(options = {}, requestId = '') {
  if (loadedInfo && loadedModelRoot === modelRoot) return loadedInfo;
  runtime = new WebGLSenseVoiceRuntime();
  runtime.initContext(options);

  const modelUrl = new URL('sensevoice/model.int8.onnx', modelRoot).href;
  const tokensUrl = new URL('sensevoice/tokens.txt', modelRoot).href;

  self.postMessage({ type: 'model-state', requestId, key: 'asr', state: 'loading' });
  try {
    const [modelRes, tokensText] = await Promise.all([
      fetchCachedBuffer(modelUrl, (loaded, total, percent, fromCache) =>
        self.postMessage({
          type: 'model-progress',
          requestId,
          filename: 'model.int8.onnx',
          loaded,
          total,
          percent,
          fromCache,
        })),
      fetchCachedText(tokensUrl),
    ]);

    const info = runtime.load(modelRes.buffer, tokensText);
    const cacheState = modelRes.fromCache ? 'hit' : (modelRes.cacheSaved ? 'saved' : 'none');
    loadedInfo = { ...info, fromCache: modelRes.fromCache, cacheState };
    loadedModelRoot = modelRoot;
    self.postMessage({ type: 'model-state', requestId, key: 'asr', state: 'ready' });
    return loadedInfo;
  } catch (error) {
    self.postMessage({ type: 'model-state', requestId, key: 'asr', state: 'error', message: error.message });
    throw error;
  }
}

self.onmessage = async ({ data }) => {
  const requestId = data?.requestId;
  try {
    if (data.type === 'configure') {
      const next = normalizeRoot(data.modelRoot);
      if (next !== modelRoot) {
        modelRoot = next;
        loadedInfo = null;
        loadedModelRoot = null;
      }
      self.postMessage({ type: 'configured', modelRoot });
      return;
    }
    if (data.type === 'prepare') {
      const info = await ensureLoaded({ allowFp16: data.allowFp16 }, requestId);
      self.postMessage({ type: 'result', requestId, data: { ready: true, ...info } });
      return;
    }
    if (data.type === 'recognize') {
      await ensureLoaded({}, requestId);
      const samples = new Float32Array(data.samples);
      if (!samples.length || samples.length > 960000) throw new Error('音频长度需在 60 秒以内');
      const res = runtime.recognize(samples, data.language || 'auto', true);
      self.postMessage({
        type: 'result',
        requestId,
        data: {
          text: res.text,
          elapsedMs: Math.round(res.inferMs),
          inferMs: Math.round(res.inferMs),
          fbankMs: Math.round(res.fbankMs),
        },
      });
      return;
    }
    throw new Error(`不支持的操作：${data.type}`);
  } catch (error) {
    self.postMessage({
      type: 'request-error',
      requestId,
      message: error?.message || String(error),
    });
  }
};

// 启动时探测 OffscreenCanvas + WebGL2 + RGBA32F FBO 支持
try {
  const probe = new WebGLSenseVoiceRuntime();
  const info = probe.initContext();
  self.postMessage({ type: 'runtime-ready', backend: 'webgl2', ...info });
} catch (error) {
  self.postMessage({ type: 'runtime-error', message: error?.message || String(error) });
}
