'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const {
    LlmModelManifestService
} = require('../src/apps/server/modules/llm/llm-model-manifest-service');
const {
    LlmModelDownloadService
} = require('../src/apps/server/modules/llm/llm-model-download-service');

function sha256(content) {
    return crypto.createHash('sha256').update(content).digest('hex');
}

function createRemoteFixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-llm-download-'));
    const files = {
        'config.json': Buffer.from('{"model":"test"}'),
        'weights.mnn': Buffer.from('server-cache-model')
    };
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({
        models: [{
            modelId: 'download-test',
            directory: 'download-test',
            source: {
                provider: 'modelscope',
                repository: 'MNN/Download-Test',
                revision: 'fixed-revision'
            },
            files: Object.entries(files).map(([name, content]) => ({
                name,
                size: content.length,
                sha256: sha256(content)
            }))
        }]
    }));
    return { root, files };
}

test('服务器下载指定模型后才将 LLM 缓存标记为 ready', async () => {
    const fixture = createRemoteFixture();
    const manifestService = new LlmModelManifestService({ modelRoot: fixture.root });
    const calls = [];
    const downloadService = new LlmModelDownloadService({
        manifestService,
        modelRoot: fixture.root,
        processId: 101,
        clock: () => 20260913,
        downloadFile: async (url, destination) => {
            calls.push(url);
            const filename = decodeURIComponent(new URL(url).pathname.split('/').pop());
            fs.writeFileSync(destination, fixture.files[filename]);
        }
    });

    assert.equal(manifestService.createManifest().models[0].ready, false);
    const first = await downloadService.downloadModel('download-test');
    assert.equal(first.cached, true);
    assert.equal(calls.length, 2);
    assert.equal(manifestService.createManifest().models[0].ready, true);
    assert.equal(manifestService.createManifest().models[0].files.every((file) => file.cached), true);
    assert.equal(path.basename(manifestService.resolveDownload('download-test', 'weights.mnn').path), 'weights.mnn');

    await downloadService.downloadModel('download-test');
    assert.equal(calls.length, 2);
    await downloadService.downloadModel('download-test', { force: true });
    assert.equal(calls.length, 4);
});

test('服务器模型下载 hash 失败时保留旧缓存并清理 staging', async () => {
    const fixture = createRemoteFixture();
    const manifestService = new LlmModelManifestService({ modelRoot: fixture.root });
    let corrupt = false;
    const downloadService = new LlmModelDownloadService({
        manifestService,
        modelRoot: fixture.root,
        processId: 102,
        clock: () => 20260914,
        downloadFile: async (url, destination) => {
            const filename = decodeURIComponent(new URL(url).pathname.split('/').pop());
            fs.writeFileSync(
                destination,
                corrupt ? Buffer.alloc(fixture.files[filename].length, 0x78) : fixture.files[filename]
            );
        }
    });

    await downloadService.downloadModel('download-test');
    corrupt = true;
    await assert.rejects(
        () => downloadService.downloadModel('download-test', { force: true }),
        (error) => error.code === 'MODEL_HASH_MISMATCH'
    );
    assert.equal(manifestService.createManifest().models[0].ready, true);
    assert.equal(fs.existsSync(path.join(fixture.root, 'download-test.lock')), false);
    assert.equal(fs.readdirSync(fixture.root).some((name) => name.includes('.staging-')), false);
});

test('offline 内置模型可报告 ready 但下载接口仍要求服务器实际缓存', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-llm-offline-ready-'));
    try {
        const content = Buffer.from('display-asset-only');
        fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({
            models: [{
                modelId: 'offline-test',
                directory: 'offline-test',
                source: {
                    provider: 'modelscope',
                    repository: 'MNN/Offline-Test',
                    revision: 'fixed-revision'
                },
                files: [{
                    name: 'model.bin',
                    size: content.length,
                    sha256: sha256(content)
                }]
            }]
        }));
        const metadataPath = path.join(root, 'offline-model-manifest.json');
        fs.writeFileSync(metadataPath, JSON.stringify({
            version: 1,
            models: [{ modelId: 'offline-test', revision: 'fixed-revision', files: [] }]
        }));
        const manifestService = new LlmModelManifestService({
            modelRoot: root,
            offlineModelMetadataPath: metadataPath
        });

        const model = manifestService.createManifest().models[0];
        assert.equal(model.ready, true);
        assert.equal(model.files[0].cached, true);
        assert.throws(
            () => manifestService.resolveDownload('offline-test', 'model.bin'),
            (error) => error.code === 'MODEL_NOT_READY'
        );
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('桌面模型按文件校验、重试、复用并修复同大小损坏，失败撤销旧标记', async t => {
    const { prepareDesktopModel } = require('../src/apps/server/modules/llm/desktop-model-preparation');
    const { root, files } = createRemoteFixture();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const modelId = 'download-test';
    const manifest = new LlmModelManifestService({ modelRoot: root });
    manifest.desktopDefinition = manifest.findDefinition(modelId);
    const dir = manifest.getModelDirectory(modelId);
    const states = [], calls = [];
    let corrupt = 1;
    const prepare = () => prepareDesktopModel({ manifest, modelId, signal: new AbortController().signal,
        retryMs: 1, notify: value => states.push(value.state),
        download: async (url, destination) => {
            const name = path.basename(destination);
            calls.push(name);
            fs.writeFileSync(destination, corrupt-- > 0 ? Buffer.alloc(files[name].length) : files[name]);
        } });
    await prepare();
    assert.deepEqual(calls, ['config.json', 'config.json', 'weights.mnn']);
    assert.ok(states.includes('retrying'));
    await prepare();
    assert.equal(calls.length, 3);
    const weights = path.join(dir, 'weights.mnn');
    fs.writeFileSync(weights, Buffer.alloc(files['weights.mnn'].length));
    fs.writeFileSync(path.join(dir, 'user.txt'), 'keep');
    corrupt = 3;
    await assert.rejects(prepare, /SHA-256/);
    assert.equal(manifest.createManifest().models[0].ready, false);
    assert.equal(calls.length, 6);
    await prepare();
    assert.deepEqual(calls.slice(3), Array(4).fill('weights.mnn'));
    assert.deepEqual(fs.readFileSync(weights), files['weights.mnn']);
    assert.equal(manifest.createManifest().models[0].ready, true);
    assert.equal(fs.readFileSync(path.join(dir, 'user.txt'), 'utf8'), 'keep');
    assert.ok(!fs.readdirSync(dir).some(name => name.startsWith('.prepare-')));
});
