"""独立 CPU 声学实验：从音素编号推理，不承担文本前处理。"""

import importlib.util
import os
from pathlib import Path

import numpy as np
import onnxruntime as ort

from model_loader import load_model
from streaming_decoder import StreamingDecoder
from win_sat_encoder import WinSatEncoder


ROOT = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('cpu_replay', ROOT / 'cpu-replay.py')
cpu = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cpu)


def frame_chunks(length):
    """根据已观察到的边界，保留一个非空末段以便释放流式右侧上下文。"""
    if not isinstance(length, int) or isinstance(length, bool) or length <= 0:
        raise ValueError('编码器输出帧数必须为正整数')
    chunks = []
    while length > 32:
        width = min(64, ((length - 1) // 32) * 32)
        chunks.append(width)
        length -= width
    chunks.append(length)
    return chunks


def prepare_inputs(phonemes, speed_ratios=None):
    """当前模型词表有 192 项；拒绝不合法索引或非正语速。"""
    ids = np.asarray(phonemes)
    if ids.ndim != 1 or not 1 <= ids.size <= 4096 or ids.dtype.kind not in 'iu':
        raise ValueError('音素编号必须是非空的一维整数数组，长度最多 4096')
    if np.any(ids < 0) or np.any(ids >= 192):
        raise ValueError('音素编号超出当前模型词表')
    speeds = np.ones(ids.shape, dtype=np.float32) if speed_ratios is None else np.asarray(speed_ratios, dtype=np.float32)
    if speeds.shape != ids.shape or not np.isfinite(speeds).all() or np.any(speeds <= 0):
        raise ValueError('每个音素必须有一个有限、正数的语速比例')
    return {'inputs': np.asarray(ids, dtype=np.int32).reshape(1, -1),
            'speed_ratios': np.ascontiguousarray(speeds.reshape(1, -1))}


def validate_silences(silences, phone_count):
    """限制显式静音的索引、时长和总量，返回按音素排序的独立副本。"""
    if silences is None:
        return []
    if not isinstance(silences, list) or len(silences) > 4096:
        raise ValueError('静音列表无效')
    result = []
    for item in silences:
        if not isinstance(item, dict):
            raise ValueError('静音事件无效')
        index, duration = item.get('phoneIndex'), item.get('durationMs')
        if type(index) is not int or not 0 <= index < phone_count:
            raise ValueError('静音音素索引无效')
        if type(duration) not in (int, float) or not np.isfinite(duration) or not 0 <= duration <= 120000:
            raise ValueError('静音时长无效')
        result.append({'phoneIndex': index, 'durationMs': duration})
    if sum(item['durationMs'] for item in result) > 120000:
        raise ValueError('静音总时长超限')
    return sorted(result, key=lambda item: item['phoneIndex'])


def insert_silences(samples, durations, silences, phone_count):
    """以原声学帧累计位置插入零样本；累计偏移由切片拼接自然保留。"""
    events = validate_silences(silences, phone_count)
    if not events:
        return samples
    counts = np.asarray(durations)
    if counts.shape not in ((phone_count,), (1, phone_count)) or counts.dtype.kind not in 'iuf' or not np.isfinite(counts).all() or np.any(counts < 0) or np.any(counts != np.floor(counts)):
        raise ValueError('编码器音素时长无效')
    positions = np.cumsum(counts.reshape(-1), dtype=np.int64) * 300
    if positions[-1] != samples.size:
        raise ValueError('编码器时长与音频长度不一致')
    output, previous = [], 0
    for event in events:
        position = int(positions[event['phoneIndex']])
        output.extend((samples[previous:position], np.zeros(int(np.floor(event['durationMs'] * 24 + 0.5)), dtype=np.float32)))
        previous = position
    output.append(samples[previous:])
    return np.concatenate(output).astype(np.float32, copy=False)


class CpuEngine:
    """会话可在单线程串行复用；每个请求均显式清空流状态。"""

    def __init__(self, model_dir, license_key, *, win_saturate=None):
        # 显式参数优先；默认兼容原 Windows DLL 的成对 int16 饱和。
        if win_saturate is None:
            win_saturate = os.environ.get('TTS_CPU_WIN_SATURATE', '1').strip().lower() not in ('0', 'false', 'off')
        if not isinstance(win_saturate, bool):
            raise ValueError('win_saturate 必须为布尔值或 None')
        self.win_saturate = win_saturate
        directory = Path(model_dir)
        encoded = [load_model(directory / name, license_key) for name in
                   ('am_v5_encoder.bin', 'am_v5_decoder.bin', 'device_vocoder_v6_streaming.bin')]
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.log_severity_level = 3
        self.encoder = (WinSatEncoder(encoded[0], sess_options=options) if win_saturate else
                        ort.InferenceSession(encoded[0], sess_options=options, providers=['CPUExecutionProvider']))
        self.decoder = StreamingDecoder(encoded[1])
        self.vocoder = ort.InferenceSession(cpu.convert_model(encoded[2])[0], sess_options=options,
                                            providers=['CPUExecutionProvider'])

    def synthesize(self, phonemes, speed_ratios=None, silences=None):
        inputs = prepare_inputs(phonemes, speed_ratios)
        events = validate_silences(silences, inputs['inputs'].size)
        encoded = self.encoder.run(None, inputs)
        features = encoded[0]
        if events and len(encoded) < 2:
            raise ValueError('显式静音需要编码器音素时长输出')
        if features.ndim != 3 or features.shape[0] != 1 or features.shape[2] != 256 or not np.isfinite(features).all():
            raise ValueError('编码器输出形状或数值无效')
        self.decoder.reset()
        widths = frame_chunks(int(features.shape[1]))
        states = {name: np.zeros((1, 1, 128), dtype=np.float32) for name in ('h1', 'c1', 'h2', 'c2')}
        output, offset = [], 0
        for index, width in enumerate(widths):
            # 单段和最后一段必须显式结束；首次非末段启动新的流。
            control = 2 if index == len(widths) - 1 else (0 if index == 0 else 1)
            decoder_inputs = {'decoder_inputs': features[:, offset:offset + width, :],
                              'streaming_control': np.array([control], dtype=np.int64), **states}
            decoded = self.decoder.run(decoder_inputs)
            output.append(decoded['output_mels'])
            states = {name: decoded[name + '_new'] for name in states}
            offset += width
        mels = np.concatenate(output, axis=1)
        if mels.shape != (1, features.shape[1], 80) or not np.isfinite(mels).all():
            raise ValueError('解码器帧数或数值无效')
        samples = self.vocoder.run(None, {'mel': cpu.prepare_vocoder_input(mels),
                                          'state1_in': np.zeros((1, 128), dtype=np.float32),
                                          'state2_in': np.zeros((1, 64), dtype=np.float32),
                                          'streaming_control': np.array([2], dtype=np.int64)})[0].reshape(-1)
        if not samples.size or not np.isfinite(samples).all():
            raise ValueError('声码器输出为空或包含非有限值')
        return insert_silences(samples, encoded[1] if events else None, events, inputs['inputs'].size)
