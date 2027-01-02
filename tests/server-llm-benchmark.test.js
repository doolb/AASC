'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ServerLlmBenchmark } = require('../src/apps/server/modules/llm/server-llm-benchmark');

test('一键性能测试支持预热、64/128 token 多轮均值/中位数、v2 vs v3 对比与配置恢复', async () => {
    let suspended = 0, restored = 0;
    const states = [];
    const benchmark = new ServerLlmBenchmark({
        getModelDirectory: () => '/mock-model',
        suspendExecutor: async () => { suspended++; },
        restoreExecutor: async () => { restored++; },
        onStateChange: s => states.push(s.state),
        targetTokens: [64, 128],
        rounds: 2,
        createClient: ({ init }) => {
            const isV3 = init.kernel === 'v3';
            return {
                async start() {
                    return {
                        ready: true,
                        device: 'NVIDIA P106-100',
                        localMemoryMiB: 6266,
                        allocatedDeviceMiB: 610,
                        backend: 'qwen-vulkan+vision-vulkan',
                        kernel: isV3 ? 'v3-nvidia-warp' : 'v2-intel-subgroup',
                        requestedKernel: init.kernel,
                        driverVersion: '536.67.0.0',
                        vulkanVersion: '1.3.242',
                        subgroupSize: 32,
                        timestampSupported: true,
                        modelLoadMs: isV3 ? 1850 : 1920
                    };
                },
                async request(payload) {
                    const tok = payload.maxTokens;
                    const msPerTok = isV3 ? 12 : 25;
                    const decodeMs = tok * msPerTok;
                    return {
                        text: `水星、金星、地球、火星是太阳系内行星（${tok}）`,
                        usage: { prompt_tokens: 40, completion_tokens: tok, total_tokens: 40 + tok },
                        metrics: {
                            prefillMs: isV3 ? 60 : 95,
                            decodeMs,
                            ttftMs: isV3 ? 62 : 98,
                            decodeSteps: Math.max(tok - 1, 1),
                            profile: {
                                decode: {
                                    gpuComputeMs: decodeMs * 0.85,
                                    queueSubmitMs: tok * 0.15,
                                    fenceWaitMs: decodeMs * 0.9,
                                    readbackMs: tok * 0.02,
                                    cpuSampleMs: tok * 0.03,
                                    modules: {
                                        gemvMs: decodeMs * 0.45,
                                        lmHeadMs: decodeMs * 0.25,
                                        deltanetRecurMs: decodeMs * 0.1,
                                        deltanetConvMs: decodeMs * 0.02,
                                        gqaAttnMs: decodeMs * 0.02,
                                        rmsnormMs: decodeMs * 0.01,
                                        qkRopeMs: decodeMs * 0.005,
                                        swigluMs: decodeMs * 0.005,
                                        sampleGpuMs: decodeMs * 0.02
                                    }
                                }
                            }
                        }
                    };
                },
                destroy() {}
            };
        }
    });

    const finalState = await benchmark.start({ mode: 'compare' });
    assert.equal(finalState.state, 'completed');
    assert.equal(suspended, 1);
    assert.equal(restored, 1);
    assert.match(finalState.reportText, /NVIDIA P106-100/);
    assert.match(finalState.reportText, /v2-intel-subgroup/);
    assert.match(finalState.reportText, /v3-nvidia-warp/);
    assert.match(finalState.reportText, /v2 vs v3 对比与一致性结论/);
    assert.match(finalState.reportText, /输出完全一致=是/);
    assert.match(finalState.reportText, /加速比 2\.08x/);
    assert.ok(states.includes('running'));
    assert.equal(states.at(-1), 'completed');
});

test('性能测试中止时立即停止子进程并恢复原有执行器', async () => {
    let restored = 0, destroyed = 0;
    let releaseRequest;
    const benchmark = new ServerLlmBenchmark({
        getModelDirectory: () => '/mock-model',
        suspendExecutor: async () => {},
        restoreExecutor: async () => { restored++; },
        targetTokens: [64],
        rounds: 2,
        createClient: () => ({
            async start() { return { ready: true, device: 'Intel HD 610', kernel: 'v2-intel-subgroup' }; },
            request() { return new Promise((_, reject) => { releaseRequest = reject; }); },
            destroy() { destroyed++; releaseRequest?.(new Error('cancelled')); }
        })
    });

    const running = benchmark.start({ mode: 'current' });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(benchmark.cancel(), true);
    const done = await running;
    assert.equal(done.state, 'cancelled');
    assert.equal(restored, 1);
    assert.ok(destroyed >= 1);
});
