const fs = require('node:fs');
const { spawn } = require('node:child_process');

function readWavFileFromBuffer(buffer) {
    if (!Buffer.isBuffer(buffer)) {
        throw new TypeError('WAV 输入必须是 Buffer');
    }
    if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
        throw new Error('音频不是 WAV 格式');
    }

    let dataOffset = 12;
    let sampleRate = 16000;
    let dataSize = 0;
    let bitsPerSample = 16;
    let channels = 1;
    let format = 1;

    while (dataOffset < buffer.length - 8) {
        const chunkId = buffer.toString('ascii', dataOffset, dataOffset + 4);
        const chunkSize = buffer.readUInt32LE(dataOffset + 4);

        if (chunkId === 'fmt ' && chunkSize >= 16 && dataOffset + 24 <= buffer.length) {
            format = buffer.readUInt16LE(dataOffset + 8);
            channels = buffer.readUInt16LE(dataOffset + 10);
            sampleRate = buffer.readUInt32LE(dataOffset + 12);
            bitsPerSample = buffer.readUInt16LE(dataOffset + 22);
        } else if (chunkId === 'data') {
            dataSize = Math.min(chunkSize, buffer.length - dataOffset - 8);
            dataOffset += 8;
            break;
        }
        if (chunkSize > buffer.length - dataOffset - 8) throw new Error('WAV chunk越界');
        dataOffset += 8 + chunkSize + (chunkSize % 2);
    }

    if (dataSize === 0) {
        return { samples: new Float32Array(0), sampleRate: 16000 };
    }

    if (channels < 1 || channels > 32 || sampleRate < 1 || ![1, 3].includes(format)
        || ![8, 16, 24, 32].includes(bitsPerSample) || (format === 3 && bitsPerSample !== 32)) throw new Error('WAV格式不支持');
    const bytesPerSample = bitsPerSample / 8;
    const sampleCount = Math.floor(dataSize / bytesPerSample / channels);
    const samples = new Float32Array(sampleCount);

    for (let i = 0; i < sampleCount; i++) {
        let sum = 0;
        for (let channel = 0; channel < channels; channel++) {
            const offset = dataOffset + (i * channels + channel) * bytesPerSample;
            const value = format === 3 ? buffer.readFloatLE(offset)
                : bitsPerSample === 8 ? (buffer.readUInt8(offset) - 128) / 128
                : buffer.readIntLE(offset, bytesPerSample) / (2 ** (bitsPerSample - 1));
            if (!Number.isFinite(value)) throw new Error('WAV含非有限样本');
            sum += value;
        }
        samples[i] = sum / channels;
    }

    return { samples, sampleRate };
}

function readWavFileFromPath(filePath) {
    const buffer = fs.readFileSync(filePath);

    if (buffer.toString('ascii', 0, 4) !== 'RIFF') {
        return convertAudioFile(filePath);
    }

    return readWavFileFromBuffer(buffer);
}

function convertAudioBuffer(buffer) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const stdoutChunks = [];
        const stderrChunks = [];
        const ffmpeg = spawn('ffmpeg', [
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            'pipe:0',
            '-ar',
            '16000',
            '-ac',
            '1',
            '-f',
            'wav',
            'pipe:1'
        ], { stdio: ['pipe', 'pipe', 'pipe'] });

        const fail = (error) => {
            if (settled) return;
            settled = true;
            reject(error);
        };

        ffmpeg.stdout.on('data', chunk => stdoutChunks.push(chunk));
        ffmpeg.stderr.on('data', chunk => stderrChunks.push(chunk));
        ffmpeg.on('error', error => fail(new Error(`ffmpeg 启动失败: ${error.message}`)));
        ffmpeg.on('close', code => {
            if (settled) return;
            if (code !== 0) {
                const detail = Buffer.concat(stderrChunks).toString('utf8').trim();
                return fail(new Error(`ffmpeg 音频转换失败(${code}): ${detail || '未知错误'}`));
            }

            try {
                resolve(readWavFileFromBuffer(Buffer.concat(stdoutChunks)));
            } catch (error) {
                fail(new Error(`ffmpeg 输出音频解析失败: ${error.message}`));
            }
        });

        ffmpeg.stdin.on('error', error => fail(new Error(`ffmpeg 输入失败: ${error.message}`)));
        ffmpeg.stdin.end(buffer);
    });
}

async function readAudioInput(audioInput) {
    if (Buffer.isBuffer(audioInput)) {
        if (audioInput.toString('ascii', 0, 4) === 'RIFF') {
            return readWavFileFromBuffer(audioInput);
        }
        return convertAudioBuffer(audioInput);
    }

    if (typeof audioInput === 'string' && audioInput) {
        const bytes = await fs.promises.readFile(audioInput);
        return bytes.toString('ascii', 0, 4) === 'RIFF' ? readWavFileFromBuffer(bytes) : convertAudioBuffer(bytes);
    }

    throw new TypeError('ASR 音频输入必须是 Buffer 或文件路径');
}

function describeAudioInput(audioInput) {
    return Buffer.isBuffer(audioInput) ? `内存音频 ${audioInput.length}B` : String(audioInput);
}

function convertAudioFile(filePath) {
    try {
        const { execFileSync } = require('child_process');
        const inputBuffer = fs.readFileSync(filePath);
        const convertedBuffer = execFileSync('ffmpeg', [
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            'pipe:0',
            '-ar',
            '16000',
            '-ac',
            '1',
            '-f',
            'wav',
            'pipe:1'
        ], { input: inputBuffer, stdio: ['pipe', 'pipe', 'pipe'] });
        return readWavFileFromBuffer(convertedBuffer);
    } catch (e) {
        return { samples: new Float32Array(0), sampleRate: 16000 };
    }
}


async function normalizeAudioInput(input) {
    const decoded = await readAudioInput(input);
    if (decoded.sampleRate === 16000) return decoded;
    const bytes = Buffer.isBuffer(input) ? input : await fs.promises.readFile(input);
    return convertAudioBuffer(bytes);
}
module.exports = { readWavFileFromPath, readWavFileFromBuffer, readAudioInput, normalizeAudioInput, convertAudioBuffer };
