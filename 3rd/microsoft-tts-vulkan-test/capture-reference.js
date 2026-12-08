// 仅为对照采集启动隔离的 Wine worker；独立 CPU 推理不使用 Wine。
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { createHash } = require('crypto');

const project = __dirname;
const source = path.resolve(project, '../tts-server');
const sourceBin = path.join(source, 'wine/bin');
const rawSsml = process.argv.includes('--raw-ssml');
const traceWordChain = process.argv.includes('--word-chain');
const probeSpellout = process.argv.includes('--spellout-probe');
const probeSpellDecision = process.argv.includes('--spellout-decision-probe');
const probeMixlingual = process.argv.includes('--mixlingual-probe');
const encoderCallsite = process.argv.includes('--encoder-callsite');
const traceCaseQuote = process.argv.includes('--case-quote-pipeline');
const traceFullFrontend=process.argv.includes('--full-frontend-trace');
const traceCompoundKindQuote = process.argv.includes('--compound-kind-quote-pipeline');
const traceCaseKindQuote = process.argv.includes('--case-kind-quote-pipeline') || traceCompoundKindQuote || traceFullFrontend;
const traceCasePronunciation = process.argv.includes('--case-pronunciation-trace') || probeSpellout || probeSpellDecision || probeMixlingual || traceCaseQuote;
if (probeSpellDecision && (probeSpellout || probeMixlingual || traceCaseQuote)) throw new Error('不能同时启用多种拼读探针');
if (probeSpellout && probeMixlingual) throw new Error('不能同时启用两种词典人工探针');
if (traceCaseQuote && (probeSpellout || probeMixlingual)) throw new Error('组合追踪不能同时启用词典人工探针');
const traceNeDetector = process.argv.includes('--ne-detector');
const traceNormalizer = process.argv.includes('--normalizer');
const traceNormalizerCalls = process.argv.includes('--normalizer-trace');
const tracePostWordbreaker = process.argv.includes('--post-wordbreaker');
const tracePostMatch = process.argv.includes('--post-wordbreaker-match');
const probePostTemplate = process.argv.includes('--post-template');
const probePostValidation = process.argv.includes('--post-validation');
const probeSilenceDuration = process.argv.includes('--silence-duration');
const probePreviousWord = process.argv.includes('--previous-word');
const probePunctuationBreak = process.argv.includes('--punctuation-break');
const tracePunctuationChain = process.argv.includes('--punctuation-chain');
const probeCrossPronMap = process.argv.includes('--cross-pron-map-probe');
const probePronMap = process.argv.includes('--pron-map-probe') || probeCrossPronMap;
const traceQuoteChain = process.argv.includes('--quote-chain') || probePronMap;
const probeQuoteRanges = process.argv.includes('--quote-ranges-probe');
const probeWordText = process.argv.includes('--word-text-probe');
const probeKindPrior = process.argv.includes('--kind-prior-probe');
const probeSentenceBreak = process.argv.includes('--sentence-break-probe');
const traceSentenceProducer = process.argv.includes('--sentence-producer-trace') || traceFullFrontend;
const probeKindSegment = process.argv.includes('--kind-segment-probe');
const probeKindBoundary = process.argv.includes('--kind-boundary-probe');
const traceKindContext = process.argv.includes('--kind-context-trace');
const probeKindRulesEn = process.argv.includes('--kind-rules-en');
const probeKindRules = process.argv.includes('--kind-rules-probe') || probeKindRulesEn;
const probeKindPredicate = process.argv.includes('--kind-predicate-probe');
const probeKindKeyEn = process.argv.includes('--kind-key-en');
const probeKindKey = process.argv.includes('--kind-key-probe') || probeKindKeyEn;
const traceQuoteRanges = process.argv.includes('--quote-ranges-trace');
const traceSentenceEnd = process.argv.includes('--sentence-end');
const traceBoundaryChain = process.argv.includes('--boundary-chain');
const repeatSilenceAction = process.argv.includes('--silence-action-repeat');
const specialSilenceAction = process.argv.includes('--silence-action-special');
if (repeatSilenceAction && specialSilenceAction) throw new Error('不能同时启用多种静音人工参考');
const traceSilenceAction = process.argv.includes('--silence-action') || repeatSilenceAction || specialSilenceAction;
const traceSilenceFull = process.argv.includes('--silence-full');
const tracePunctuationSilence = process.argv.includes('--punctuation-silence');
const probePostRule = process.argv.includes('--post-rule');
const tracePostRewrite = process.argv.includes('--post-rewrite');
const traceWordPipeline = process.argv.includes('--word-pipeline');
const traceProsodyPipeline = process.argv.includes('--prosody-pipeline');
const probeInputPrepare = process.argv.includes('--input-prepare');
const probeInitialZero = process.argv.includes('--initial-silence-zero-start');
const probeInitialDisabled = process.argv.includes('--initial-silence-disabled') || probeInitialZero;
const traceToneKindQuote = process.argv.includes('--tone-kind-quote-pipeline') || traceFullFrontend;
const traceKindQuotePipeline = process.argv.includes('--kind-quote-pipeline') || traceCaseKindQuote || traceToneKindQuote;
const traceKindRawPipeline = process.argv.includes('--kind-raw-pipeline') || traceKindQuotePipeline;
const traceInitialQuotePipeline = process.argv.includes('--initial-quote-pipeline');
const traceRawQuotePipeline = process.argv.includes('--raw-quote-pipeline') || traceInitialQuotePipeline;
const traceRawProsodyPipeline = process.argv.includes('--raw-prosody-pipeline') || traceRawQuotePipeline || traceKindRawPipeline;
const enabledTraces = [traceCasePronunciation, traceWordChain, traceNeDetector, traceNormalizer, traceNormalizerCalls, tracePostWordbreaker, tracePostMatch, probePostTemplate, probePostValidation, probeSilenceDuration, probePreviousWord, probePunctuationBreak, tracePunctuationChain, traceQuoteChain, probeQuoteRanges, probeWordText, probeKindKey, probeKindPredicate, probeKindRules, probeKindBoundary, probeKindSegment, probeKindPrior, probeSentenceBreak, traceKindContext, traceQuoteRanges, traceSentenceEnd, traceBoundaryChain, traceSilenceAction, traceSilenceFull, tracePunctuationSilence, probePostRule, tracePostRewrite, traceWordPipeline, traceProsodyPipeline, probeInputPrepare, traceRawProsodyPipeline, probeInitialDisabled, traceSentenceProducer && !traceFullFrontend];
if (enabledTraces.filter(Boolean).length > 1) throw new Error('不能同时启用多种隔离追踪');
if (enabledTraces.some(Boolean)) {
  const dll = path.join(sourceBin, 'Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  const digest = createHash('sha256').update(fs.readFileSync(dll)).digest('hex');
  if (digest !== '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5') throw new Error('原 DLL 与词链追踪版本不符');
}
const defaultText = probePunctuationBreak || tracePunctuationChain || traceQuoteChain || probeQuoteRanges || probeWordText || probeKindKey || probeKindPredicate || probeKindRules || probeKindBoundary || probeKindSegment || probeKindPrior || probeSentenceBreak || traceSentenceProducer || traceKindContext || traceQuoteRanges || traceSentenceEnd || traceBoundaryChain || traceSilenceAction || traceSilenceFull || tracePunctuationSilence || probeInitialDisabled ? '今天下雨，明天天晴。' : probePostValidation || probeSilenceDuration || probePreviousWord || probePostRule || tracePostRewrite || traceWordPipeline || traceProsodyPipeline || traceRawProsodyPipeline ? 'ABC 123 你好。' : traceNeDetector ? '😀测试。' : traceNormalizer || traceNormalizerCalls ? '2026年12月5日，有123个苹果。' : '你好，这是微软语音合成测试。';
const testText = process.env.AASC_TTS_TEXT === undefined ? defaultText : (traceSentenceProducer || rawSsml) ? process.env.AASC_TTS_TEXT : process.env.AASC_TTS_TEXT.trim();
const referenceLimit=rawSsml?16384:traceSentenceProducer?8192:100;
if (!testText || Array.from(testText).length > referenceLimit) throw new Error(`参考文本必须包含 1 到 ${referenceLimit} 个字符`);
const testSpeed = Number(process.env.AASC_TTS_SPEED || 0);
const testVoice = process.env.AASC_TTS_VOICE || 'Microsoft Xiaoxiao';
if (!Number.isInteger(testSpeed) || testSpeed < -10 || testSpeed > 10) throw new Error('参考语速必须为 -10 到 10 的整数');
const cacheRoot = path.join(project, '.cache');
fs.mkdirSync(cacheRoot, { recursive: true });
const outputDir = fs.mkdtempSync(path.join(cacheRoot, 'reference-'));
if (probeSentenceBreak) {
  const generated=spawnSync(process.execPath,[path.join(project,'write_sentence_break_samples.mjs'),outputDir],{encoding:'utf8'});
  if(generated.status!==0)throw new Error('人工句子样本生成失败');process.stdout.write(generated.stdout);
}
if (traceNeDetector) fs.writeFileSync(path.join(outputDir, 'ne-inputs.txt'), require('./ne_reference_samples.cjs')().join('\n') + '\n');
if (traceNormalizer) fs.writeFileSync(path.join(outputDir, 'normalizer-inputs.txt'), require('./normalizer_reference_samples.cjs')()
  .map(({ text, scope }) => `${scope}\t${text}`).join('\n') + '\n');
if (probePostTemplate) {
  const generated = spawnSync(process.execPath, [path.join(project, 'post_template_samples.mjs'), outputDir], { encoding: 'utf8' });
  if (generated.status !== 0) throw new Error(`模板参考输入生成失败：${generated.stderr || generated.error}`);
  process.stdout.write(generated.stdout);
}
if (probePostRule) {
  const generated = spawnSync(process.execPath, [path.join(project, 'post_rule_samples.mjs'), outputDir], { encoding: 'utf8' });
  if (generated.status !== 0) throw new Error(`原候选参考输入生成失败：${generated.stderr || generated.error}`);
  process.stdout.write(generated.stdout);
}
if (tracePostRewrite && process.env.AASC_POST_REWRITE_INDEX !== undefined) {
  const generated = spawnSync(process.execPath, [path.join(project, 'post_rewrite_sample.mjs'), outputDir, process.env.AASC_POST_REWRITE_INDEX], { encoding: 'utf8' });
  if (generated.status !== 0) throw new Error(`原词链参考输入生成失败：${generated.stderr || generated.error}`);
  process.stdout.write(generated.stdout);
}
if (probeInputPrepare) {
  const generated=spawnSync(process.execPath,[path.join(project,'input_prepare_samples.mjs'),outputDir],{encoding:'utf8'});
  if(generated.status!==0)throw new Error(`前置处理参考输入生成失败：${generated.stderr||generated.error}`);
  process.stdout.write(generated.stdout);
}
fs.writeFileSync(path.join(outputDir, 'request.json'), JSON.stringify({ text: testText, speed: testSpeed, voice: testVoice }));
const runtime = 'Microsoft.CognitiveServices.Speech.extension.onnxruntime.dll';
const toWindows = (value) => `Z:${path.resolve(value).replace(/\//g, '\\')}`;
if (probeKindKeyEn || probeKindRulesEn) {
  const file=path.join(source,'models/extracted/MSTTSLocEnUS.dat');
  const {offset,size}=require('./kind_resource_location.cjs')(file);
  fs.writeFileSync(path.join(outputDir,'kind-key-en-location.txt'),`${toWindows(file)}\n${offset} ${size}\n`);
}

for (const name of fs.readdirSync(sourceBin)) {
  const input = path.join(sourceBin, name);
  if (fs.statSync(input).isFile()) {
    fs.symlinkSync(input, path.join(outputDir, name === runtime ? 'onnxruntime-original.dll' : name));
  }
}
let proxySource = path.join(project, 'reference-proxy.c');
if (enabledTraces.some(Boolean)) {
  const marker = 'static BOOL CALLBACK initialize(PINIT_ONCE once, PVOID parameter, PVOID *context)';
  const init = '(void)once; (void)parameter; (void)context;';
  let proxy = fs.readFileSync(proxySource, 'utf8');
  if (!proxy.includes(marker) || !proxy.includes(init)) throw new Error('参考代理结构不符');
  const configurations = [
    { enabled:traceCasePronunciation, files:[...(probeSpellout?['spellout-probe-hook.c']:[]),...(probeSpellDecision?['spellout-decision-probe-hook.c']:[]),'case-pronunciation-trace-hook.c',...(traceCaseQuote?['quote-chain-trace-hook.c']:[])], install:traceCaseQuote?'install_case_and_quote':'install_case_pronunciation_trace' },
    { enabled:probeInitialDisabled, files:['initial-silence-trace-hook.c'], install:'install_initial_silence_trace' },
    { enabled:traceRawProsodyPipeline, files:['post-rewrite-trace-hook.c','post-origin-trace-hook.c','normalizer-trace-hook.c','post-prosody-trace-hook.c','input-raw-trace-hook.c',...(traceKindRawPipeline?['kind-context-trace-hook.c']:[]),...(traceKindQuotePipeline?['quote-chain-trace-hook.c']:[]),...(traceToneKindQuote?['tone-group-trace-hook.c']:[]),...(traceFullFrontend?['punctuation-chain-trace-hook.c','sentence-producer-trace-hook.c','acoustic-punctuation-trace-hook.c']:[]),...(traceCompoundKindQuote?['compound-context-trace-hook.c','compound-segment-trace-hook.c','compound-candidate-trace-hook.c','compound-score-trace-hook.c']:[]),...(traceCaseKindQuote?['case-pronunciation-trace-hook.c']:[]),...(traceRawQuotePipeline?['quote-ranges-trace-hook.c']:[]),...(traceInitialQuotePipeline||traceFullFrontend?['initial-silence-trace-hook.c']:[])], install:'install_raw_prosody_pipeline' },
    { enabled:probeInputPrepare, files:['input-prepare-probe-hook.c'], install:'install_input_prepare_probe' },
    { enabled:traceProsodyPipeline, files:['post-rewrite-trace-hook.c','post-origin-trace-hook.c','normalizer-trace-hook.c','post-prosody-trace-hook.c'], install:'install_prosody_pipeline' },
    { enabled:traceWordPipeline, files:['post-rewrite-trace-hook.c','post-origin-trace-hook.c'], install:'install_word_pipeline' },
    { enabled:tracePostRewrite, files:['post-rewrite-trace-hook.c'], install:'install_post_rewrite_trace' },
    { enabled:probePostRule, files:['post-rule-probe-hook.c'], install:'install_post_rule_probe' },
    { enabled:probePostValidation, files:['post-validation-probe-hook.c'], install:'install_post_validation_probe' },
    { enabled:probeSilenceDuration, files:['silence-duration-probe-hook.c'], install:'install_silence_duration_probe' },
    { enabled:probePreviousWord, files:['previous-word-probe-hook.c'], install:'install_previous_word_probe' },
    { enabled:probePunctuationBreak, files:['punctuation-break-probe-hook.c'], install:'install_punctuation_break_probe' },
    { enabled:tracePunctuationChain, files:['punctuation-chain-trace-hook.c'], install:'install_punctuation_chain_trace' },
    { enabled:traceQuoteChain, files:[...(probePronMap?['pron-map-probe-hook.c']:[]),'quote-chain-trace-hook.c'], install:probePronMap?'install_quote_and_pron_map':'install_quote_chain_trace' },
    { enabled:probeQuoteRanges, files:['quote-ranges-probe-hook.c'], install:'install_quote_ranges_probe' },
    { enabled:probeWordText, files:['word-text-probe-hook.c'], install:'install_word_text_probe' },
    { enabled:probeKindKey, files:['kind-key-probe-hook.c'], install:'install_kind_key_probe' },
    { enabled:probeKindPredicate, files:['kind-predicate-probe-hook.c'], install:'install_kind_predicate_probe' },
    { enabled:probeKindRules, files:['kind-rules-probe-hook.c'], install:'install_kind_rules_probe' },
    { enabled:traceKindContext, files:['kind-context-trace-hook.c'], install:'install_kind_context_trace' },
    { enabled:probeKindBoundary, files:['kind-boundary-probe-hook.c'], install:'install_kind_boundary_probe' },
    { enabled:probeKindSegment, files:['kind-segment-probe-hook.c'], install:'install_kind_segment_probe' },
    { enabled:probeKindPrior, files:['kind-prior-probe-hook.c'], install:'install_kind_prior_probe' },
    { enabled:traceSentenceProducer, files:['sentence-producer-trace-hook.c','input-raw-trace-hook.c'], install:'install_sentence_producer_pipeline' },
    { enabled:probeSentenceBreak, files:['sentence-break-probe-hook.c','sentence-scanner-probe-hook.c'], install:'install_sentence_break_probe' },
    { enabled:traceQuoteRanges, files:['quote-ranges-trace-hook.c'], install:'install_quote_ranges_trace' },
    { enabled:traceSentenceEnd, files:['sentence-end-trace-hook.c'], install:'install_sentence_end_trace' },
    { enabled:traceBoundaryChain, files:['boundary-chain-trace-hook.c'], install:'install_boundary_chain_trace' },
    { enabled:traceSilenceAction, files:['silence-action-trace-hook.c'], install:'install_silence_action_trace' },
    { enabled:traceSilenceFull, files:['silence-action-trace-hook.c','silence-full-trace-hook.c'], install:'install_silence_full_trace' },
    { enabled:tracePunctuationSilence, files:['quote-ranges-trace-hook.c','punctuation-chain-trace-hook.c','quote-chain-trace-hook.c','sentence-end-trace-hook.c','boundary-chain-trace-hook.c','silence-action-trace-hook.c','silence-full-trace-hook.c','punctuation-silence-trace-hook.c'], install:'install_punctuation_silence_trace' },
    { enabled:probePostTemplate, files:['post-template-probe-hook.c'], install:'install_post_template_probe' },
    { enabled:tracePostMatch, files:['post-wordbreaker-match-hook.c'], install:'install_post_match_trace' },
    { enabled:tracePostWordbreaker, files:['post-wordbreaker-trace-hook.c'], install:'install_post_wordbreaker_trace' },
    { enabled:traceNormalizerCalls, files:['normalizer-trace-hook.c'], install:'install_normalizer_trace' },
    { enabled:traceNormalizer, files:['normalizer-reference-hook.c'], install:'install_normalizer_reference' },
    { enabled:traceNeDetector, files:['ne-detector-reference-hook.c'], install:'install_ne_detector_trace' },
    { enabled:traceWordChain, files:['word-chain-trace-hook.c'], install:'install_word_chain_trace' }
  ];
  const selected=configurations.find((item)=>item.enabled);
  if(!selected)throw new Error('缺少隔离追踪配置');
  const install=selected.install;
  let hook=(traceFullFrontend?'#define AASC_TRACE_NORMALIZER_CALLSITE\n#define AASC_TRACE_FULL_POS\n':'')+selected.files.map((file)=>fs.readFileSync(path.join(project,file),'utf8')).join('\n');
  if(traceSentenceProducer&&!traceRawProsodyPipeline)hook+='\nstatic int install_sentence_producer_pipeline(void) { return install_sentence_producer_trace() && install_input_raw_trace(); }\n';
  if(probeSpellout)hook='#define AASC_SPELLOUT_PROBE 1\n'+hook;
  if(probeSpellDecision)hook='#define AASC_SPELLOUT_DECISION 1\n'+hook;
  if(traceCompoundKindQuote)hook='#define AASC_COMPOUND_CONTEXT 1\n'+hook;
  if(probeMixlingual)hook='#define AASC_MIXLINGUAL_PROBE 1\n'+hook;
  if(repeatSilenceAction)hook='#define AASC_SILENCE_ACTION_REPEAT 1\n'+hook;
  if(specialSilenceAction)hook='#define AASC_SILENCE_ACTION_SPECIAL 1\n'+hook;
  if(traceSilenceFull || tracePunctuationSilence)hook='#define AASC_SILENCE_FULL 1\n'+hook;
  if(tracePunctuationSilence)hook='#define AASC_PUNCTUATION_SILENCE 1\n'+hook;
  if(traceInitialQuotePipeline)hook='#define AASC_INITIAL_QUOTE 1\n'+hook;
  if(probeInitialDisabled)hook='#define AASC_INITIAL_PERTURB 1\n'+hook;
  if(probeInitialZero)hook='#define AASC_INITIAL_ZERO_START 1\n'+hook;
  if(probeCrossPronMap)hook='#define AASC_CROSS_PRON_MAP 1\n'+hook;
  if(probeKindKeyEn)hook='#define AASC_KIND_KEY_EN 1\n'+hook;
  if(probeKindRulesEn)hook='#define AASC_KIND_RULES_EN 1\n'+hook;
  if(probePronMap)hook+='\nstatic int install_quote_and_pron_map(void) { return install_quote_chain_trace() && install_pron_map_probe(); }\n';
  if(traceCaseQuote)hook+='\nstatic int install_case_and_quote(void) { return install_case_pronunciation_trace() && install_quote_chain_trace(); }\n';
  if(traceWordPipeline)hook+='\nstatic int install_word_pipeline(void) { return install_post_origin_trace() && install_post_rewrite_trace(); }\n';
  if(traceProsodyPipeline)hook+='\nstatic int install_prosody_pipeline(void) { return install_post_origin_trace() && install_post_rewrite_trace() && install_normalizer_trace() && install_post_prosody_trace(); }\n';
  if(traceRawProsodyPipeline)hook+=`\nstatic int install_raw_prosody_pipeline(void) { return install_post_origin_trace() && install_post_rewrite_trace() && install_normalizer_trace() && install_post_prosody_trace() && install_input_raw_trace()${traceKindRawPipeline?' && install_kind_context_trace()':''}${traceKindQuotePipeline?' && install_quote_chain_trace()':''}${traceToneKindQuote?' && install_tone_group_trace()':''}${traceFullFrontend?' && install_punctuation_chain_trace() && install_sentence_producer_trace() && install_acoustic_punctuation_trace()':''}${traceCompoundKindQuote?' && install_compound_segment_trace() && install_compound_candidate_trace() && install_compound_score_trace()':''}${traceCaseKindQuote?' && install_case_pronunciation_trace()':''}${traceRawQuotePipeline?' && install_quote_ranges_trace()':''}${traceInitialQuotePipeline||traceFullFrontend?' && install_initial_silence_trace()':''}; }\n`;
  if (traceCasePronunciation) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG case_pronunciation_active, case_pronunciation_calls, case_pronunciation_saved, case_pronunciation_failed;\n' +
      'static SRWLOCK case_pronunciation_lock = SRWLOCK_INIT;\n' + (traceCaseQuote?
        'static volatile LONG quote_chain_active, quote_chain_calls, quote_chain_saved, quote_chain_failed;\nstatic SRWLOCK quote_chain_lock = SRWLOCK_INIT;\n':'');
    const traceFooter=traceCaseQuote
      ? 'if (fprintf(file, "],\\\"casePronunciationTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld},\\\"quoteChainTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)case_pronunciation_calls, (long)case_pronunciation_saved, (long)case_pronunciation_failed, (long)quote_chain_calls, (long)quote_chain_saved, (long)quote_chain_failed) < 0) failed = 1;'
      : 'if (fprintf(file, "],\\\"casePronunciationTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)case_pronunciation_calls, (long)case_pronunciation_saved, (long)case_pronunciation_failed) < 0) failed = 1;';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&case_pronunciation_active, 0, 0) == 0${traceCaseQuote?' && InterlockedCompareExchange(&quote_chain_active, 0, 0) == 0':''}`)
      .replace(footer, traceFooter);
  }
  if (traceNormalizerCalls) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG normalizer_trace_active, normalizer_trace_calls, normalizer_trace_saved, normalizer_trace_failed;\n' +
      'static SRWLOCK normalizer_trace_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&normalizer_trace_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"normalizerTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)normalizer_trace_calls, (long)normalizer_trace_saved, (long)normalizer_trace_failed) < 0) failed = 1;');
  }
  if (tracePostWordbreaker) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG post_trace_active, post_trace_calls, post_trace_saved, post_trace_failed;\n' +
      'static SRWLOCK post_trace_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&post_trace_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"postWordbreakerTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)post_trace_calls, (long)post_trace_saved, (long)post_trace_failed) < 0) failed = 1;');
  }
  if (tracePostMatch) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG post_match_active, post_match_calls, post_match_saved, post_match_failed;\n' +
      'static SRWLOCK post_match_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&post_match_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"postMatchTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)post_match_calls, (long)post_match_saved, (long)post_match_failed) < 0) failed = 1;');
  }
  if (probePostTemplate) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG post_template_active, post_template_calls, post_template_saved, post_template_failed;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&post_template_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"postTemplateTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)post_template_calls, (long)post_template_saved, (long)post_template_failed) < 0) failed = 1;');
  }
  if (probePostValidation) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG post_validation_active, post_validation_calls, post_validation_saved, post_validation_failed;\n' +
      'static SRWLOCK post_validation_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&post_validation_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"postValidationTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)post_validation_calls, (long)post_validation_saved, (long)post_validation_failed) < 0) failed = 1;');
  }
  if (probeSilenceDuration) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG silence_duration_active, silence_duration_calls, silence_duration_saved, silence_duration_failed;\n' +
      'static SRWLOCK silence_duration_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&silence_duration_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"silenceDurationTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)silence_duration_calls, (long)silence_duration_saved, (long)silence_duration_failed) < 0) failed = 1;');
  }
  if (probePreviousWord) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG previous_word_active, previous_word_calls, previous_word_saved, previous_word_failed;\n' +
      'static SRWLOCK previous_word_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&previous_word_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"previousWordTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)previous_word_calls, (long)previous_word_saved, (long)previous_word_failed) < 0) failed = 1;');
  }
  if (probePunctuationBreak) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG punctuation_break_active, punctuation_break_calls, punctuation_break_saved, punctuation_break_failed;\n' +
      'static SRWLOCK punctuation_break_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&punctuation_break_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"punctuationBreakTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)punctuation_break_calls, (long)punctuation_break_saved, (long)punctuation_break_failed) < 0) failed = 1;');
  }
  if (tracePunctuationChain) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG punctuation_chain_active, punctuation_chain_calls, punctuation_chain_saved, punctuation_chain_failed;\n' +
      'static SRWLOCK punctuation_chain_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&punctuation_chain_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"punctuationChainTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)punctuation_chain_calls, (long)punctuation_chain_saved, (long)punctuation_chain_failed) < 0) failed = 1;');
  }
  if (traceQuoteChain) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG quote_chain_active, quote_chain_calls, quote_chain_saved, quote_chain_failed;\n' +
      'static SRWLOCK quote_chain_lock = SRWLOCK_INIT;\n' +
      (probePronMap?'static volatile LONG pron_map_active, pron_map_started, pron_map_calls, pron_map_saved, pron_map_failed;\n':'');
    const traceFooter=probePronMap
      ? 'if (fprintf(file, "],\\\"quoteChainTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld},\\\"pronMapTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)quote_chain_calls, (long)quote_chain_saved, (long)quote_chain_failed, (long)pron_map_calls, (long)pron_map_saved, (long)pron_map_failed) < 0) failed = 1;'
      : 'if (fprintf(file, "],\\\"quoteChainTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)quote_chain_calls, (long)quote_chain_saved, (long)quote_chain_failed) < 0) failed = 1;';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&quote_chain_active, 0, 0) == 0${probePronMap?' && InterlockedCompareExchange(&pron_map_active, 0, 0) == 0':''}`)
      .replace(footer, traceFooter);
  }
  if (probeQuoteRanges || probeWordText) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG quote_ranges_active, quote_ranges_calls, quote_ranges_saved, quote_ranges_failed;\n' +
      'static SRWLOCK quote_ranges_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&quote_ranges_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"quoteRangesTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)quote_ranges_calls, (long)quote_ranges_saved, (long)quote_ranges_failed) < 0) failed = 1;');
    if (probeWordText) proxy = proxy.replace('quoteRangesTrace', 'wordTextTrace');
  }
  if (traceQuoteRanges) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG quote_ranges_trace_active, quote_ranges_trace_calls, quote_ranges_trace_saved, quote_ranges_trace_failed;\n' +
      'static SRWLOCK quote_ranges_trace_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&quote_ranges_trace_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"quoteRangesInputTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)quote_ranges_trace_calls, (long)quote_ranges_trace_saved, (long)quote_ranges_trace_failed) < 0) failed = 1;');
  }
  if (traceSentenceEnd) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG sentence_end_active, sentence_end_calls, sentence_end_saved, sentence_end_failed;\n' +
      'static SRWLOCK sentence_end_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&sentence_end_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"sentenceEndTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)sentence_end_calls, (long)sentence_end_saved, (long)sentence_end_failed) < 0) failed = 1;');
  }
  if (traceBoundaryChain) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG boundary_chain_active, boundary_chain_calls, boundary_chain_saved, boundary_chain_failed;\n' +
      'static SRWLOCK boundary_chain_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&boundary_chain_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"boundaryChainTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)boundary_chain_calls, (long)boundary_chain_saved, (long)boundary_chain_failed) < 0) failed = 1;');
  }
  if (traceSilenceAction) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG silence_action_active, silence_action_calls, silence_action_saved, silence_action_failed;\n' +
      'static SRWLOCK silence_action_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&silence_action_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"silenceActionTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)silence_action_calls, (long)silence_action_saved, (long)silence_action_failed) < 0) failed = 1;');
  }
  if (traceSilenceFull || tracePunctuationSilence) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const names=[...(tracePunctuationSilence?['quote_ranges_trace','punctuation_chain','quote_chain','sentence_end','boundary_chain']:[]),'silence_action','silence_full'];
    const declarations=names.map((name)=>`static volatile LONG ${name}_active, ${name}_calls, ${name}_saved, ${name}_failed;\n` +
      (name==='sentence_producer'?'':`static SRWLOCK ${name}_lock = SRWLOCK_INIT;\n`)).join('');
    const labels=[...(tracePunctuationSilence?['quoteRangesInputTrace','punctuationChainTrace','quoteChainTrace','sentenceEndTrace','boundaryChainTrace']:[]),'silenceActionTrace','silenceFullTrace'];
    const format='],'+labels.map((label)=>`"${label}":{"calls":%ld,"saved":%ld,"failed":%ld}`).join(',')+'}\n';
    const values=names.flatMap((name)=>['calls','saved','failed'].map((field)=>`(long)${name}_${field}`)).join(', ');
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && `+names.map((name)=>`InterlockedCompareExchange(&${name}_active, 0, 0) == 0`).join(' && '))
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, ${values}) < 0) failed = 1;`);
  }
  if (probePostRule) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG post_rule_active, post_rule_calls, post_rule_saved, post_rule_failed;\n' +
      'static SRWLOCK post_rule_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&post_rule_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"postRuleTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)post_rule_calls, (long)post_rule_saved, (long)post_rule_failed) < 0) failed = 1;');
  }
  if (tracePostRewrite) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG post_rewrite_active, post_rewrite_calls, post_rewrite_saved, post_rewrite_failed;\n' +
      'static SRWLOCK post_rewrite_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&post_rewrite_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"postRewriteTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)post_rewrite_calls, (long)post_rewrite_saved, (long)post_rewrite_failed) < 0) failed = 1;');
  }
  if (traceWordPipeline) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG post_origin_active, post_origin_calls, post_origin_saved, post_origin_failed;\n' +
      'static volatile LONG post_rewrite_active, post_rewrite_calls, post_rewrite_saved, post_rewrite_failed;\n' +
      'static SRWLOCK post_origin_lock = SRWLOCK_INIT, post_rewrite_lock = SRWLOCK_INIT;\n';
    const format = '],"postOriginTrace":{"calls":%ld,"saved":%ld,"failed":%ld},"postRewriteTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    const replacement = `if (fprintf(file, ${JSON.stringify(format)}, (long)post_origin_calls, (long)post_origin_saved, (long)post_origin_failed, ` +
      '(long)post_rewrite_calls, (long)post_rewrite_saved, (long)post_rewrite_failed) < 0) failed = 1;';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&post_origin_active, 0, 0) == 0 && InterlockedCompareExchange(&post_rewrite_active, 0, 0) == 0`)
      .replace(footer, replacement);
  }
  if (probeKindPrior) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG kind_prior_active, kind_prior_calls, kind_prior_saved, kind_prior_failed;\n' +
      'static SRWLOCK kind_prior_lock = SRWLOCK_INIT;\n';
    const format='],"kindPriorTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&kind_prior_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)kind_prior_calls, (long)kind_prior_saved, (long)kind_prior_failed) < 0) failed = 1;`);
  }
  if (probeKindSegment) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG kind_segment_active, kind_segment_calls, kind_segment_saved, kind_segment_failed;\n' +
      'static SRWLOCK kind_segment_lock = SRWLOCK_INIT;\n';
    const format='],"kindSegmentTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&kind_segment_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)kind_segment_calls, (long)kind_segment_saved, (long)kind_segment_failed) < 0) failed = 1;`);
  }
  if (probeKindBoundary) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG kind_boundary_active, kind_boundary_calls, kind_boundary_saved, kind_boundary_failed;\n' +
      'static SRWLOCK kind_boundary_lock = SRWLOCK_INIT;\n';
    const format='],"kindBoundaryTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&kind_boundary_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)kind_boundary_calls, (long)kind_boundary_saved, (long)kind_boundary_failed) < 0) failed = 1;`);
  }
  if (probeSentenceBreak) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG sentence_break_active, sentence_break_calls, sentence_break_saved, sentence_break_failed;\n' +
      'static SRWLOCK sentence_break_lock = SRWLOCK_INIT;\n';
    const format='],"sentenceBreakTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&sentence_break_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)sentence_break_calls, (long)sentence_break_saved, (long)sentence_break_failed) < 0) failed = 1;`);
  }
  if (traceSentenceProducer && !traceRawProsodyPipeline) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG sentence_producer_active, sentence_producer_calls, sentence_producer_saved, sentence_producer_failed;\n' +
      'static volatile LONG input_raw_active, input_raw_calls, input_raw_saved, input_raw_failed;\nstatic SRWLOCK input_raw_lock = SRWLOCK_INIT;\n';
    const format='],"sentenceProducerTrace":{"calls":%ld,"saved":%ld,"failed":%ld},"inputRawTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&sentence_producer_active, 0, 0) == 0 && InterlockedCompareExchange(&input_raw_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)sentence_producer_calls, (long)sentence_producer_saved, (long)sentence_producer_failed, (long)input_raw_calls, (long)input_raw_saved, (long)input_raw_failed) < 0) failed = 1;`);
  }
  if (traceKindContext) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG kind_context_active, kind_context_calls, kind_context_saved, kind_context_failed;\n' +
      'static SRWLOCK kind_context_lock = SRWLOCK_INIT;\n';
    const format='],"kindContextTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&kind_context_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)kind_context_calls, (long)kind_context_saved, (long)kind_context_failed) < 0) failed = 1;`);
  }
  if (probeKindRules) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG kind_rules_active, kind_rules_calls, kind_rules_saved, kind_rules_failed;\n' +
      'static SRWLOCK kind_rules_lock = SRWLOCK_INIT;\n';
    const format='],"kindRulesTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&kind_rules_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)kind_rules_calls, (long)kind_rules_saved, (long)kind_rules_failed) < 0) failed = 1;`);
  }
  if (probeKindPredicate) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG kind_predicate_active, kind_predicate_calls, kind_predicate_saved, kind_predicate_failed;\n' +
      'static SRWLOCK kind_predicate_lock = SRWLOCK_INIT;\n';
    const format='],"kindPredicateTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&kind_predicate_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)kind_predicate_calls, (long)kind_predicate_saved, (long)kind_predicate_failed) < 0) failed = 1;`);
  }
  if (probeKindKey) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG kind_key_active, kind_key_calls, kind_key_saved, kind_key_failed;\n' +
      'static SRWLOCK kind_key_lock = SRWLOCK_INIT;\n';
    const format='],"kindKeyTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&kind_key_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)kind_key_calls, (long)kind_key_saved, (long)kind_key_failed) < 0) failed = 1;`);
  }
  if (probeInitialDisabled) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion)||!proxy.includes(idle)||!proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const declarations='static volatile LONG initial_silence_active, initial_silence_calls, initial_silence_saved, initial_silence_failed;\n' +
      'static SRWLOCK initial_silence_lock = SRWLOCK_INIT;\n';
    const format='],"initialSilenceTrace":{"calls":%ld,"saved":%ld,"failed":%ld}}\n';
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && InterlockedCompareExchange(&initial_silence_active, 0, 0) == 0`)
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, (long)initial_silence_calls, (long)initial_silence_saved, (long)initial_silence_failed) < 0) failed = 1;`);
  }
  if (traceProsodyPipeline || traceRawProsodyPipeline) {
    const completion='static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle='InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer='if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if(!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer))throw new Error('参考完整性握手结构不符');
    const names=['post_origin','post_rewrite','normalizer_trace','post_prosody',...(traceRawProsodyPipeline?['input_raw']:[]),...(traceRawQuotePipeline?['quote_ranges_trace']:[]),...(traceInitialQuotePipeline||traceFullFrontend?['initial_silence']:[]),...(traceKindRawPipeline?['kind_context']:[]),...(traceKindQuotePipeline?['quote_chain']:[]),...(traceToneKindQuote?['tone_group']:[]),...(traceFullFrontend?['punctuation_chain','sentence_producer','acoustic_punctuation','acoustic_group']:[]),...(traceCompoundKindQuote?['compound_context','compound_segment','compound_candidate','compound_score']:[]),...(traceCaseKindQuote?['case_pronunciation']:[])];
    const declarations=names.map((name)=>`static volatile LONG ${name}_active, ${name}_calls, ${name}_saved, ${name}_failed;\n` +
      (name==='sentence_producer'?'':`static SRWLOCK ${name}_lock = SRWLOCK_INIT;\n`)).join('');
    const labels=['postOriginTrace','postRewriteTrace','normalizerTrace','postProsodyTrace',...(traceRawProsodyPipeline?['inputRawTrace']:[]),...(traceRawQuotePipeline?['quoteRangesInputTrace']:[]),...(traceInitialQuotePipeline||traceFullFrontend?['initialSilenceTrace']:[]),...(traceKindRawPipeline?['kindContextTrace']:[]),...(traceKindQuotePipeline?['quoteChainTrace']:[]),...(traceToneKindQuote?['toneGroupTrace']:[]),...(traceFullFrontend?['punctuationChainTrace','sentenceProducerTrace','acousticPunctuationTrace','acousticGroupTrace']:[]),...(traceCompoundKindQuote?['compoundContextTrace','compoundSegmentTrace','compoundCandidateTrace','compoundScoreTrace']:[]),...(traceCaseKindQuote?['casePronunciationTrace']:[])];
    const format='],'+labels.map((label)=>`"${label}":{"calls":%ld,"saved":%ld,"failed":%ld}`).join(',')+'}\n';
    const values=names.flatMap((name)=>['calls','saved','failed'].map((field)=>`(long)${name}_${field}`)).join(', ');
    proxy=proxy.replace(completion,declarations+completion)
      .replace(idle,`${idle} && `+names.map((name)=>`InterlockedCompareExchange(&${name}_active, 0, 0) == 0`).join(' && '))
      .replace(footer,`if (fprintf(file, ${JSON.stringify(format)}, ${values}) < 0) failed = 1;`);
  }
  if (probeInputPrepare) {
    const completion = 'static DWORD WINAPI capture_completion(LPVOID unused)';
    const idle = 'InterlockedCompareExchange(&active_runs, 0, 0) == 0';
    const footer = 'if (fprintf(file, "]}\\n") < 0) failed = 1;';
    if (!proxy.includes(completion) || !proxy.includes(idle) || !proxy.includes(footer)) throw new Error('参考完整性握手结构不符');
    const declarations = 'static volatile LONG input_prepare_active, input_prepare_calls, input_prepare_saved, input_prepare_failed;\n' +
      'static SRWLOCK input_prepare_lock = SRWLOCK_INIT;\n';
    proxy = proxy.replace(completion, declarations + completion)
      .replace(idle, `${idle} && InterlockedCompareExchange(&input_prepare_active, 0, 0) == 0`)
      .replace(footer, 'if (fprintf(file, "],\\\"inputPrepareTrace\\\":{\\\"calls\\\":%ld,\\\"saved\\\":%ld,\\\"failed\\\":%ld}}\\n", ' +
        '(long)input_prepare_calls, (long)input_prepare_saved, (long)input_prepare_failed) < 0) failed = 1;');
  }
  proxy = proxy.replace(marker, `${hook}\n${marker}`).replace(init, `${init} if (!${install}()) return FALSE;`);
  proxySource = path.join(outputDir, 'trace-proxy.c');
  fs.writeFileSync(proxySource, proxy);
}
const build = spawnSync('x86_64-w64-mingw32-gcc', [
  '-shared', '-O2', '-Wall', '-Wextra', '-Werror', '-o', path.join(outputDir, runtime),
  ...(encoderCallsite?['-DAASC_ENCODER_CALLSITE=1']:[]),
  ...(traceSentenceProducer?['-DAASC_ENCODER_CAPTURE_LIMIT=1025']:[]),
  proxySource
], { encoding: 'utf8', env: { ...process.env, TMPDIR: cacheRoot } });
if (build.status !== 0) throw new Error(`参考代理编译失败：${build.stderr || build.error}`);
const configuration = fs.readFileSync(path.join(source, 'tts-wine.js'), 'utf8');
const match = configuration.match(/const DEFAULT_LICENSE = '([^']+)'/);
if (!match) throw new Error('无法读取现有 Wine 版 TTS 授权配置');
const workerExecutable=(traceSentenceProducer||rawSsml)?require('./build_sentence_reference_worker.cjs')(outputDir,source,{rawSsml}):path.join(outputDir,'worker_tts_windows.exe');
const worker = spawn('wine', [workerExecutable,
  '--model', toWindows(path.join(source, 'models/extracted')), '--license', match[1]], {
  cwd: outputDir,
  env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'),
    WINEARCH: 'win64', WINEDEBUG: '-all', AASC_ONNX_CAPTURE_DIR: toWindows(outputDir) },
  stdio: ['pipe', 'pipe', 'pipe']
});
let success = false;
let verified = false;
let reported = false;
const timeout = setTimeout(() => {
  console.error('参考采集超时');
  worker.kill('SIGKILL');
  worker.stdin.destroy(); worker.stdout.destroy(); worker.stderr.destroy();
}, 90000);
// 参考运行库可能输出内部诊断；不转发原始 stderr，防止意外回显授权。
worker.stderr.on('data', () => {});
readline.createInterface({ input: worker.stdout }).on('line', (line) => {
  if (line === 'READY') {
    const text = Buffer.from(testText).toString('base64');
    const voice = Buffer.from(testVoice).toString('base64');
    worker.stdin.write(`S\treference\t${text}\t${voice}\t${testSpeed}\n`);
  } else if (line.startsWith('S\treference\t')) {
    const fields = line.split('\t');
    success = fields[2] === '1';
    if (success) {
      const wav = Buffer.from(fields[3], 'base64');
      fs.writeFileSync(path.join(outputDir, 'reference.wav'), wav);
      console.log(`参考 WAV：${wav.length} 字节`);
      // worker 仍存活时要求代理提交运行计数，不能从文件数量推断末尾是否丢失。
      fs.writeFileSync(path.join(outputDir, 'capture-complete.request'), '');
      const deadline = Date.now() + 10000;
      const check = async () => {
        try {
          if (reported) return;
          if (fs.existsSync(path.join(outputDir, 'capture-complete.json'))) {
            const { readReferenceCapture } = await import('./reference_compare.mjs');
            readReferenceCapture(outputDir, { requireComplete: true });
            if (encoderCallsite) { const { readEncoderCallsites } = await import('./encoder_callsite_reference.mjs'); readEncoderCallsites(outputDir); }
            if (traceWordChain && !fs.existsSync(path.join(outputDir, 'word-chain.txt'))) throw new Error('缺少原词链追踪');
            if (traceNeDetector && !fs.existsSync(path.join(outputDir, 'ne-reference.txt'))) throw new Error('缺少原实体参考');
            if (traceNormalizer && !fs.existsSync(path.join(outputDir, 'normalizer-reference.txt'))) throw new Error('缺少原规范化参考');
            if (traceNormalizerCalls) {
              const completion = JSON.parse(fs.readFileSync(path.join(outputDir, 'capture-complete.json'), 'utf8'));
              const trace = completion.normalizerTrace;
              if (!trace || !Number.isInteger(trace.calls) || trace.calls < 1 || trace.saved !== trace.calls || trace.failed !== 0 ||
                  !fs.existsSync(path.join(outputDir, 'normalizer-trace.txt'))) throw new Error('原规范化追踪不完整');
            }
            if (tracePostWordbreaker) {
              const { readPostWordbreakerTraces } = await import('./post_wordbreaker_trace.mjs');
              readPostWordbreakerTraces(outputDir);
            }
            if (tracePostMatch) {
              const { readPostMatchTrace } = await import('./post_wordbreaker_match.mjs');
              readPostMatchTrace(outputDir);
            }
            if (probePostTemplate) {
              const { readPostTemplateReference } = await import('./post_template_reference.mjs');
              readPostTemplateReference(outputDir);
            }
            if (probePostValidation) {
              const { readPostValidationReference } = await import('./post_validation_reference.mjs');
              readPostValidationReference(outputDir);
            }
            if (probeSilenceDuration) {
              const { readSilenceDurationReference } = await import('./silence_duration_reference.mjs');
              readSilenceDurationReference(outputDir);
            }
            if (probePreviousWord) {
              const { readPreviousWordReference } = await import('./previous_word_reference.mjs');
              readPreviousWordReference(outputDir);
            }
            if (probePunctuationBreak) {
              const { readPunctuationBreakReference } = await import('./punctuation_break_reference.mjs');
              readPunctuationBreakReference(outputDir);
            }
            if (tracePunctuationChain) {
              const { readPunctuationChainReference } = await import('./punctuation_chain_reference.mjs');
              readPunctuationChainReference(outputDir);
            }
            if (traceCasePronunciation) {
              const { readCasePronunciationReference } = await import('./case_pronunciation_reference.mjs');
              readCasePronunciationReference(outputDir);
              if (probeSpellout) { const { readSpelloutProbe } = await import('./spellout_probe_reference.mjs'); readSpelloutProbe(outputDir); }
              if (probeSpellDecision) { const { readSpelloutDecisionProbe } = await import('./spellout_decision_reference.mjs'); readSpelloutDecisionProbe(outputDir); }
              if (probeMixlingual) { const { readMixlingualProbe } = await import('./mixlingual_probe_reference.mjs'); readMixlingualProbe(outputDir); }
              if (traceCaseQuote) { const { readQuoteChainReference } = await import('./quote_chain_reference.mjs'); readQuoteChainReference(outputDir); }
            }
            if (traceQuoteChain) {
              const { readQuoteChainReference } = await import('./quote_chain_reference.mjs');
              readQuoteChainReference(outputDir);
              if (probePronMap) { const { readPronMapReference } = await import('./pron_map_reference.mjs'); readPronMapReference(outputDir); }
            }
            if (probeInitialDisabled) {
              const { readInitialSilenceReference } = await import('./initial_silence_reference.mjs');
              const stages = readInitialSilenceReference(outputDir);
              if(stages[0].mode!==(probeInitialZero?2:1))throw new Error('首静音扰动未执行');
            }
            if (traceInitialQuotePipeline) {
              const { readInitialSilenceReference } = await import('./initial_silence_reference.mjs');
              readInitialSilenceReference(outputDir);
              const { readInitialQuoteLink } = await import('./initial_silence_reference.mjs');
              readInitialQuoteLink(outputDir);
            }
            if (probeKindPrior) {
              const { readKindPriorReference } = await import('./kind_prior_reference.mjs');
              readKindPriorReference(outputDir);
            }
            if (probeKindSegment) {
              const { readKindSegmentReference } = await import('./kind_segment_reference.mjs');
              readKindSegmentReference(outputDir);
            }
            if (probeKindBoundary) {
              const { readKindBoundaryReference } = await import('./kind_boundary_reference.mjs');
              readKindBoundaryReference(outputDir);
            }
            if (traceKindContext) {
              const { readKindContextReference } = await import('./kind_context_reference.mjs');
              readKindContextReference(outputDir);
            }
            if (probeKindRules) {
              const { readKindRulesReference } = await import('./kind_rules_reference.mjs');
              const reference=readKindRulesReference(outputDir);
              if(reference.mode!==(probeKindRulesEn?1:0))throw new Error('类别规则参考模式不符');
            }
            if (probeKindPredicate) {
              const { readKindPredicateReference } = await import('./kind_predicate_reference.mjs');
              readKindPredicateReference(outputDir);
            }
            if (probeKindKey) {
              const { readKindKeyReference } = await import('./kind_key_reference.mjs');
              readKindKeyReference(outputDir);
            }
            if (probeWordText) {
              const { readWordTextReference } = await import('./word_text_reference.mjs');
              readWordTextReference(outputDir);
            }
            if (probeQuoteRanges) {
              const { readQuoteRangesReference } = await import('./quote_ranges_reference.mjs');
              readQuoteRangesReference(outputDir);
            }
            if (traceQuoteRanges || traceRawQuotePipeline) {
              const { readQuoteRangesTrace } = await import('./quote_ranges_trace.mjs');
              readQuoteRangesTrace(outputDir);
            }
            if (traceSentenceEnd) {
              const { readSentenceEndReference } = await import('./sentence_end_reference.mjs');
              readSentenceEndReference(outputDir);
            }
            if (traceBoundaryChain) {
              const { readBoundaryChainReference } = await import('./boundary_chain_reference.mjs');
              readBoundaryChainReference(outputDir);
            }
            if (traceSilenceAction) {
              const { readSilenceActionReference } = await import('./silence_action_reference.mjs');
              const traces = readSilenceActionReference(outputDir);
              if (traces.some((trace) => trace.mode !== (repeatSilenceAction ? 'repeat' : specialSilenceAction ? 'special' : 'natural'))) throw new Error('原静音动作追踪模式不符');
            }
            if (traceSilenceFull || tracePunctuationSilence) {
              const { readSilenceFullReference } = await import('./silence_full_reference.mjs');
              readSilenceFullReference(outputDir);
            }
            if (tracePunctuationSilence) {
              const { readPunctuationSilenceReference } = await import('./punctuation_silence_reference.mjs');
              readPunctuationSilenceReference(outputDir);
            }
            if (probePostRule) {
              const { readPostRuleReference } = await import('./post_rule_reference.mjs');
              readPostRuleReference(outputDir);
            }
            if (tracePostRewrite) {
              const { readPostRewriteReference } = await import('./post_rewrite_reference.mjs');
              readPostRewriteReference(outputDir);
            }
            if (traceWordPipeline) {
              const { readPostOriginReference } = await import('./post_origin_reference.mjs');
              const { readPostRewriteReference } = await import('./post_rewrite_reference.mjs');
              readPostOriginReference(outputDir); readPostRewriteReference(outputDir);
            }
            if (traceProsodyPipeline || traceRawProsodyPipeline) {
              const { readPostOriginReference } = await import('./post_origin_reference.mjs');
              const { readPostRewriteReference } = await import('./post_rewrite_reference.mjs');
              const { readNormalizerTraceLines } = await import('./normalizer_trace.mjs');
              const { readPostProsodyReference } = await import('./post_prosody_reference.mjs');
              readPostOriginReference(outputDir); readPostRewriteReference(outputDir);
              readNormalizerTraceLines(outputDir,{allowEmpty:true}); readPostProsodyReference(outputDir);
            }
            if (probeInputPrepare) {
              const { readInputPrepareReference } = await import('./input_prepare_reference.mjs');
              readInputPrepareReference(outputDir);
            }
            if (traceRawProsodyPipeline) {
              const { readInputRawReference } = await import('./input_raw_reference.mjs');
              readInputRawReference(outputDir);
            }
            if (traceSentenceProducer) {
              const {readSentenceProducerReference}=await import('./sentence_producer_reference.mjs');readSentenceProducerReference(outputDir);
              const {readInputRawReference}=await import('./input_raw_reference.mjs');readInputRawReference(outputDir);
            }
            if (probeSentenceBreak) {
              const { readSentenceBreakReference } = await import('./sentence_break_reference.mjs');
              readSentenceBreakReference(outputDir);
              const { readSentenceTokenReference } = await import('./sentence_token_reference.mjs');
              readSentenceTokenReference(outputDir);
              const { readSentenceSpecialModelReference } = await import('./sentence_special_model_reference.mjs');
              const special = readSentenceSpecialModelReference(outputDir);
              const { readSentenceSpecialTokenReference } = await import('./sentence_special_token_reference.mjs');
              readSentenceSpecialTokenReference(outputDir, special.entries);
            }
            if (traceKindRawPipeline) {
              const { readKindContextReference } = await import('./kind_context_reference.mjs');
              readKindContextReference(outputDir);
              if (traceKindQuotePipeline) { const { readQuoteChainReference } = await import('./quote_chain_reference.mjs'); readQuoteChainReference(outputDir); }
              if (traceToneKindQuote) { const { readToneGroupReference } = await import('./tone_group_reference.mjs'); readToneGroupReference(outputDir,{allowEmpty:traceFullFrontend}); }
              if (traceFullFrontend) {
                const {readPunctuationChainReference}=await import('./punctuation_chain_reference.mjs');readPunctuationChainReference(outputDir);
                const {readInitialSilenceReference}=await import('./initial_silence_reference.mjs');readInitialSilenceReference(outputDir);
                const {readAcousticPunctuationReference}=await import('./acoustic_punctuation_reference.mjs');const acoustic=readAcousticPunctuationReference(outputDir,{allowEmpty:true});
                if(acoustic.mappings.length){const {readAcousticPhonesReference}=await import('./acoustic_punctuation_reference.mjs');readAcousticPhonesReference(outputDir);}
                const count=JSON.parse(fs.readFileSync(path.join(outputDir,'capture-complete.json'),'utf8')).normalizerTrace.calls;
                if(count){const sites=fs.readFileSync(path.join(outputDir,'normalizer-callsites.txt'),'utf8').split('\n');
                  if(sites.pop()!==''||sites.length!==count||sites.some(line=>!/^rva=[0-9a-f]+$/u.test(line)||parseInt(line.slice(4),16)<0x1000||parseInt(line.slice(4),16)>=0x2e0000))throw new Error('原规范化调用点追踪不完整');}
              }
              if (traceCaseKindQuote) { const { readCasePronunciationReference } = await import('./case_pronunciation_reference.mjs'); readCasePronunciationReference(outputDir); }
              if (traceCompoundKindQuote) { const { readCompoundContextReference } = await import('./compound_context_reference.mjs'); const { readCompoundSegmentReference } = await import('./compound_segment_reference.mjs'); const { readCompoundCandidateReference } = await import('./compound_candidate_reference.mjs'); const { readCompoundScoreReference } = await import('./compound_score_reference.mjs'); readCompoundContextReference(outputDir); readCompoundSegmentReference(outputDir); readCompoundCandidateReference(outputDir); readCompoundScoreReference(outputDir); }
            }
            verified = true;
            worker.stdin.end();
          } else if (Date.now() >= deadline) {
            success = false; console.error('参考完整性握手超时'); worker.stdin.end();
          } else setTimeout(check, 25);
        } catch (error) {
          success = false; console.error(`参考完整性验证失败：${error.message}`); worker.stdin.end();
        }
      };
      void check();
    } else if (fields[4]) console.error(Buffer.from(fields[4], 'base64').toString('utf8').replaceAll(match[1], '[已隐藏]'));
    if (!success) worker.stdin.end();
  }
});
function report(code) {
  if (reported) return;
  reported = true;
  clearTimeout(timeout);
  const captures = fs.readdirSync(outputDir).filter((name) => /^s\d+-r\d+-[io]\d+\.json$/.test(name));
  console.log(`参考目录：${outputDir}\n张量数：${captures.length}`);
  process.exitCode = success && verified && code === 0 && captures.length > 0 ? 0 : 1;
}
worker.on('error', (error) => { console.error(error.message); report(null); });
worker.on('close', report);
