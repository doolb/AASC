"""受限原版语速研究；使用系统 Sonic，不调用 Wine 或微软 Linux SDK。"""
import ctypes
import ctypes.util
from functools import lru_cache
import io
import math
import struct
import sys
import wave

# 整数语速在晓晓原 SSML 路径得到的 float32 speed；逐位保留原实测值。
_RATES = tuple(map(float.fromhex, (
    '0x1.555556p-2', '0x1.555556p-2', '0x1.555556p-2', '0x1.555556p-2',
    '0x1.99999cp-2', '0x1.000000p-1', '0x1.333334p-1', '0x1.666668p-1',
    '0x1.99999ap-1', '0x1.ccccccp-1', '0x1.000000p+0', '0x1.19999ap+0',
    '0x1.333334p+0', '0x1.4cccccp+0', '0x1.666666p+0', '0x1.800000p+0',
    '0x1.999998p+0', '0x1.b33334p+0', '0x1.cccccep+0', '0x1.e66666p+0',
    '0x1.000000p+1',
)))
_MAX_FRAMES = 24000 * 60 * 30


@lru_cache(maxsize=1)
def _load_sonic():
    """只加载本机共享库；缺少库或必要符号时报告可处理的错误。"""
    name = ctypes.util.find_library('sonic')
    if not name:
        raise RuntimeError('未找到 Sonic 动态库')
    try:
        library = ctypes.CDLL(name)
        signatures = {
            'sonicCreateStream': ([ctypes.c_int, ctypes.c_int], ctypes.c_void_p),
            'sonicDestroyStream': ([ctypes.c_void_p], None),
            'sonicSetQuality': ([ctypes.c_void_p, ctypes.c_int], None),
            'sonicSetSpeed': ([ctypes.c_void_p, ctypes.c_float], None),
            'sonicWriteShortToStream': ([ctypes.c_void_p, ctypes.POINTER(ctypes.c_short), ctypes.c_int], ctypes.c_int),
            'sonicFlushStream': ([ctypes.c_void_p], ctypes.c_int),
            'sonicSamplesAvailable': ([ctypes.c_void_p], ctypes.c_int),
            'sonicReadShortFromStream': ([ctypes.c_void_p, ctypes.POINTER(ctypes.c_short), ctypes.c_int], ctypes.c_int),
        }
        for function, (args, result) in signatures.items():
            method = getattr(library, function)
            method.argtypes, method.restype = args, result
        return library
    except (AttributeError, OSError) as error:
        raise RuntimeError('Sonic 动态库不可用或缺少必要函数') from error


def initialize_native_rate():
    """在服务就绪之前核验系统语速依赖，不分配共享的音频流。"""
    _load_sonic()


def _read_pcm(audio, max_frames=_MAX_FRAMES):
    if not isinstance(audio, bytes):
        raise ValueError('WAV 输入无效')
    try:
        with wave.open(io.BytesIO(audio), 'rb') as reader:
            if (reader.getnchannels(), reader.getsampwidth(), reader.getframerate(), reader.getcomptype()) != (1, 2, 24000, 'NONE'):
                raise ValueError('仅支持 24 kHz 单声道 16 位 PCM WAV')
            frames = reader.getnframes()
            if frames > max_frames:
                raise ValueError('WAV 超出实验语速处理长度')
            pcm = reader.readframes(frames)
            if len(pcm) != frames * 2:
                raise ValueError('WAV 数据不完整')
    except (wave.Error, EOFError) as error:
        raise ValueError('WAV 格式无效') from error
    return pcm, frames


def _make_wav(data):
    # 原服务的 PCM fmt 块包含零长度扩展；不能省略该字段。
    header = struct.pack('<4sI4s4sIHHIIHHH4sI', b'RIFF', len(data) + 38, b'WAVE',
                         b'fmt ', 18, 1, 1, 24000, 48000, 2, 16, 0, b'data', len(data))
    return header + data


def change_native_rate(audio, speed):
    """处理有界单段 PCM WAV；调用方仍须验证文本、韵律及完整服务链。"""
    if type(speed) is not int or not -10 <= speed <= 10:
        raise ValueError('语速无效')
    return _change_rate_ratio(audio, _RATES[speed + 10])


def _change_rate_ratio(audio, ratio):
    pcm, frames = _read_pcm(audio)
    if ratio == 1.0 or frames == 0:
        return audio
    if sys.byteorder != 'little':
        raise RuntimeError('实验语速处理仅支持小端序 PCM')
    library = _load_sonic()
    stream = library.sonicCreateStream(24000, 1)
    if not stream:
        raise RuntimeError('无法创建 Sonic 音频流')
    try:
        library.sonicSetQuality(stream, 1)
        library.sonicSetSpeed(stream, ratio)
        samples = (ctypes.c_short * frames).from_buffer_copy(pcm)
        if not library.sonicWriteShortToStream(stream, samples, frames) or not library.sonicFlushStream(stream):
            raise RuntimeError('Sonic 处理失败')
        available = library.sonicSamplesAvailable(stream)
        if available < 0 or available > _MAX_FRAMES * 10:
            raise RuntimeError('Sonic 返回无效音频长度')
        output = (ctypes.c_short * available)()
        count = library.sonicReadShortFromStream(stream, output, available)
        if count != available:
            raise RuntimeError('Sonic 输出不完整')
        data = bytes(output)
    finally:
        library.sonicDestroyStream(stream)
    return _make_wav(data)


def segment_rate_values(speed, segment_ratios, count):
    """先验证全部倍率，再以 float32 乘积作为 Sonic 的权威速度。"""
    if type(speed) is not int or not -10 <= speed <= 10:
        raise ValueError('语速无效')
    ratios = [1.0] * count if segment_ratios is None else segment_ratios
    if not isinstance(ratios, (list, tuple)) or len(ratios) != count:
        raise ValueError('段级语速数量无效')
    values = []
    for ratio in ratios:
        if type(ratio) not in (int, float) or not math.isfinite(ratio) or not 0.1 <= ratio <= 10:
            raise ValueError('段级语速无效')
        value = ctypes.c_float(_RATES[speed + 10] * ratio).value
        if not 0.1 <= value <= 10:
            raise ValueError('有效语速超限')
        values.append(value)
    return values


def change_native_rate_segments(segments, speed, segment_ratios=None):
    """按调用方提供的独立声码器段分别变速；不从参考数据推断段界。"""
    if not isinstance(segments, (list, tuple)) or not 1 <= len(segments) <= 64:
        raise ValueError('音频段列表无效')
    if type(speed) is not int or not -10 <= speed <= 10:
        raise ValueError('语速无效')
    if sum(_read_pcm(segment)[1] for segment in segments) > _MAX_FRAMES:
        raise ValueError('音频段总长度超出实验限制')
    rates = segment_rate_values(speed, segment_ratios, len(segments))
    result = []
    for segment, ratio in zip(segments, rates):
        pcm, _ = _read_pcm(_change_rate_ratio(segment, ratio), _MAX_FRAMES * 10)
        result.append(pcm)
    return _make_wav(b''.join(result))
