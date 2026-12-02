'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { patchSenseVoice, replaceExactlyOnce, isValidArtifact } = require('../scripts/ops/prepare-android-asr-shared');

test('上游加载补丁要求每个锚点唯一，防止源码变化后静默失效', () => {
    assert.throws(() => replaceExactlyOnce('x x', 'x', 'a'), /停止构建/);
    assert.throws(() => replaceExactlyOnce('other', 'x', 'a'), /停止构建/);
    assert.throws(() => patchSenseVoice('unexpected upstream revision'), /停止构建/);
});

test('缓存同时绑定完整输入指纹与生成AAR摘要，损坏或旧构建不得复用', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aasc-shared-aar-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const artifact = path.join(root, 'sherpa-onnx-aasc-shared.aar');
    const data = Buffer.from('fixture-aar');
    await fs.writeFile(artifact, data);
    await fs.writeFile(path.join(root, 'manifest.json'), JSON.stringify({ schemaVersion: 1, fingerprint: 'expected',
        aarSha256: crypto.createHash('sha256').update(data).digest('hex') }));
    assert.equal(await isValidArtifact(root, 'expected'), true);
    assert.equal(await isValidArtifact(root, 'different-inputs'), false);
    await fs.writeFile(artifact, 'damaged');
    assert.equal(await isValidArtifact(root, 'expected'), false);
});
