import { downmixAudioBuffer, encodePcm16Wav, mergeFloatChunks, resampleMono, validateSamples } from './audio-utils.mjs';
import { createWorkerClient } from './worker-client.mjs';
import { createVad } from './vad.mjs';

const elements = {
  backendBtn: document.getElementById('backendBtn'),
  runtimeBadge: document.getElementById('runtimeBadge'),
  asrMeta: document.getElementById('asrMeta'),
  modelRootInput: document.getElementById('modelRootInput'),
  modelRootNote: document.getElementById('modelRootNote'),
  checkModelsButton: document.getElementById('checkModelsButton'),
  applyModelRootButton: document.getElementById('applyModelRootButton'),
  modelGrid: document.getElementById('modelGrid'),
  modelProgress: document.getElementById('modelProgress'),
  audioFileInput: document.getElementById('audioFileInput'),
  recordButton: document.getElementById('recordButton'),
  downloadAudioButton: document.getElementById('downloadAudioButton'),
  audioStatus: document.getElementById('audioStatus'),
  audioPlayer: document.getElementById('audioPlayer'),
  languageSelect: document.getElementById('languageSelect'),
  recognizeButton: document.getElementById('recognizeButton'),
  asrResult: document.getElementById('asrResult'),
  speakerNameInput: document.getElementById('speakerNameInput'),
  speakerCountSelect: document.getElementById('speakerCountSelect'),
  registerButton: document.getElementById('registerButton'),
  singleTestButton: document.getElementById('singleTestButton'),
  multiTestButton: document.getElementById('multiTestButton'),
  fastMultiTestButton: document.getElementById('fastMultiTestButton'),
  clearSpeakersButton: document.getElementById('clearSpeakersButton'),
  speakerList: document.getElementById('speakerList'),
  speakerModelInfo: document.getElementById('speakerModelInfo'),
  voiceprintResult: document.getElementById('voiceprintResult'),
  mic: document.getElementById('mic'),
  hint: document.getElementById('hint'),
  retry: document.getElementById('retry'),
  vadStatus: document.getElementById('vadStatus'),
  vadFill: document.getElementById('vadFill'),
};

const MODEL_URLS = [
  { key: 'sensevoice', label: 'SenseVoice INT8 + tokens', files: ['sensevoice/model.int8.onnx', 'sensevoice/tokens.txt'] },
  { key: 'voiceprint', label: '3D-Speaker ERes2Net base FP32', files: ['voiceprint/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx'] },
  { key: 'diarization', label: 'Pyannote segmentation INT8', files: ['voiceprint/pyannote_segmentation_3_0_int8.onnx'] },
];

const supportsWebGLWorker = typeof OffscreenCanvas !== 'undefined';
const queryBackend = (() => {
  try { return new URLSearchParams(window.location?.search || '').get('backend'); } catch { return null; }
})();

let activeBackend = queryBackend === 'wasm' ? 'wasm' : (queryBackend === 'webgl' || supportsWebGLWorker ? 'webgl' : 'wasm');
let fallbackAttempted = false;
let gpuRenderer = '';
let gpuOptLabel = '';
let webglReady = false;
let wasmReady = false;
let asrPrepared = false;
let preparingAsr = false;

let selectedSamples = null;
let selectedAudioName = '';
let audioObjectUrl = null;
let recording = false;
let listening = false;
let recordChunks = [];
let recordContext = null;
let recordStream = null;
let recordSource = null;
let recordProcessor = null;
let recordMute = null;
let recordStartedAt = 0;
let recordTimer = null;
let vad = null;
let lastVisualUpdate = 0;
let busy = false;

let webglClient = null;
let wasmClient = null;

function defaultModelRoot() {
  return new URL('/mnt/aimodel/', window.location.origin).href;
}

function isAsrBackendReady() {
  return activeBackend === 'webgl' ? webglReady : wasmReady;
}

function setRuntimeState(state, message) {
  elements.runtimeBadge.textContent = message;
  elements.runtimeBadge.classList.toggle('ready', state === 'ready');
  elements.runtimeBadge.classList.toggle('error', state === 'error');
}

function updateBackendButton() {
  elements.backendBtn.textContent = activeBackend === 'webgl' ? '后端：WebGL2 Shader (GPU)' : '后端：WASM (CPU)';
  elements.backendBtn.disabled = busy || preparingAsr;
  elements.asrMeta.textContent = activeBackend === 'webgl'
    ? `WebGL2 ${gpuOptLabel || 'MRT4'} · ${gpuRenderer || 'GPU'}`
    : 'WASM CPU · 本地处理';
}

function setBusyState(value) {
  busy = value;
  updateControls();
}

function updateControls() {
  const hasAudio = selectedSamples instanceof Float32Array && selectedSamples.length > 0;
  const canRecognize = isAsrBackendReady() && !busy && !preparingAsr && !recording && hasAudio;
  const canVoiceprint = wasmReady && !busy && !recording && !listening && hasAudio;

  elements.recognizeButton.disabled = !canRecognize;
  for (const button of [elements.registerButton, elements.singleTestButton, elements.multiTestButton, elements.fastMultiTestButton]) {
    button.disabled = !canVoiceprint;
  }
  elements.checkModelsButton.disabled = busy || preparingAsr;
  elements.applyModelRootButton.disabled = busy || preparingAsr;
  elements.clearSpeakersButton.disabled = busy || elements.speakerList.textContent === '无';
  elements.downloadAudioButton.disabled = !hasAudio || recording;
  elements.audioFileInput.disabled = recording || busy;
  elements.recordButton.disabled = busy || listening;
  elements.recordButton.textContent = recording ? '停止录音' : '手动录音';
  elements.mic.disabled = !isAsrBackendReady() || preparingAsr || recording;
  updateBackendButton();
}

function updateSpeakerList(names = [], embeddingDim = 0) {
  elements.speakerList.textContent = names.length ? names.join('、') : '无';
  elements.speakerModelInfo.textContent = embeddingDim
    ? `embedding ${embeddingDim} 维 · 匹配阈值 0.50 · 仅当前页面内存`
    : '阈值 0.50 · 尚未加载模型';
  updateControls();
}

function setModelCard(key, text, state = '') {
  const card = elements.modelGrid.querySelector(`[data-model="${key}"] strong`);
  if (!card) return;
  card.textContent = text;
  card.classList.toggle('ready', state === 'ready');
  card.classList.toggle('error', state === 'error');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '未知大小';
  const mib = bytes / 1024 / 1024;
  return mib >= 1024 ? `${(mib / 1024).toFixed(2)} GiB` : `${mib.toFixed(1)} MiB`;
}

function normalizeModelRoot(value) {
  const input = value.trim() || defaultModelRoot();
  const url = new URL(input, window.location.origin);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('模型路径必须使用 HTTP 或 HTTPS');
  url.search = '';
  url.hash = '';
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function setAudio(blob, name, samples) {
  if (audioObjectUrl) URL.revokeObjectURL(audioObjectUrl);
  audioObjectUrl = URL.createObjectURL(blob);
  elements.audioPlayer.src = audioObjectUrl;
  elements.audioPlayer.hidden = false;
  selectedSamples = samples;
  selectedAudioName = name;
  const seconds = samples.length / 16000;
  elements.audioStatus.textContent = `${name} · ${seconds.toFixed(2)} 秒 · 16 kHz 单声道 · 本地处理`;
  updateControls();
}

async function decodeAudioFile(file) {
  if (!file) return;
  if (!/\.wav$/i.test(file.name) && file.type !== 'audio/wav' && file.type !== 'audio/x-wav') {
    throw new Error('当前只接受 WAV 音频');
  }
  const context = new AudioContext();
  try {
    const fileBytes = await file.arrayBuffer();
    const audioBuffer = await context.decodeAudioData(fileBytes.slice(0));
    const samples = downmixAudioBuffer(audioBuffer);
    validateSamples(samples);
    setAudio(new Blob([fileBytes], { type: 'audio/wav' }), file.name, samples);
  } finally {
    await context.close();
  }
}

async function releaseAudioCapture() {
  if (recordTimer) clearInterval(recordTimer);
  recordTimer = null;
  if (recordProcessor) {
    recordProcessor.onaudioprocess = null;
    recordProcessor.disconnect();
    recordProcessor = null;
  }
  recordSource?.disconnect();
  recordSource = null;
  recordMute?.disconnect();
  recordMute = null;
  for (const track of recordStream?.getTracks() || []) track.stop();
  recordStream = null;
  if (recordContext && recordContext.state !== 'closed') await recordContext.close();
  recordContext = null;
}

// 1. 手动录音模式（适用于声纹注册或长音频录制）
function updateRecordClock() {
  const seconds = Math.min(60, Math.floor((performance.now() - recordStartedAt) / 1000));
  elements.audioStatus.textContent = `正在录音 · ${seconds}/60 秒 · 采样率 ${recordContext?.sampleRate || 0} Hz`;
  if (seconds >= 60) stopManualRecording();
}

async function startManualRecording() {
  if (listening) await stopVadListening();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前页面没有麦克风录音能力；请使用 HTTPS 或 localhost');
  recordStream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  recordContext = new AudioContext();
  recordSource = recordContext.createMediaStreamSource(recordStream);
  recordProcessor = recordContext.createScriptProcessor(4096, 1, 1);
  recordMute = recordContext.createGain();
  recordMute.gain.value = 0;
  recordChunks = [];
  recordProcessor.onaudioprocess = (event) => {
    recordChunks.push(event.inputBuffer.getChannelData(0).slice());
  };
  recordSource.connect(recordProcessor);
  recordProcessor.connect(recordMute);
  recordMute.connect(recordContext.destination);
  recording = true;
  recordStartedAt = performance.now();
  recordTimer = setInterval(updateRecordClock, 250);
  elements.audioStatus.textContent = '正在手动录音 · 0/60 秒';
  updateControls();
}

async function stopManualRecording() {
  if (!recording) return;
  recording = false;
  const sourceRate = recordContext?.sampleRate || 16000;
  const chunks = recordChunks;
  recordChunks = [];
  try {
    await releaseAudioCapture();
    const samples = resampleMono(mergeFloatChunks(chunks), sourceRate);
    validateSamples(samples);
    setAudio(encodePcm16Wav(samples), 'microphone-recording.wav', samples);
  } catch (error) {
    elements.audioStatus.textContent = `录音失败：${error.message}`;
  } finally {
    updateControls();
  }
}

// 2. 日光圆形 VAD 自动聆听模式（说话停顿 500ms 自动识别并同步写入当前音频）
function renderVad(detected, now) {
  if (now - lastVisualUpdate < 80 && !detected.finished) return;
  lastVisualUpdate = now;
  elements.vadFill.style.height = `${Math.min(100, detected.rms * 1000)}%`;
  if (detected.finished) {
    const labels = { short: '语音不足 300ms · 已丢弃', silence: '静音达到 500ms · 已截止', limit: '达到 59 秒 · 已截止' };
    elements.vadStatus.textContent = labels[detected.reason];
  } else if (!detected.active) {
    elements.vadStatus.textContent = '等待语音 · 静音 500ms 截止';
  } else if (detected.voiced) {
    elements.vadStatus.textContent = `正在说话 ${Math.floor(detected.speechMs)}ms · 最短 300ms`;
  } else {
    elements.vadStatus.textContent = `静音截止倒计时 ${Math.ceil(detected.remainingMs)}ms · 语音 ${Math.floor(detected.speechMs)}ms`;
  }
}

async function stopVadListening() {
  if (!listening) return;
  listening = false;
  elements.mic.classList.remove('active');
  elements.mic.setAttribute('aria-label', '开始聆听');
  elements.hint.textContent = '轻触开始聆听';
  await releaseAudioCapture();
  vad = null;
  elements.vadFill.style.height = '0%';
  elements.vadStatus.textContent = '语音 ≥ 300ms · 静音 500ms 截止';
  elements.audioStatus.textContent = '已停止聆听';
  updateControls();
}

async function startVadListening() {
  if (!isAsrBackendReady()) throw new Error('识别引擎尚未就绪');
  if (recording) await stopManualRecording();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('麦克风需要 HTTPS 或 localhost');
  if (!asrPrepared && activeBackend === 'webgl') {
    await prepareWebGLModel();
  }
  recordStream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false },
  });
  recordContext = new AudioContext();
  recordSource = recordContext.createMediaStreamSource(recordStream);
  recordProcessor = recordContext.createScriptProcessor(2048, 1, 1);
  recordMute = recordContext.createGain();
  recordMute.gain.value = 0;
  recordSource.connect(recordProcessor);
  recordProcessor.connect(recordMute);
  recordMute.connect(recordContext.destination);
  vad = createVad(recordContext.sampleRate);
  listening = true;
  elements.mic.classList.add('active');
  elements.mic.setAttribute('aria-label', '停止聆听');
  elements.hint.textContent = '正在聆听，轻触停止';
  elements.audioStatus.textContent = '等待语音';
  updateControls();

  recordProcessor.onaudioprocess = (event) => {
    if (!listening || busy) return;
    const now = performance.now();
    const detected = vad.push(event.inputBuffer.getChannelData(0).slice(), now);
    renderVad(detected, now);
    if (detected.voiced) elements.audioStatus.textContent = '正在听你说';
    if (detected.finished && detected.segment) {
      const samples = resampleMono(mergeFloatChunks(detected.segment), recordContext.sampleRate);
      try {
        validateSamples(samples);
        setAudio(encodePcm16Wav(samples), 'vad-recording.wav', samples);
        runAsrRecognize(samples).catch(() => {});
      } catch (err) {
        elements.audioStatus.textContent = err.message;
      }
    } else if (detected.finished) {
      elements.audioStatus.textContent = '等待语音';
    }
  };
}

async function checkModelUrls() {
  const root = normalizeModelRoot(elements.modelRootInput.value);
  elements.modelRootInput.value = root.href;
  const sameOrigin = root.origin === window.location.origin;
  elements.modelRootNote.textContent = sameOrigin
    ? '同源路径；模型首次推理或预热时自动下载并写入浏览器本地缓存。'
    : '跨源模型路径需要服务器允许浏览器 CORS 请求。';
  elements.modelProgress.textContent = '正在检查模型文件…';
  for (const model of MODEL_URLS) setModelCard(model.key, '检查中');

  const outcomes = await Promise.all(MODEL_URLS.map(async (model) => {
    const results = await Promise.all(model.files.map(async (file) => {
      const url = new URL(file, root);
      try {
        const response = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        return { ok: response.ok, status: response.status, size: response.headers.get('content-length') };
      } catch (error) {
        return { ok: false, status: 0, message: error.message };
      }
    }));
    const ok = results.every((result) => result.ok);
    const size = results.reduce((total, result) => total + Number(result.size || 0), 0);
    return { ...model, ok, size, results };
  }));

  for (const outcome of outcomes) {
    setModelCard(
      outcome.key,
      outcome.ok ? `可访问 · ${formatBytes(outcome.size)}` : `检查失败 · HTTP ${outcome.results.find((result) => !result.ok)?.status || '网络错误'}`,
      outcome.ok ? 'ready' : 'error'
    );
  }
  elements.modelProgress.textContent = '路径检查完成。点击底部麦克风或选择 WAV 即可开始识别。';
}

function renderSegments(segments) {
  if (!segments?.length) return '（没有可展示的多人分段）';
  return segments.map((segment, index) => {
    const time = `${Number(segment.start).toFixed(2)}–${Number(segment.end).toFixed(2)}s`;
    const score = Number.isFinite(segment.similarityScore) ? ` · 相似度 ${segment.similarityScore.toFixed(3)}` : '';
    const speaker = segment.speaker || '未匹配';
    const text = segment.text || '（未识别到文字）';
    return `${index + 1}. ${time} · cluster ${segment.clusterId} · ${speaker}${score}\n   ${text}${segment.error ? `\n   错误：${segment.error}` : ''}`;
  }).join('\n');
}

function formatVoiceprintResult(result) {
  const rows = [
    `模式：${result.mode}`,
    `识别文本：${result.text || '（未识别到文字）'}`,
    `总耗时：${result.elapsedMs ?? 0} ms`,
    `声纹耗时：${result.embeddingMs ?? 0} ms · 维度：${result.embeddingDim ?? 0}`,
  ];
  if (result.diarizationMs !== undefined) rows.push(`分段耗时：${result.diarizationMs} ms`);
  if (result.asrMs !== undefined) rows.push(`ASR 耗时：${result.asrMs} ms`);
  if (result.matchedSpeaker) rows.push(`匹配：${result.matchedSpeaker} · 相似度 ${Number(result.similarityScore).toFixed(3)} · 阈值 ${result.threshold.toFixed(2)}`);
  if (result.segments?.length) rows.push('', '分段结果：', renderSegments(result.segments));
  return rows.join('\n');
}

async function prepareWebGLModel() {
  if (!webglClient || !webglReady || preparingAsr || asrPrepared) return;
  preparingAsr = true;
  elements.retry.hidden = true;
  elements.hint.textContent = '正在加载 WebGL2 GPU 模型…';
  elements.audioStatus.textContent = '正在加载 SenseVoice 模型到 WebGL2 GPU…';
  setRuntimeState('pending', 'GPU 模型加载中');
  updateControls();
  try {
    const info = await webglClient.request('prepare');
    if (info?.renderer) gpuRenderer = info.renderer;
    if (info?.optLabel) gpuOptLabel = info.optLabel;
    asrPrepared = true;
    const cacheTag = info?.fromCache ? '本地缓存' : (info?.cacheState === 'saved' ? '已缓存' : '');
    const metaParts = [gpuOptLabel || 'MRT4', cacheTag, info?.totalLoadMs ? `${Math.round(info.totalLoadMs)}ms` : ''].filter(Boolean);
    setRuntimeState('ready', `GPU 就绪 (${metaParts.join(' · ')})`);
    elements.audioStatus.textContent = `就绪 · WebGL2 ${gpuOptLabel || 'MRT4'} (${gpuRenderer || 'GPU'})`;
    elements.hint.textContent = '轻触开始聆听';
  } catch (error) {
    if (!fallbackAttempted && queryBackend !== 'webgl') {
      fallbackAttempted = true;
      activeBackend = 'wasm';
      elements.audioStatus.textContent = `WebGL2 加载失败（${error.message}），已自动回退 WASM CPU`;
      setRuntimeState(wasmReady ? 'ready' : 'pending', wasmReady ? 'WASM CPU 就绪' : 'WASM 初始化中');
      elements.hint.textContent = wasmReady ? '轻触开始聆听' : '正在准备 WASM 引擎';
    } else {
      setRuntimeState('error', '模型加载失败');
      elements.audioStatus.textContent = `模型加载失败：${error.message}`;
      elements.hint.textContent = '请检查网络或模型路径后重试';
      elements.retry.hidden = false;
    }
  } finally {
    preparingAsr = false;
    updateControls();
  }
}

async function runAsrRecognize(samplesOverride = null) {
  const samples = samplesOverride || selectedSamples;
  if (!samples) throw new Error('请先选择 WAV 或完成录音');
  validateSamples(samples);
  setBusyState(true);
  elements.audioStatus.textContent = '正在识别…';
  if (listening) elements.vadStatus.textContent = '已截止 · 正在识别';
  const transferSamples = samples.slice();
  const language = elements.languageSelect.value;
  const t0 = performance.now();
  try {
    const targetClient = activeBackend === 'webgl' && webglReady ? webglClient : wasmClient;
    const result = await targetClient.request('recognize', {
      language,
      samples: transferSamples.buffer,
    }, [transferSamples.buffer]);
    const elapsed = Number.isFinite(result.inferMs) ? result.inferMs : (Number.isFinite(result.elapsedMs) ? result.elapsedMs : Math.round(performance.now() - t0));
    const tag = activeBackend === 'webgl' && webglReady ? 'WebGL2 GPU' : 'WASM CPU';
    elements.asrResult.textContent = result.text || '（未识别到文字）';
    elements.audioStatus.textContent = listening
      ? `等待语音 · 上次 ${elapsed} ms (${tag})`
      : `识别完成 · ${elapsed} ms (${tag})`;
    elements.vadStatus.textContent = listening ? '等待语音 · 静音 500ms 截止' : '语音 ≥ 300ms · 静音 500ms 截止';
    elements.modelProgress.textContent = `本次 SenseVoice 识别完成：${elapsed} ms (${tag})`;
    return result;
  } catch (error) {
    elements.asrResult.textContent = `识别失败：${error.message}`;
    elements.audioStatus.textContent = `识别失败：${error.message}`;
    throw error;
  } finally {
    setBusyState(false);
  }
}

async function runVoiceprintRequest(type, payload) {
  if (!selectedSamples) throw new Error('请先选择 WAV 或完成录音');
  validateSamples(selectedSamples);
  setBusyState(true);
  elements.voiceprintResult.textContent = '正在加载声纹模型并运行…';
  elements.modelProgress.textContent = 'WASM Worker 正在处理声纹请求…';
  const transferSamples = selectedSamples.slice();
  try {
    const result = await wasmClient.request(type, {
      ...payload,
      samples: transferSamples.buffer,
    }, [transferSamples.buffer]);
    if (result.speakers) {
      updateSpeakerList(result.speakers, result.embeddingDim || Number(elements.speakerModelInfo.textContent.match(/embedding (\d+)/)?.[1]) || 0);
    }
    elements.voiceprintResult.textContent = formatVoiceprintResult(result);
    elements.modelProgress.textContent = '本次声纹测试完成；模型保留在当前 Worker 内存中。';
    return result;
  } catch (error) {
    elements.voiceprintResult.textContent = `测试失败：${error.message}`;
    elements.modelProgress.textContent = `推理失败：${error.message}`;
    throw error;
  } finally {
    setBusyState(false);
  }
}

function handleModelEvents(message) {
  if (message.type === 'model-progress') {
    if (message.fromCache) {
      elements.modelProgress.textContent = `${message.filename || 'model'} · 从本地缓存极速读取`;
    } else {
      const progress = message.total
        ? `${message.filename} · ${formatBytes(message.loaded)} / ${formatBytes(message.total)} · ${message.percent}%`
        : `${message.filename} · 已下载 ${formatBytes(message.loaded)}`;
      elements.modelProgress.textContent = progress;
    }
    return true;
  }
  if (message.type === 'model-state') {
    const labels = { asr: 'SenseVoice', speaker: '3D-Speaker base', diarization: 'Pyannote INT8' };
    const cardKey = message.key === 'asr' ? 'sensevoice' : message.key === 'speaker' ? 'voiceprint' : 'diarization';
    const labelsByState = { loading: '加载中…', ready: '已加载', error: '加载失败' };
    setModelCard(cardKey, labelsByState[message.state] || '待加载', message.state);
    if (message.message) elements.modelProgress.textContent = `${labels[message.key]}：${message.message}`;
    return true;
  }
  return false;
}

function initWorkers() {
  const root = defaultModelRoot();
  elements.modelRootInput.value = root;

  // 1. WASM Worker（始终启动以提供声纹测试与 CPU 回退）
  wasmClient = createWorkerClient(new URL('./asr-worker.js?v=20261203-sunlight', import.meta.url), (message) => {
    if (handleModelEvents(message)) return;
    if (message.type === 'runtime-ready') {
      wasmReady = true;
      wasmClient.request('status').then((status) => updateSpeakerList(status.registeredSpeakers, status.embeddingDim)).catch(() => {});
      if (activeBackend === 'wasm') {
        setRuntimeState('ready', 'WASM CPU 就绪');
        elements.audioStatus.textContent = '就绪 · WASM CPU（可点底部按钮聆听或选择 WAV）';
        elements.hint.textContent = '轻触开始聆听';
      }
      updateControls();
      return;
    }
    if (message.type === 'runtime-error' || message.type === 'worker-error') {
      if (activeBackend === 'wasm') {
        setRuntimeState('error', 'WASM 初始化失败');
        elements.audioStatus.textContent = message.message || 'WASM Worker 启动失败';
        elements.retry.hidden = false;
      }
      return;
    }
    if (message.type === 'speaker-list') updateSpeakerList(message.names, message.embeddingDim);
    if (message.type === 'busy-state') setBusyState(message.busy);
    if (message.type === 'configured') elements.modelRootNote.textContent = `已应用模型目录：${message.modelRoot}`;
  });
  wasmClient.send('configure', { modelRoot: root });

  // 2. WebGL2 GPU Worker（默认优先用于 SenseVoice 推理）
  if (supportsWebGLWorker && queryBackend !== 'wasm') {
    webglClient = createWorkerClient(
      new URL('./webgl-worker.js?v=20261203-sunlight', import.meta.url),
      (message) => {
        if (handleModelEvents(message)) return;
        if (message.type === 'runtime-ready') {
          webglReady = true;
          if (message.renderer) gpuRenderer = message.renderer;
          if (message.optLabel) gpuOptLabel = message.optLabel;
          updateBackendButton();
          if (activeBackend === 'webgl') {
            prepareWebGLModel();
          }
          updateControls();
          return;
        }
        if (message.type === 'runtime-error' || message.type === 'worker-error') {
          webglReady = false;
          if (activeBackend === 'webgl' && !fallbackAttempted && queryBackend !== 'webgl') {
            fallbackAttempted = true;
            activeBackend = 'wasm';
            elements.audioStatus.textContent = `WebGL2 不可用（${message.message || '已回退'}），正在使用 WASM CPU`;
            setRuntimeState(wasmReady ? 'ready' : 'pending', wasmReady ? 'WASM CPU 就绪' : 'WASM 初始化中');
            elements.hint.textContent = wasmReady ? '轻触开始聆听' : '正在准备 WASM 引擎';
            updateControls();
          }
        }
      },
      { type: 'module' }
    );
    webglClient.send('configure', { modelRoot: root });
  } else {
    activeBackend = 'wasm';
    updateControls();
  }

  checkModelUrls().catch((error) => {
    elements.modelProgress.textContent = `模型路径检查失败：${error.message}`;
  });
}

initWorkers();

// 后端切换按钮（WebGL2 GPU <-> WASM CPU）
elements.backendBtn.addEventListener('click', async () => {
  if (busy || preparingAsr) return;
  if (listening) await stopVadListening();
  fallbackAttempted = true;
  if (activeBackend === 'webgl') {
    activeBackend = 'wasm';
    setRuntimeState(wasmReady ? 'ready' : 'pending', wasmReady ? 'WASM CPU 就绪' : 'WASM 初始化中');
    elements.audioStatus.textContent = wasmReady ? '已切换至 WASM CPU 后端' : '正在等待 WASM 初始化…';
    elements.hint.textContent = wasmReady ? '轻触开始聆听' : '正在准备模型';
    updateControls();
  } else {
    if (!supportsWebGLWorker || !webglClient) {
      elements.audioStatus.textContent = '当前浏览器不支持 OffscreenCanvas WebGL2';
      return;
    }
    activeBackend = 'webgl';
    updateControls();
    if (!asrPrepared) {
      await prepareWebGLModel();
    } else {
      setRuntimeState('ready', `GPU 就绪 (${gpuOptLabel || 'MRT4'})`);
      elements.audioStatus.textContent = `已切换至 WebGL2 ${gpuOptLabel || 'MRT4'} (${gpuRenderer || 'GPU'})`;
      elements.hint.textContent = '轻触开始聆听';
    }
  }
});

elements.retry.addEventListener('click', () => {
  if (activeBackend === 'webgl' && webglReady) prepareWebGLModel();
  else window.location.reload();
});

elements.mic.addEventListener('click', async () => {
  elements.mic.disabled = true;
  try {
    if (listening) await stopVadListening();
    else await startVadListening();
  } catch (error) {
    await stopVadListening();
    elements.audioStatus.textContent = `麦克风不可用：${error.message}`;
  } finally {
    updateControls();
  }
});

elements.audioFileInput.addEventListener('change', async () => {
  const file = elements.audioFileInput.files?.[0];
  if (!file) return;
  if (listening) await stopVadListening();
  elements.audioStatus.textContent = `正在解码：${file.name}`;
  try {
    await decodeAudioFile(file);
    elements.voiceprintResult.textContent = '音频已就绪，可注册或进行声纹测试。';
    if (isAsrBackendReady() && !busy && !preparingAsr) {
      await runAsrRecognize();
    }
  } catch (error) {
    selectedSamples = null;
    elements.audioStatus.textContent = `音频读取失败：${error.message}`;
  } finally {
    elements.audioFileInput.value = '';
    updateControls();
  }
});

elements.recordButton.addEventListener('click', async () => {
  try {
    if (recording) await stopManualRecording();
    else await startManualRecording();
  } catch (error) {
    recording = false;
    await releaseAudioCapture();
    elements.audioStatus.textContent = `麦克风不可用：${error.message}`;
    updateControls();
  }
});

elements.downloadAudioButton.addEventListener('click', () => {
  if (!selectedSamples) return;
  const url = URL.createObjectURL(encodePcm16Wav(selectedSamples));
  const link = document.createElement('a');
  link.href = url;
  link.download = selectedAudioName && /\.wav$/i.test(selectedAudioName) ? selectedAudioName : 'asr-audio.wav';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

elements.applyModelRootButton.addEventListener('click', async () => {
  try {
    const root = normalizeModelRoot(elements.modelRootInput.value);
    elements.modelRootInput.value = root.href;
    asrPrepared = false;
    wasmClient?.send('configure', { modelRoot: root.href });
    webglClient?.send('configure', { modelRoot: root.href });
    updateSpeakerList([], 0);
    await checkModelUrls();
    if (activeBackend === 'webgl' && webglReady) {
      await prepareWebGLModel();
    }
  } catch (error) {
    elements.modelRootNote.textContent = `路径无效：${error.message}`;
  }
});

elements.checkModelsButton.addEventListener('click', () => {
  checkModelUrls().catch((error) => {
    elements.modelProgress.textContent = `模型路径检查失败：${error.message}`;
  });
});

elements.recognizeButton.addEventListener('click', () => {
  runAsrRecognize().catch(() => {});
});

elements.registerButton.addEventListener('click', () => {
  const name = elements.speakerNameInput.value.trim();
  if (!name) {
    elements.voiceprintResult.textContent = '请输入注册名称';
    return;
  }
  runVoiceprintRequest('register', { name }).catch(() => {});
});

elements.singleTestButton.addEventListener('click', () => {
  runVoiceprintRequest('voiceprintTest', {
    mode: 'SHERPA_SINGLE',
    language: elements.languageSelect.value,
    speakerCount: 0,
  }).catch(() => {});
});

elements.multiTestButton.addEventListener('click', () => {
  runVoiceprintRequest('voiceprintTest', {
    mode: 'SHERPA_MULTI',
    language: elements.languageSelect.value,
    speakerCount: Number(elements.speakerCountSelect.value || 0),
  }).catch(() => {});
});

elements.fastMultiTestButton.addEventListener('click', () => {
  runVoiceprintRequest('voiceprintTest', {
    mode: 'SHERPA_MULTI_FAST',
    language: elements.languageSelect.value,
    speakerCount: Number(elements.speakerCountSelect.value || 0),
  }).catch(() => {});
});

elements.clearSpeakersButton.addEventListener('click', async () => {
  setBusyState(true);
  try {
    await wasmClient.request('clearSpeakers');
    elements.voiceprintResult.textContent = '已清空当前页面内存中的临时注册声纹。';
  } catch (error) {
    elements.voiceprintResult.textContent = `清空失败：${error.message}`;
  } finally {
    setBusyState(false);
  }
});

window.addEventListener('pagehide', () => {
  stopVadListening().catch(() => {});
  releaseAudioCapture().catch(() => {});
  wasmClient?.terminate();
  webglClient?.terminate();
});
