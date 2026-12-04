"""独立 CPU 常驻协议进程；模型、授权和 PCM 均不写入磁盘。"""

import base64
import io
import json
import os
import subprocess
import sys
import wave

import numpy as np

from cpu_engine import CpuEngine, prepare_inputs


def wav_bytes(samples):
    output = io.BytesIO()
    pcm = np.rint(np.clip(samples, -1, 1) * 32767).astype('<i2')
    with wave.open(output, 'wb') as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(24000)
        audio.writeframes(pcm.tobytes())
    return output.getvalue()


def change_speed(audio, speed):
    """参考表明速度在模型之后生效；用有界 atempo 链保留音高。"""
    if speed == 0:
        return audio
    factor = max(1 / 3, 1 + speed / 10)
    filters = []
    while factor < 0.5:
        filters.append('atempo=0.5')
        factor /= 0.5
    filters.append(f'atempo={factor:.9f}')
    result = subprocess.run(
        [os.environ.get('TTS_CPU_FFMPEG', 'ffmpeg'), '-v', 'error', '-nostdin', '-i', 'pipe:0',
         '-af', ','.join(filters), '-f', 's16le', '-ac', '1', '-ar', '24000', 'pipe:1'],
        input=audio, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30, check=True)
    if not result.stdout or len(result.stdout) > 16 * 1024 * 1024 - 44:
        raise ValueError('语速处理输出无效')
    return wav_bytes(np.frombuffer(result.stdout, dtype='<i2').astype(np.float32) / 32767)


def validate_request(request):
    if not isinstance(request, dict) or not isinstance(request.get('id'), str) or len(request['id']) > 64:
        raise ValueError('请求编号无效')
    chunks, speed = request.get('chunks'), request.get('speed', 0)
    if not isinstance(chunks, list) or not 1 <= len(chunks) <= 64:
        raise ValueError('音素分句无效')
    if not isinstance(speed, int) or isinstance(speed, bool) or not -10 <= speed <= 10:
        raise ValueError('语速无效')
    total = 0
    for chunk in chunks:
        prepare_inputs(chunk)
        total += len(chunk)
    if total > 4096:
        raise ValueError('音素总数过多')
    return chunks, speed


def emit(value):
    print(json.dumps(value, separators=(',', ':')), flush=True)


def main():
    # 不回显异常、环境、底层库诊断，防止授权和模型路径进入服务日志。
    try:
        engine = CpuEngine(os.environ['TTS_CPU_MODEL_DIR'], os.environ['AASC_TTS_MODEL_LICENSE'])
    except Exception:
        emit({'type': 'fatal', 'error': 'CPU 模型初始化失败，请检查模型、环境授权和 Python 依赖'})
        return 1
    emit({'type': 'ready'})
    while True:
        line = sys.stdin.buffer.readline(256 * 1024 + 1)
        if not line:
            return 0
        if len(line) > 256 * 1024:
            return 1
        request = None
        try:
            request = json.loads(line)
            chunks, speed = validate_request(request)
            audio = [engine.synthesize(chunk) for chunk in chunks]
            samples = np.concatenate(audio)
            if samples.size > 24000 * 120:
                raise ValueError('音频长度超过限制')
            result = change_speed(wav_bytes(samples), speed)
            emit({'id': request['id'], 'audio': base64.b64encode(result).decode('ascii')})
        except Exception:
            # 模型异常后重建整个进程，确保下个请求不继承任何损坏状态。
            emit({'id': request.get('id') if isinstance(request, dict) else None,
                  'error': 'CPU 合成失败'})
            return 1


if __name__ == '__main__':
    sys.exit(main())
