'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const voiceSource = path.join(root, '3rd/tts-server/android-asr/vk_onnx');
const windows = process.platform === 'win32' || process.argv.includes('--windows');
const platform = windows ? 'win32-x64' : `${process.platform}-${process.arch}`;
const output = path.join(root, windows ? 'build/desktop-gpu-win32' : 'build/desktop-gpu');
const mnnRevision = 'd407447ed56c4121a11ccbd266dc184ca1ead0c2';

async function writeChanged(file, content) {
    try { if (await fs.promises.readFile(file, 'utf8') === content) return; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await fs.promises.writeFile(file, content);
}

async function atomicCopy(source, destination, executable = false) {
    const temporary = `${destination}.${process.pid}.tmp`;
    try {
        await fs.promises.copyFile(source, temporary);
        if (executable) await fs.promises.chmod(temporary, 0o755);
        await fs.promises.rename(temporary, destination);
    } finally { await fs.promises.rm(temporary, { force: true }); }
}

function run(file, args, temp) {
    return new Promise((resolve, reject) => {
        const temporary = temp || path.join(root, 'tmp/gpu-build');
        fs.mkdirSync(temporary, { recursive: true });
        const child = spawn(file, args, { cwd: root, stdio: 'inherit', env: { ...process.env, TMPDIR: temporary, ...(temp ? { TMP: temp, TEMP: temp } : {}) } });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${file} 失败(${code})`)));
    });
}

// 所有着色器由受版本控制源码重新编译，正式APK和Linux构建共用生成目录。
async function generateShaders(target, llmOnly = false) {
    await fs.promises.mkdir(target, { recursive: true });
    const groups = {
        shaders_spv: ['embed_pe', 'layernorm', 'quantize_row', 'qlinear', 'qlinear_fp16', 'qlinear_int8',
            'mha_qk', 'mha_softmax', 'mha_pv', 'fsmn_conv', 'gfx_fullscreen_vert', 'gfx_embed_pe', 'gfx_ln_stats',
            'gfx_ln_apply', 'gfx_qlinear', 'gfx_mha_qk', 'gfx_sm_stats', 'gfx_mha_pv', 'gfx_fsmn', 'gfx_copy', 'gfx_ctc_argmax'],
        vp_shaders_spv: ['vp_conv1x1', 'vp_conv3x3', 'vp_conv1x1_fp16', 'vp_conv3x3_fp16', 'vp_stats_pool'],
        llm_shaders_spv: ['llm_q4_gemv_v2', 'llm_q4_gemm_v2', 'llm_q4_gemv_v3_nv', 'llm_q4_gemm_v3_nv',
            'llm_rmsnorm', 'llm_rmsnorm_v3_nv', 'llm_deltanet_conv', 'llm_deltanet_recur', 'llm_deltanet_recur_v3_nv',
            'llm_qk_rope', 'llm_qk_rope_v3_nv', 'llm_gqa_attn', 'llm_gqa_attn_v3_nv', 'llm_swiglu',
            'llm_argmax', 'llm_logit_penalty', 'llm_topk', 'llm_deepstack'],
        vit_shaders_spv: ['vit_resize_patchify', 'vit_q4_gemm_v2', 'vit_pos_embed', 'vit_layernorm', 'vit_rope2d', 'vit_attn'],
        vision_onnx_shaders_spv: ['onnx_conv2d_tiled', 'onnx_conv2d_dw', 'onnx_matmul_tiled', 'onnx_pool',
            'onnx_elementwise', 'onnx_reduce_softmax', 'onnx_tensor_ops', 'onnx_conv_transpose',
            'onnx_pack_nc4hw4', 'onnx_conv2d_nc4hw4_f16', 'onnx_conv2d_nc4hw4_f16_s1', 'onnx_conv2d_dw_nc4hw4_f16',
            'onnx_conv_transpose_nc4hw4_f16', 'onnx_elem_pool_resize_nc4hw4_f16']
    };
    for (const [header, names] of Object.entries(groups)) {
        if (llmOnly && !/^(llm|vit)_/.test(header)) continue;
        let content = '#pragma once\n#include <cstdint>\n';
        for (const name of names) {
            const file = name === 'gfx_fullscreen_vert' ? 'gfx_fullscreen.vert' : `${name}.${name.startsWith('gfx_') ? 'frag' : 'comp'}`;
            const destination = path.join(target, `${name}.spv`);
            const shaderRoot = (name.startsWith('llm_') || name.startsWith('vit_')) ? path.join(root, '3rd/mnn-llm-test/vk_llm') : voiceSource;
            await run('glslangValidator', ['-V', '--target-env', 'vulkan1.1', '-o', destination, path.join(shaderRoot, 'shaders', file)]);
            await run('spirv-val', ['--target-env', 'vulkan1.1', destination]);
            const bytes = await fs.promises.readFile(destination);
            const words = Array.from({ length: bytes.length / 4 }, (_, index) => `0x${bytes.readUInt32LE(index * 4).toString(16)}u`);
            content += `static const uint32_t spv_${name}[] = {${words.join(',')}};\n`;
        }
        await writeChanged(path.join(target, `${header}.h`), content);
    }
    if (llmOnly) return;
    const source = await fs.promises.readFile(path.join(voiceSource, 'vp_gles_shaders.h'), 'utf8');
    let header = '#pragma once\n#include <cstdint>\n';
    for (const [name, original] of [['linear', 'VP_CONV1X1_MRT4_FP16_FS'], ['conv', 'VP_CONV3X3_MRT4_FP16_FS'], ['pool', 'VP_STATS_POOL_FS']]) {
        const match = new RegExp(`const char\\* ${original} = R"\\(([\\s\\S]*?)\\)";`).exec(source);
        if (!match) throw new Error(`缺少声纹着色器: ${original}`);
        let binding = 0;
        const fields = [];
        let shader = match[1].replace('#version 300 es', '#version 450');
        shader = shader.replace(/uniform\s+(?:(?:highp|mediump)\s+)?(sampler\w+)\s+(\w+)\s*;/g,
            (_, type, uniform) => `layout(set=0,binding=${binding++}) uniform ${type} ${uniform};`);
        shader = shader.replace(/uniform int (\w+);/g, (_, field) => { fields.push(`int ${field};`); return ''; });
        shader = shader.replace(/out vec4 outColor;/, 'layout(location=0) out vec4 outColor;');
        shader = shader.replace('#version 450', `#version 450\nlayout(push_constant) uniform Params { ${fields.join(' ')} };`);
        const file = path.join(target, `vp_mrt_${name}.frag`);
        const binary = path.join(target, `vp_mrt_${name}.spv`);
        await fs.promises.writeFile(file, shader);
        // 旧Adreno540无法链接原始conv3x3控制流，-Os等价简化后可编译；不改变mediump或FP16附件。
        await run('glslangValidator', ['-V', '--target-env', 'vulkan1.1', ...(name === 'conv' ? ['-Os'] : []), '-o', binary, file]);
        await run('spirv-val', ['--target-env', 'vulkan1.1', binary]);
        const bytes = await fs.promises.readFile(binary);
        const words = Array.from({ length: bytes.length / 4 }, (_, i) => `0x${bytes.readUInt32LE(i * 4).toString(16)}u`);
        header += `static const uint32_t spv_vp_mrt_${name}[] = {${words.join(',')}};\n`;
    }
    await writeChanged(path.join(target, 'vp_mrt_spv.h'), header);
}

async function prepareWindows(generated) {
    const tempRoot = path.join(root, 'tmp/ai');
    await fs.promises.mkdir(tempRoot, { recursive: true });
    const temp = await fs.promises.mkdtemp(path.join(tempRoot, 'windows-llm-'));
    try {
        return await buildWindows(generated, temp);
    } finally {
        await fs.promises.rm(temp, { recursive: true, force: true });
    }
}

async function buildWindows(generated, temp) {
    const args = ['-S', path.join(root, 'src/native/gpu-inference'), '-B', output, '-G', 'Ninja',
        '-DCMAKE_BUILD_TYPE=Release', `-DGPU_GENERATED=${generated}`, `-DMNN_REVISION=${mnnRevision}`];
    if (process.platform === 'win32') {
        if (process.arch !== 'x64') throw new Error('Windows 本机 LLM 要求 x64');
        args.push('-DCMAKE_CXX_COMPILER=g++');
    } else {
        args.push('-DCMAKE_SYSTEM_NAME=Windows', '-DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-g++',
            '-DCMAKE_DLLTOOL=x86_64-w64-mingw32-dlltool');
    }
    await run('cmake', args, temp);
    await run('cmake', ['--build', output, '--parallel', '2'], temp);
    const runtime = path.join(root, 'src/native/gpu-inference/runtime', platform);
    const name = 'bin/aasc-llm-worker.exe';
    await fs.promises.mkdir(path.join(runtime, 'bin'), { recursive: true });
    await atomicCopy(path.join(output, name), path.join(runtime, name), true);
    const content = await fs.promises.readFile(path.join(runtime, name));
    const files = [{ name, size: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') }];
    const manifest = path.join(output, 'manifest.json');
    await fs.promises.writeFile(manifest, JSON.stringify({ schemaVersion: 1, platform, mnnRevision, files }, null, 2));
    await atomicCopy(manifest, path.join(runtime, 'manifest.json'));
    return output;
}

async function prepare({ shadersOnly = false, audioOnly = false } = {}) {
    const generated = path.join(output, 'generated');
    if (windows && audioOnly) throw new Error('Windows 仅支持构建 LLM');
    await generateShaders(generated, windows && !shadersOnly);
    if (shadersOnly) return generated;
    let mnnLibrary = '';
    if (!audioOnly) {
        const mnnSource = path.join(root, 'build/third_party/MNN');
        if (!fs.existsSync(mnnSource)) {
            await fs.promises.mkdir(path.dirname(mnnSource), { recursive: true });
            await run('git', ['clone', '--filter=blob:none', '--no-checkout', 'https://github.com/alibaba/MNN.git', mnnSource]);
            await run('git', ['-C', mnnSource, 'checkout', '--detach', mnnRevision]);
        }
        if (execFileSync('git', ['-C', mnnSource, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== mnnRevision)
            throw new Error('MNN源码revision与正式GPU固定版本不符');
        if (windows) return prepareWindows(generated);
        const build = path.join(root, 'build/mnn-desktop-gpu-gcc14');
        mnnLibrary = path.join(build, 'libMNN.so');
        const args = ['-S', mnnSource, '-B', build, '-DMNN_BUILD_LLM=ON', '-DMNN_BUILD_LLM_OMNI=ON',
            '-DMNN_VULKAN=ON', '-DMNN_VULKAN_IMAGE=OFF', '-DMNN_USE_SYSTEM_LIB=ON', '-DMNN_LOW_MEMORY=ON',
            '-DMNN_SUPPORT_TRANSFORMER_FUSE=ON', '-DMNN_BUILD_SHARED_LIBS=ON', '-DMNN_SEP_BUILD=OFF',
            '-DMNN_IMGCODECS=ON', '-DLLM_SUPPORT_HTTP_RESOURCE=OFF', '-DCMAKE_BUILD_TYPE=Release'];
        if (fs.existsSync('/usr/bin/g++-14')) args.push('-DCMAKE_C_COMPILER=gcc-14', '-DCMAKE_CXX_COMPILER=g++-14');
        await run('cmake', args);
        await run('cmake', ['--build', build, '--target', 'MNN', '--parallel', '2']);
    }
    await run('cmake', ['-S', path.join(root, 'src/native/gpu-inference'), '-B', output,
        '-DCMAKE_BUILD_TYPE=Release', `-DGPU_GENERATED=${generated}`, `-DMNN_DESKTOP_LIBRARY=${mnnLibrary}`]);
    await run('cmake', ['--build', output, '--parallel', '2']);
    const bin = path.join(output, 'bin');
    for (const kind of ['asr', 'voiceprint']) await atomicCopy(path.join(bin, 'aasc-audio-worker'), path.join(bin, `aasc-${kind}-worker`), true);
    const binary = await fs.promises.readFile(path.join(bin, 'aasc-audio-worker'));
    await fs.promises.writeFile(path.join(output, 'manifest.json'), JSON.stringify({ schemaVersion: 1,
        platform: `${process.platform}-${process.arch}`, sha256: crypto.createHash('sha256').update(binary).digest('hex') }, null, 2));
    // 正式包直接携带平台运行资源，启动不依赖3rd源码、编译器或本机build路径。
    const runtime = path.join(root, 'src/native/gpu-inference/runtime', `${process.platform}-${process.arch}`);
    await fs.promises.mkdir(path.join(runtime, 'bin'), { recursive: true });
    await fs.promises.mkdir(path.join(runtime, 'lib'), { recursive: true });
    const files = [];
    for (const kind of ['asr', 'voiceprint', 'vision', ...(!audioOnly ? ['llm'] : [])]) {
        const name = `aasc-${kind}-worker`;
        const destination = path.join(runtime, 'bin', name);
        await atomicCopy(path.join(bin, name), destination, true);
        const content = await fs.promises.readFile(destination);
        files.push({ name: `bin/${name}`, size: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') });
    }
    if (mnnLibrary) {
        const destination = path.join(runtime, 'lib/libMNN.so');
        await atomicCopy(mnnLibrary, destination);
        const content = await fs.promises.readFile(destination);
        files.push({ name: 'lib/libMNN.so', size: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') });
    }
    const manifestPath = path.join(runtime, 'manifest.json');
    const temporaryManifest = `${manifestPath}.${process.pid}.tmp`;
    await fs.promises.writeFile(temporaryManifest, JSON.stringify({ schemaVersion: 1,
        platform: `${process.platform}-${process.arch}`, mnnRevision, files }, null, 2));
    await fs.promises.rename(temporaryManifest, manifestPath);
    return output;
}

if (require.main === module) prepare({ shadersOnly: process.argv.includes('--shaders-only'), audioOnly: process.argv.includes('--audio-only') })
    .catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { prepare, generateShaders, run };
