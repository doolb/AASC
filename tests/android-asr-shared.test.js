'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDisplayCpuStatus } = require('../src/apps/server/modules/media/display-cpu-status');

test('ASR报告区分六个核心、三个工作槽及六个推理线程，保留实际共享字节', () => {
    const state = normalizeDisplayCpuStatus({ asr: { totalCoreCount: 6, runtime: {
        slotCount: 99, threadCount: 99,
        workers: [{ group: 'big', cpuMask: '16', numThreads: 1 }, { group: 'big', cpuMask: '32', numThreads: 1 },
            { group: 'little', cpuMask: '15', numThreads: 4 }],
        sharedWeights: { available: true, modelCount: 1, initializerBytes: 236688124, initializerCount: 917 }
    } }, tts: {} });
    assert.equal(state.asr.totalCoreCount, 6);
    assert.equal(state.asr.runtime.slotCount, 3);
    assert.equal(state.asr.runtime.threadCount, 6);
    assert.equal(state.asr.runtime.sharedWeights.initializerBytes, 236688124);
});

test('ASR实际状态兼容旧APK，并剔除不合法的工作组及共享数值', () => {
    assert.equal(Object.hasOwn(normalizeDisplayCpuStatus({ asr: {}, tts: {} }).asr, 'runtime'), false);
    const state = normalizeDisplayCpuStatus({ asr: { runtime: { workers: [
        { group: 'little', cpuMask: '15', numThreads: 4 },
        { group: 'little', cpuMask: '15', numThreads: 0 },
        { group: 'other', cpuMask: '16', numThreads: 1 }
    ], sharedWeights: { available: 'true', modelCount: -1, initializerBytes: Infinity } } }, tts: {} });
    assert.equal(state.asr.runtime.slotCount, 1);
    assert.equal(state.asr.runtime.threadCount, 4);
    assert.deepEqual(state.asr.runtime.sharedWeights, { available: false, modelCount: 0, initializerBytes: 0, initializerCount: 0 });
});


test('ASR只读运行偏好保留合法布尔值，旧APK及非法值不伪造已应用状态', () => {
    for (const value of [true, false]) {
        const state = normalizeDisplayCpuStatus({ asr: { runtime: { workers: [], preferBigCores: value } }, tts: {} });
        assert.equal(state.asr.runtime.preferBigCores, value);
    }
    for (const value of [undefined, 'true', 1, null]) {
        const state = normalizeDisplayCpuStatus({ asr: { runtime: { workers: [], preferBigCores: value } }, tts: {} });
        assert.equal(Object.hasOwn(state.asr.runtime, 'preferBigCores'), false);
    }
});
