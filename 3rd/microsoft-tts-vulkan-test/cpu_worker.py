"""独立 CPU 常驻协议进程；模型、授权和 PCM 均不写入磁盘。"""

import base64
import io
import json
import os
import sys
import wave

import numpy as np

from cpu_engine import CpuEngine, prepare_inputs, validate_silences
from native_rate import change_native_rate, change_native_rate_segments, initialize_native_rate, segment_rate_values


def wav_bytes(samples, *, ssml=False):
    output = io.BytesIO()
    scaled = np.clip(samples, -1, 1) * 32767
    # 原 SSML 的 0f68d8 转换向零截断；0f5e00 在段首尾各清零一个 300 采样帧。
    # 必须在 Sonic 前执行，低幅样本的取整差异也会改变周期搜索结果。
    pcm = (scaled if ssml else np.rint(scaled)).astype('<i2')
    if ssml and pcm.size >= 300:
        pcm[:300] = 0
        pcm[-300:] = 0
    with wave.open(output, 'wb') as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(24000)
        audio.writeframes(pcm.tobytes())
    return output.getvalue()


def change_speed(audio, speed):
    """同一PCM段使用原float32 Sonic参数；不调用外部变速进程。"""
    result = change_native_rate(audio, speed)
    if not result or len(result) > 16 * 1024 * 1024:
        raise ValueError('语速处理输出无效')
    return result


def synthesize_request(engine, chunks, speed, silences=None, segment_rates=None):
    """每个独立声码器段各自变速；拼接时保留原段界和原WAV格式。"""
    segments, frames = [], 0
    segment_rate_values(speed, segment_rates, len(chunks))
    events = validate_audio_silences(chunks, silences)
    for index, chunk in enumerate(chunks):
        samples = engine.synthesize(chunk, silences=events[index]) if events[index] else engine.synthesize(chunk)
        frames += samples.size
        if frames > 24000 * 120:
            raise ValueError('音频长度超过限制')
        segments.append(wav_bytes(samples, ssml=silences is not None or segment_rates is not None))
    result = change_native_rate_segments(segments, speed, segment_rates)
    if len(result) > 16 * 1024 * 1024:
        raise ValueError('语速处理输出无效')
    return result


def validate_audio_silences(chunks, silences):
    if silences is None:
        return [[] for _ in chunks]
    if not isinstance(silences, list) or len(silences) != len(chunks) or any(not isinstance(events, list) for events in silences):
        raise ValueError('分段静音数量无效')
    result = [validate_silences(events, len(chunk)) for events, chunk in zip(silences, chunks)]
    if sum(event['durationMs'] for events in result for event in events) > 120000:
        raise ValueError('请求静音总时长超限')
    return result


def validate_request(request):
    # 饱和兼容属于进程级模型参数；请求校验不改写环境或切换共享会话。
    if not isinstance(request, dict) or not isinstance(request.get('id'), str) or len(request['id']) > 64:
        raise ValueError('请求编号无效')
    chunks, speed = request.get('chunks'), request.get('speed', 0)
    if not isinstance(chunks, list) or not 1 <= len(chunks) <= 256:
        raise ValueError('音素分句无效')
    if not isinstance(speed, int) or isinstance(speed, bool) or not -10 <= speed <= 10:
        raise ValueError('语速无效')
    total = 0
    for chunk in chunks:
        prepare_inputs(chunk)
        total += len(chunk)
    if total > 16384:
        raise ValueError('音素总数过多')
    validate_audio_silences(chunks, request.get('silences'))
    segment_rate_values(speed, request.get('segmentRates'), len(chunks))
    return chunks, speed


def emit(value):
    print(json.dumps(value, separators=(',', ':')), flush=True)


def main():
    # 不回显异常、环境、底层库诊断，防止授权和模型路径进入服务日志。
    try:
        initialize_native_rate()
        # 交由引擎读取 TTS_CPU_WIN_SATURATE，保留缺省值及环境透传语义。
        engine = CpuEngine(os.environ['TTS_CPU_MODEL_DIR'], os.environ['AASC_TTS_MODEL_LICENSE'],
                           win_saturate=None)
    except Exception:
        emit({'type': 'fatal', 'error': 'CPU 初始化失败，请检查模型、环境授权和 Python/Sonic 依赖'})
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
            result = synthesize_request(engine, chunks, speed, request.get('silences'), request.get('segmentRates'))
            emit({'id': request['id'], 'audio': base64.b64encode(result).decode('ascii')})
        except Exception:
            # 模型异常后重建整个进程，确保下个请求不继承任何损坏状态。
            emit({'id': request.get('id') if isinstance(request, dict) else None,
                  'error': 'CPU 合成失败'})
            return 1


if __name__ == '__main__':
    sys.exit(main())
