const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { createWriteStream } = require('node:fs');
const yazl = require('yazl');
const root = path.resolve(__dirname, '..');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
async function main() {
    const native = path.resolve(process.argv[2] || path.join(root, 'artifacts/dx12-compute'));
    const output = path.join(root, 'artifacts/gpu-encoder');
    await fs.mkdir(output, { recursive: true });
    const entries = [
        ['Aasc.Streamer.Plugin.GpuEncoder.dll', path.join(root, 'plugins/GpuEncoder/bin/Release/net471/Aasc.Streamer.Plugin.GpuEncoder.dll')],
        ['native/AascGpuEncoder.dll', path.join(native, 'AascGpuEncoder.dll')],
        ['minih264-CC0.txt', path.join(root, 'tools/Dx12ComputeProbe/minih264-CC0.txt')]
    ];
    for (const name of (await fs.readdir(path.join(native, 'shaders'))).sort()) {
        if (!/^[A-Za-z0-9.-]+\.(hlsl|h|cso)$/.test(name)) continue;
        entries.push(['native/shaders/' + name, path.join(native, 'shaders', name)]);
    }
    const files = [], zip = new yazl.ZipFile();
    for (const [relative, source] of entries) {
        if (!(await fs.lstat(source)).isFile()) throw new Error('Only regular package files are allowed');
        const data = await fs.readFile(source);
        files.push({ path: relative, bytes: data.length, sha256: hash(data) });
        zip.addBuffer(data, relative);
    }
    const version = '1.0.0-' + hash(JSON.stringify(files)).slice(0, 12);
    const manifest = { format: 1, id: 'gpu-encoder', version, entryAssembly: entries[0][0], files };
    zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2) + '\n'), 'plugin-package.json');
    const archive = path.join(output, `gpu-encoder-${version}.zip`);
    zip.end();
    await pipeline(zip.outputStream, createWriteStream(archive));
    const bytes = await fs.readFile(archive);
    const report = { version, archive, bytes: bytes.length, sha256: hash(bytes), files: files.length };
    await fs.writeFile(path.join(output, 'package.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
