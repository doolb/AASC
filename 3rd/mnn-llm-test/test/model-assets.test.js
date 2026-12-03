'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { stageModel } = require('../build');
async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mnn-assets-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const source = path.join(root, 'source');
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'model.weight'), 'weights');
    const descriptor = { files: [{ name: 'model.weight', size: 7, sha256: crypto.createHash('sha256').update('weights').digest('hex') }] };
    return { source, destination: path.join(root, 'out'), descriptor };
}
test('仅打包可信清单文件，生成一致清单', async t => {
    const f = await fixture(t);
    await fs.writeFile(path.join(f.source, 'untrusted.bin'), 'extra');
    await stageModel(f.source, f.destination, f.descriptor);
    assert.deepEqual(await fs.readdir(path.join(f.destination, 'model')), ['model.weight']);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.destination, 'model-manifest.json'))), f.descriptor);
});
for (const mode of ['missing', 'size', 'hash', 'symlink', 'traversal']) {
    test(`拒绝${mode}且不发布assets`, async t => {
        const f = await fixture(t);
        const file = path.join(f.source, 'model.weight');
        if (mode === 'missing') await fs.unlink(file);
        if (mode === 'size') f.descriptor.files[0].size++;
        if (mode === 'hash') f.descriptor.files[0].sha256 = '0'.repeat(64);
        if (mode === 'traversal') f.descriptor.files[0].name = '../outside';
        if (mode === 'symlink') { await fs.rename(file, file + '.real'); await fs.symlink(file + '.real', file); }
        await assert.rejects(stageModel(f.source, f.destination, f.descriptor));
        await assert.rejects(fs.stat(f.destination));
    });
}
