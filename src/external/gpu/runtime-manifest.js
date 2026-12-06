'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// 正式包必须自带匹配平台的资源；核验全部文件，避免程序和动态库混用旧版本。
function verifyRuntime(directory, kind, platform = `${process.platform}-${process.arch}`) {
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    if (manifest.schemaVersion !== 1 || manifest.platform !== platform || !Array.isArray(manifest.files)) {
        throw new Error('GPU运行资源清单或平台无效');
    }
    const required = [`bin/aasc-${kind}-worker`, ...(kind === 'llm' ? ['lib/libMNN.so'] : [])];
    for (const name of required) if (!manifest.files.some(file => file.name === name)) throw new Error(`GPU资源清单缺少${name}`);
    for (const entry of manifest.files) {
        if (!/^(?:bin\/aasc-(?:asr|voiceprint|llm|vision)-worker|lib\/libMNN\.so)$/.test(entry.name)) throw new Error('GPU资源路径无效');
        const file = path.join(directory, entry.name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== entry.size) throw new Error(`GPU资源尺寸无效: ${entry.name}`);
        const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        if (digest !== entry.sha256) throw new Error(`GPU资源校验失败: ${entry.name}`);
    }
    return path.join(directory, required[0]);
}
module.exports = { verifyRuntime };
