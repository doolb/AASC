'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { DesktopGpuClient } = require('../../../../external/gpu/desktop-gpu-client');
const { MODEL_ID } = require('./desktop-llm-executor');

// 固定基准输入与采样参数：确保跨轮次、跨内核和跨设备结果可复现且可横向对比。
const BENCHMARK_PROMPT = '请用清晰的中文分点详细说明太阳系八大行星的主要特征，按距离太阳由近到远排列，每颗行星至少说明两项物理特点。';
const BENCHMARK_WARMUP_PROMPT = '你好，请简要打个招呼。';
const BENCHMARK_SEED = 20270102;
const BENCHMARK_SAMPLER = Object.freeze({
    thinking: false,
    temperature: 0.6,
    topK: 20,
    topP: 0.95,
    penalty: 1.1,
    presencePenalty: 1.0,
    frequencyPenalty: 0.15
});
const DEFAULT_TARGET_TOKENS = Object.freeze([64, 128]);
const DEFAULT_ROUNDS = 3;

function mean(values) {
    const valid = values.filter(v => Number.isFinite(v));
    if (!valid.length) return null;
    return valid.reduce((sum, v) => sum + v, 0) / valid.length;
}

function median(values) {
    const valid = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    if (!valid.length) return null;
    const mid = Math.floor(valid.length / 2);
    return valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
}

function fmt(value, digits = 2, suffix = '') {
    return Number.isFinite(value) ? `${value.toFixed(digits)}${suffix}` : 'N/A';
}

function sha256Short(text) {
    return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 12);
}

function commonPrefixRatio(a, b) {
    const left = String(a || '');
    const right = String(b || '');
    const maxLen = Math.max(left.length, right.length);
    if (!maxLen) return 1;
    let same = 0;
    const minLen = Math.min(left.length, right.length);
    while (same < minLen && left[same] === right[same]) same++;
    return same / maxLen;
}

function summarizeRuns(runs) {
    const pick = fn => runs.map(fn).filter(Number.isFinite);
    const stat = fn => {
        const arr = pick(fn);
        return { mean: mean(arr), median: median(arr) };
    };
    const moduleNames = ['transferMs', 'rmsnormMs', 'gemvMs', 'gemmMs', 'deltanetConvMs',
        'deltanetRecurMs', 'qkRopeMs', 'gqaAttnMs', 'swigluMs', 'lmHeadMs', 'sampleGpuMs'];
    const decodeModules = {};
    for (const name of moduleNames) {
        decodeModules[name] = stat(r => r.decodePerTokModules?.[name]);
    }
    return {
        rounds: runs.length,
        promptTokens: runs[0]?.promptTokens ?? 0,
        completionTokensMean: mean(pick(r => r.completionTokens)),
        prefillMs: stat(r => r.prefillMs),
        prefillTps: stat(r => r.prefillTps),
        decodeMs: stat(r => r.decodeMs),
        decodeTps: stat(r => r.decodeTps),
        ttftMs: stat(r => r.ttftMs),
        avgTokenMs: stat(r => r.avgTokenMs),
        gpuComputeMsPerTok: stat(r => r.gpuComputeMsPerTok),
        queueSubmitMsPerTok: stat(r => r.queueSubmitMsPerTok),
        fenceWaitMsPerTok: stat(r => r.fenceWaitMsPerTok),
        readbackMsPerTok: stat(r => r.readbackMsPerTok),
        cpuSampleMsPerTok: stat(r => r.cpuSampleMsPerTok),
        decodeModules,
        firstHash: runs[0]?.textHash || '',
        firstPreview: (runs[0]?.text || '').replace(/\s+/gu, ' ').slice(0, 80),
        allRoundsIdentical: runs.length > 0 && runs.every(r => r.textHash === runs[0].textHash),
        sanityPassed: runs.length > 0 && runs.every(r => /水星|金星|地球|火星|行星|太阳/u.test(r.text || ''))
    };
}

function formatTextReport(result) {
    const lines = [];
    lines.push('================ AASC 本地 LLM 性能测试报告 ================');
    lines.push(`测试时间: ${result.finishedAt || result.startedAt}`);
    lines.push(`测试状态: ${result.state}`);
    lines.push(`测试模型: ${result.modelId}`);
    lines.push(`测试配置: 预热 1 轮 | 目标输出 ${result.targetTokens.join('/')} tok | 每项 ${result.rounds} 轮 | seed=${result.seed}`);
    lines.push(`采样参数: temp=${BENCHMARK_SAMPLER.temperature}, topK=${BENCHMARK_SAMPLER.topK}, topP=${BENCHMARK_SAMPLER.topP}, rep=${BENCHMARK_SAMPLER.penalty}, pres=${BENCHMARK_SAMPLER.presencePenalty}, freq=${BENCHMARK_SAMPLER.frequencyPenalty}, thinking=false`);
    if (result.hardware) {
        const hw = result.hardware;
        lines.push(`GPU 设备: ${hw.device || '未知'} | 显存: ${hw.localMemoryMiB ? `${hw.localMemoryMiB} MiB` : '未知'} | 占用: ${Number.isFinite(hw.allocatedDeviceMiB) ? `${hw.allocatedDeviceMiB} MiB` : '未知'}`);
        lines.push(`驱动版本: ${hw.driverVersion || '未知'} | Vulkan: ${hw.vulkanVersion || '未知'} | Subgroup: ${hw.subgroupSize || '未知'} | Timestamp: ${hw.timestampSupported ? '支持' : '不支持'}`);
        if (hw.memorySummary) lines.push(`显存堆布局: ${hw.memorySummary}`);
    }
    lines.push('');
    for (const item of result.kernels || []) {
        lines.push(`--- 内核测试: 请求=${item.requestedKernel} | 实际=${item.actualKernel || '未加载'} ---`);
        if (item.fallbackReason) lines.push(`  自动回退原因: ${item.fallbackReason}`);
        if (item.error) {
            lines.push(`  状态: 失败 (${item.error})`);
            lines.push('');
            continue;
        }
        lines.push(`  模型加载耗时: ${fmt(item.modelLoadMs, 1, ' ms')} | 显存占用: ${Number.isFinite(item.allocatedDeviceMiB) ? `${item.allocatedDeviceMiB} MiB` : 'N/A'}`);
        for (const target of item.targets || []) {
            const s = target.summary;
            lines.push(`  [目标 ${target.targetTokens} tok | 输入 ${s.promptTokens} tok | 实际输出均值 ${fmt(s.completionTokensMean, 1)} tok | ${s.rounds} 轮]`);
            lines.push(`    Prefill : 均值 ${fmt(s.prefillTps.mean, 2, ' tok/s')} (${fmt(s.prefillMs.mean, 1, ' ms')}) | 中位数 ${fmt(s.prefillTps.median, 2, ' tok/s')} (${fmt(s.prefillMs.median, 1, ' ms')})`);
            lines.push(`    Decode  : 均值 ${fmt(s.decodeTps.mean, 2, ' tok/s')} (${fmt(s.decodeMs.mean, 1, ' ms')}) | 中位数 ${fmt(s.decodeTps.median, 2, ' tok/s')} (${fmt(s.decodeMs.median, 1, ' ms')})`);
            lines.push(`    首字/每字: TTFT 均值 ${fmt(s.ttftMs.mean, 1, ' ms')} | 单 Token 均值 ${fmt(s.avgTokenMs.mean, 2, ' ms/tok')} (中位数 ${fmt(s.avgTokenMs.median, 2, ' ms/tok')})`);
            lines.push(`    单步拆分: GPU计算 ${fmt(s.gpuComputeMsPerTok.mean, 2, ' ms')} | Fence等待 ${fmt(s.fenceWaitMsPerTok.mean, 2, ' ms')} | Submit ${fmt(s.queueSubmitMsPerTok.mean, 3, ' ms')} | 回读 ${fmt(s.readbackMsPerTok.mean, 3, ' ms')} | CPU采样 ${fmt(s.cpuSampleMsPerTok.mean, 3, ' ms')}`);
            const dm = s.decodeModules || {};
            lines.push(`    模块GPU : GEMV=${fmt(dm.gemvMs?.mean, 2)}ms | LMHead=${fmt(dm.lmHeadMs?.mean, 2)}ms | DeltaRecur=${fmt(dm.deltanetRecurMs?.mean, 2)}ms | Conv=${fmt(dm.deltanetConvMs?.mean, 2)}ms | GQA=${fmt(dm.gqaAttnMs?.mean, 2)}ms | RMS=${fmt(dm.rmsnormMs?.mean, 2)}ms | QKRoPE=${fmt(dm.qkRopeMs?.mean, 2)}ms | SwiGLU=${fmt(dm.swigluMs?.mean, 2)}ms | SampleGPU=${fmt(dm.sampleGpuMs?.mean, 2)}ms`);
            lines.push(`    正确性  : 轮次完全一致=${s.allRoundsIdentical ? '是' : '否'} | 语义核验=${s.sanityPassed ? '通过' : '异常'} | 指纹=${s.firstHash}`);
            lines.push(`    输出样本: ${s.firstPreview}`);
        }
        lines.push('');
    }
    if (result.comparison) {
        lines.push('--- v2 vs v3 对比与一致性结论 ---');
        for (const row of result.comparison.rows || []) {
            lines.push(`  [${row.targetTokens} tok] v2=${fmt(row.v2DecodeTps, 2, ' tok/s')} vs v3=${fmt(row.v3DecodeTps, 2, ' tok/s')} (加速比 ${fmt(row.speedup, 2, 'x')}) | 输出完全一致=${row.exactMatch ? '是' : '否'} | 前缀重合=${fmt(row.prefixRatio * 100, 1, '%')}`);
        }
    }
    if (result.error) lines.push(`错误信息: ${result.error}`);
    lines.push('============================================================');
    return lines.join('\n');
}

class ServerLlmBenchmark {
    constructor({
        getModelDirectory,
        isSupported = () => true,
        isModelReady = () => true,
        getCurrentKernel = () => 'auto',
        suspendExecutor = async () => {},
        restoreExecutor = async () => {},
        createClient = opts => new DesktopGpuClient(opts),
        onStateChange = () => {},
        targetTokens = DEFAULT_TARGET_TOKENS,
        rounds = DEFAULT_ROUNDS,
        timeoutMs = 180000
    } = {}) {
        this.getModelDirectory = getModelDirectory;
        this.isSupported = isSupported;
        this.isModelReady = isModelReady;
        this.getCurrentKernel = getCurrentKernel;
        this.suspendExecutor = suspendExecutor;
        this.restoreExecutor = restoreExecutor;
        this.createClient = createClient;
        this.onStateChange = onStateChange;
        this.targetTokens = [...targetTokens];
        this.rounds = rounds;
        this.timeoutMs = timeoutMs;
        this.activeClient = null;
        this.cancelled = false;
        this.runningPromise = null;
        this.state = {
            state: 'idle',
            progress: '',
            completedSteps: 0,
            totalSteps: 0,
            reportText: ''
        };
    }

    snapshot() {
        return { ...this.state };
    }

    updateState(patch) {
        this.state = { ...this.state, ...patch };
        this.onStateChange(this.snapshot());
    }

    async start({ mode = 'compare', kernels } = {}) {
        if (this.runningPromise) throw new Error('性能测试正在运行中，请等待结束或先中止');
        if (!this.isSupported()) throw new Error('当前平台不支持桌面 GPU 本地 LLM 性能测试');
        if (!this.isModelReady()) throw new Error('本机 LLM 模型尚未准备完成，请先启用并完成模型下载');

        const selectedKernels = Array.isArray(kernels) && kernels.length
            ? kernels.filter(k => ['auto', 'v2', 'v3'].includes(k))
            : (mode === 'current' ? [this.getCurrentKernel()] : ['v2', 'v3']);
        if (!selectedKernels.length) throw new Error('缺少有效的测试内核列表');

        this.cancelled = false;
        const totalSteps = selectedKernels.length * (1 + this.targetTokens.length * this.rounds);
        const startedAt = new Date().toISOString();
        this.updateState({
            state: 'running',
            startedAt,
            finishedAt: null,
            error: null,
            completedSteps: 0,
            totalSteps,
            progress: '正在暂停常驻执行器并准备性能测试...',
            reportText: ''
        });

        this.runningPromise = this.runSequence({ selectedKernels, startedAt, totalSteps })
            .finally(() => { this.runningPromise = null; });
        return this.runningPromise;
    }

    cancel() {
        if (!this.runningPromise) return false;
        this.cancelled = true;
        if (this.activeClient) {
            try { this.activeClient.destroy(); } catch {}
            this.activeClient = null;
        }
        this.updateState({ state: 'cancelling', progress: '正在中止性能测试并恢复原配置...' });
        return true;
    }

    async runSequence({ selectedKernels, startedAt, totalSteps }) {
        const result = {
            state: 'running',
            startedAt,
            finishedAt: null,
            modelId: MODEL_ID,
            targetTokens: [...this.targetTokens],
            rounds: this.rounds,
            seed: BENCHMARK_SEED,
            hardware: null,
            kernels: [],
            comparison: null,
            error: null
        };
        let completedSteps = 0;
        let suspended = false;
        try {
            await this.suspendExecutor();
            suspended = true;
            const modelDir = this.getModelDirectory();
            const configPath = path.join(modelDir, 'config.json');

            for (const reqKernel of selectedKernels) {
                if (this.cancelled) break;
                const entry = {
                    requestedKernel: reqKernel,
                    actualKernel: null,
                    fallbackReason: null,
                    modelLoadMs: null,
                    allocatedDeviceMiB: null,
                    targets: [],
                    error: null
                };
                result.kernels.push(entry);

                const client = this.createClient({
                    kind: 'llm',
                    timeoutMs: this.timeoutMs,
                    maxQueueLength: 2,
                    init: { configPath, kernel: reqKernel, profileEnabled: true }
                });
                this.activeClient = client;
                try {
                    this.updateState({ progress: `正在加载内核 ${reqKernel}...`, completedSteps });
                    const loadStart = performance.now();
                    const ready = await client.start();
                    const loadMs = Number.isFinite(ready.modelLoadMs) ? ready.modelLoadMs : (performance.now() - loadStart);
                    entry.actualKernel = ready.kernel || null;
                    entry.fallbackReason = ready.fallbackReason || null;
                    entry.modelLoadMs = loadMs;
                    entry.allocatedDeviceMiB = ready.allocatedDeviceMiB;
                    if (!result.hardware) {
                        result.hardware = {
                            device: ready.device,
                            localMemoryMiB: ready.localMemoryMiB,
                            allocatedDeviceMiB: ready.allocatedDeviceMiB,
                            backend: ready.backend,
                            driverVersion: ready.driverVersion,
                            vulkanVersion: ready.vulkanVersion,
                            subgroupSize: ready.subgroupSize,
                            memorySummary: ready.memorySummary,
                            timestampSupported: ready.timestampSupported
                        };
                    }

                    if (this.cancelled) break;
                    this.updateState({ progress: `内核 ${entry.actualKernel || reqKernel} 预热中...`, completedSteps });
                    await client.request({
                        messages: [{ role: 'user', content: BENCHMARK_WARMUP_PROMPT }],
                        maxTokens: 16,
                        seed: BENCHMARK_SEED,
                        profile: false,
                        ...BENCHMARK_SAMPLER
                    }, { id: `bench-warm-${reqKernel}` });
                    completedSteps++;

                    for (const target of this.targetTokens) {
                        if (this.cancelled) break;
                        const runs = [];
                        for (let round = 1; round <= this.rounds; round++) {
                            if (this.cancelled) break;
                            this.updateState({
                                progress: `内核 ${entry.actualKernel || reqKernel} | 目标 ${target} tok | 第 ${round}/${this.rounds} 轮`,
                                completedSteps
                            });
                            const res = await client.request({
                                messages: [{ role: 'user', content: BENCHMARK_PROMPT }],
                                maxTokens: target,
                                seed: BENCHMARK_SEED,
                                profile: true,
                                ...BENCHMARK_SAMPLER
                            }, { id: `bench-${reqKernel}-${target}-${round}` });
                            const usage = res.usage || {};
                            const metrics = res.metrics || {};
                            const promptTokens = Number(usage.prompt_tokens) || 0;
                            const completionTokens = Number(usage.completion_tokens) || 0;
                            const prefillMs = Number(metrics.prefillMs) || 0;
                            const decodeMs = Number(metrics.decodeMs) || 0;
                            const ttftMs = Number(metrics.ttftMs) || prefillMs;
                            const decodeSteps = Math.max(Number(metrics.decodeSteps) || Math.max(completionTokens - 1, 1), 1);
                            const decProf = metrics.profile?.decode || {};
                            const decMods = decProf.modules || {};
                            const decodePerTokModules = {};
                            for (const [k, v] of Object.entries(decMods)) {
                                if (Number.isFinite(v)) decodePerTokModules[k] = v / decodeSteps;
                            }
                            runs.push({
                                round,
                                promptTokens,
                                completionTokens,
                                prefillMs,
                                prefillTps: prefillMs > 0 ? (promptTokens * 1000 / prefillMs) : 0,
                                decodeMs,
                                decodeTps: decodeMs > 0 ? (completionTokens * 1000 / decodeMs) : 0,
                                ttftMs,
                                avgTokenMs: completionTokens > 0 ? (decodeMs / completionTokens) : 0,
                                gpuComputeMsPerTok: Number.isFinite(decProf.gpuComputeMs) && decProf.gpuComputeMs >= 0
                                    ? (decProf.gpuComputeMs / decodeSteps) : null,
                                queueSubmitMsPerTok: Number.isFinite(decProf.queueSubmitMs) ? (decProf.queueSubmitMs / decodeSteps) : null,
                                fenceWaitMsPerTok: Number.isFinite(decProf.fenceWaitMs) ? (decProf.fenceWaitMs / decodeSteps) : null,
                                readbackMsPerTok: Number.isFinite(decProf.readbackMs) ? (decProf.readbackMs / decodeSteps) : null,
                                cpuSampleMsPerTok: Number.isFinite(decProf.cpuSampleMs) ? (decProf.cpuSampleMs / decodeSteps) : null,
                                decodePerTokModules,
                                text: res.text || '',
                                textHash: sha256Short(res.text || '')
                            });
                            completedSteps++;
                        }
                        if (runs.length) {
                            entry.targets.push({ targetTokens: target, summary: summarizeRuns(runs), runs });
                        }
                    }
                } catch (error) {
                    if (!this.cancelled) {
                        entry.error = error.message;
                        completedSteps = Math.min(totalSteps, completedSteps + 1 + this.targetTokens.length * this.rounds);
                    }
                } finally {
                    if (this.activeClient === client) this.activeClient = null;
                    try { client.destroy(); } catch {}
                }
            }

            // 若同时存在成功的 v2 与 v3 结果，自动生成加速比与输出一致性对照
            const v2Item = result.kernels.find(k => k.requestedKernel === 'v2' && !k.error);
            const v3Item = result.kernels.find(k => k.requestedKernel === 'v3' && !k.error);
            if (v2Item && v3Item) {
                const rows = [];
                for (const target of this.targetTokens) {
                    const t2 = v2Item.targets.find(t => t.targetTokens === target);
                    const t3 = v3Item.targets.find(t => t.targetTokens === target);
                    if (!t2 || !t3) continue;
                    const v2Tps = t2.summary.decodeTps.median;
                    const v3Tps = t3.summary.decodeTps.median;
                    const text2 = t2.runs[0]?.text || '';
                    const text3 = t3.runs[0]?.text || '';
                    rows.push({
                        targetTokens: target,
                        v2DecodeTps: v2Tps,
                        v3DecodeTps: v3Tps,
                        speedup: (Number.isFinite(v2Tps) && v2Tps > 0 && Number.isFinite(v3Tps)) ? (v3Tps / v2Tps) : null,
                        exactMatch: t2.summary.firstHash === t3.summary.firstHash,
                        prefixRatio: commonPrefixRatio(text2, text3)
                    });
                }
                result.comparison = { rows };
            }

            result.finishedAt = new Date().toISOString();
            if (this.cancelled) {
                result.state = 'cancelled';
            } else if (result.kernels.every(k => k.error)) {
                result.state = 'failed';
                result.error = result.kernels.map(k => `${k.requestedKernel}: ${k.error}`).join('；');
            } else {
                result.state = 'completed';
            }
            const reportText = formatTextReport(result);
            this.updateState({
                state: result.state,
                finishedAt: result.finishedAt,
                completedSteps: result.state === 'completed' ? totalSteps : completedSteps,
                progress: result.state === 'completed' ? '性能测试已完成' : (result.state === 'cancelled' ? '性能测试已中止并恢复原配置' : `测试失败: ${result.error}`),
                error: result.error,
                reportText
            });
            return this.snapshot();
        } catch (error) {
            result.finishedAt = new Date().toISOString();
            result.state = this.cancelled ? 'cancelled' : 'failed';
            result.error = this.cancelled ? null : error.message;
            const reportText = formatTextReport(result);
            this.updateState({
                state: result.state,
                finishedAt: result.finishedAt,
                error: result.error,
                progress: this.cancelled ? '性能测试已中止并恢复原配置' : `测试失败: ${error.message}`,
                reportText
            });
            return this.snapshot();
        } finally {
            if (this.activeClient) {
                try { this.activeClient.destroy(); } catch {}
                this.activeClient = null;
            }
            if (suspended) {
                try { await this.restoreExecutor(); } catch {}
            }
        }
    }
}

module.exports = {
    ServerLlmBenchmark,
    BENCHMARK_PROMPT,
    BENCHMARK_SEED,
    BENCHMARK_SAMPLER,
    formatTextReport
};
