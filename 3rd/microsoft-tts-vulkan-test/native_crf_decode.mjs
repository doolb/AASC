import { nativeCrfContextFeatures } from './native_crf_context.mjs';
const f = Math.fround;
/** 原单词 CRF 解码路径；不冒充多词序列 Viterbi 或韵律边界模型。 */
export function nativeCrfSinglePrediction(scores, labels) {
  if (!Array.isArray(scores) || scores.length < 1 || scores.length > 256 || !Array.isArray(labels) ||
      labels.length !== scores.length || labels.some((label) => typeof label !== 'string' || !label || label.length > 1024 || label.includes('\0')) ||
      scores.some((score) => typeof score !== 'number' || !Number.isFinite(f(score)))) throw new Error('原CRF解码输入无效');
  let best = 0, partition = f(scores[0]);
  const values = scores.map(f);
  for (let index = 1; index < values.length; index += 1) {
    const value = values[index], maximum = Math.max(partition, value), delta = Math.min(partition, value) - maximum;
    partition = f(delta <= -50 ? maximum : maximum + Math.log(1 + Math.exp(delta)));
    if (value > values[best]) best = index;
  }
  return { index: best, label: labels[best], confidence: f(Math.exp(f(values[best] - partition))) };
}
export function predictNativeCrfWord(model, words, index) {
  const features = nativeCrfContextFeatures(model, words, index);
  const indices = features.map((feature) => feature.index);
  if (!Array.isArray(model.labels) || typeof model.scoreUnigram !== 'function') throw new Error('原CRF模型无效');
  const scores = model.labels.map((label, at) => model.scoreUnigram(indices, at));
  return { ...nativeCrfSinglePrediction(scores, model.labels), scores };
}
/** 原多音字回填入口的门槛；音素转换与 scope 修改仍由上游完成。 */
export function selectNativeCrfPronunciation(prediction) {
  if (!prediction || typeof prediction.label !== 'string' || !prediction.label || prediction.label.length > 1024 || prediction.label.includes('\0') ||
      !Number.isFinite(prediction.confidence) || prediction.confidence < 0 || prediction.confidence > 1) throw new Error('原CRF候选无效');
  return f(prediction.confidence) > 0.6 ? prediction.label.replaceAll('%', ' ') : null;
}
