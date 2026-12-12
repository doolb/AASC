'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { hashFile } = require('./apk-artifact');

const prefix = '../../src/apps/web-mediacenter/ui/public/js/';
const sourceRoot = path.resolve(__dirname, prefix);

// 只复制共享入口实际依赖的模块。叶子先写入，依赖变动会逐级刷新浏览器缓存。
async function stageSharedIK(folder, ammoVersion) {
    const directory = path.join(folder, 'shared-ik');
    const binary = 'vendor/human-ik/human-ik-simd.wasm';
    await fs.mkdir(path.join(directory, path.dirname(binary)), { recursive: true });
    await fs.copyFile(path.join(sourceRoot, binary), path.join(directory, binary));
    const version = async file => (await hashFile(path.join(directory, file))).sha256.slice(0, 12);
    const binaryHash = await version(binary);
    const versions = new Map();
    async function copy(file) {
        if (versions.has(file)) return versions.get(file);
        let source = await fs.readFile(path.join(sourceRoot, file), 'utf8');
        source = source.replace(/human-ik-simd\.wasm\?v=\w+/u, 'human-ik-simd.wasm?v=' + binaryHash);
        const imports = new Set([...source.matchAll(/['"]\.\/(mmd-[\w-]+\.mjs)['"]/gu)].map(match => match[1]));
        for (const dependency of imports) {
            // Ammo 加载器沿用独立页已处理的子目录路径，与 PMX 共用同一个实例。
            const url = dependency === 'mmd-ammo-physics.mjs'
                ? '../' + dependency + '?v=' + ammoVersion : './' + dependency + '?v=' + await copy(dependency);
            source = source.replaceAll('./' + dependency, url);
        }
        await fs.writeFile(path.join(directory, file), source);
        versions.set(file, await version(file));
        return versions.get(file);
    }
    for (const file of ['mmd-human-ik.mjs', 'mmd-reply-ik-gestures.mjs', 'mmd-human-mixer.mjs', 'mmd-ik-plan.mjs']) await copy(file);
    return source => {
        for (const [file, hash] of versions) source = source.replaceAll(prefix + file, './shared-ik/' + file + '?v=' + hash);
        if (source.includes(prefix)) throw new Error('独立页存在未打包的正式人体模块');
        return source;
    };
}

module.exports = { stageSharedIK };
