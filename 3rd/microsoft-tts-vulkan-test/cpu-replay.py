#!/usr/bin/env python3
"""离线重放 Wine 版模型的 CPU 推理，并比较逐级张量与参考音频。"""

import argparse
import json
import pathlib
import sys
import time
import wave

import numpy as np
import onnx
import onnxruntime as ort
from onnx import helper

ROOT = pathlib.Path(__file__).resolve().parent
DTYPES = {1: np.dtype('<f4'), 6: np.dtype('<i4'), 7: np.dtype('<i8')}
OPERATORS = {'StreamingConv': 'Conv', 'StreamingConvTranspose': 'ConvTranspose',
             'StreamingPad': 'Pad', 'StreamingAdd': 'Add'}


def convert_model(source):
    """对整段输入尝试普通算子；转换只在内存中发生，原模型不被修改。"""
    model = onnx.load_model_from_string(source) if isinstance(source, bytes) else onnx.load(str(source))
    converted = 0
    for node in model.graph.node:
        if node.domain != 'test.customop':
            continue
        original = node.op_type
        if original not in OPERATORS:
            raise ValueError(f'未知的流式算子：{original}')
        if original != 'StreamingAdd':
            if len(node.input) < 2 or node.input[1] != 'streaming_control':
                raise ValueError(f'流式算子输入格式异常：{node.name}')
            del node.input[1]
        node.op_type = OPERATORS[original]
        node.domain = ''
        if node.op_type == 'ConvTranspose':
            for attribute in list(node.attribute):
                if attribute.name == 'output_padding' and attribute.type == onnx.AttributeProto.INT:
                    value = attribute.i
                    node.attribute.remove(attribute)
                    node.attribute.append(helper.make_attribute('output_padding', [value]))
        converted += 1
    return model.SerializeToString(), converted


def read_tensor(metadata_path):
    """元数据和原始张量必须完全匹配，避免截断数据进入模型。"""
    metadata_path = pathlib.Path(metadata_path)
    metadata = json.loads(metadata_path.read_text(encoding='utf-8'))
    dtype = DTYPES.get(metadata.get('type'))
    shape = metadata.get('shape')
    if dtype is None or not isinstance(shape, list) or len(shape) > 8:
        raise ValueError(f'张量类型或形状无效：{metadata_path.name}')
    if any(not isinstance(dim, int) or isinstance(dim, bool) or dim < 0 for dim in shape):
        raise ValueError(f'张量维度无效：{metadata_path.name}')
    count = 1
    for dim in shape:
        if dim > 8000000 or (dim and count > 8000000 // dim):
            raise ValueError(f'张量维度超过限制：{metadata_path.name}')
        count *= dim
    if metadata.get('bytes') != count * dtype.itemsize:
        raise ValueError(f'张量长度元数据无效：{metadata_path.name}')
    data = np.fromfile(metadata_path.with_suffix('.bin'), dtype=dtype)
    if data.size != count:
        raise ValueError(f'张量文件长度不匹配：{metadata_path.name}')
    if not np.isfinite(data).all():
        raise ValueError(f'张量包含非有限值：{metadata_path.name}')
    return metadata['name'], data.reshape(shape)


def read_run(directory, session, run, role):
    pattern = f's{session:03d}-r{run:03d}-{role}*.json'
    pairs = [read_tensor(file) for file in sorted(directory.glob(pattern))]
    result = dict(pairs)
    if not result:
        raise ValueError(f'缺少参考张量：{pattern}')
    if len(result) != len(pairs):
        raise ValueError(f'参考张量名称重复：{pattern}')
    return result


def reference_runs(directory, session, role):
    """检查分段连续性；达到采集上限时无法证明参考数据完整。"""
    paths = directory.glob(f's{session:03d}-r???-{role}*.json')
    runs = sorted({int(path.name[6:9]) for path in paths})
    if not runs or runs != list(range(1, len(runs) + 1)) or len(runs) >= 10:
        raise ValueError(f'模型 {session} 的参考分段缺失或达到采集上限')
    return runs


def compare(actual, expected, tolerance):
    if actual.shape != expected.shape:
        return {'match': False, 'shape': list(actual.shape), 'reference_shape': list(expected.shape)}
    if not np.isfinite(actual).all() or not np.isfinite(expected).all():
        raise ValueError('输出包含非有限值')
    diff = actual.astype(np.float64) - expected.astype(np.float64)
    max_error = float(np.max(np.abs(diff))) if diff.size else 0.0
    return {'match': max_error <= tolerance, 'shape': list(actual.shape),
            'max_abs_error': max_error, 'rmse': float(np.sqrt(np.mean(diff * diff))) if diff.size else 0.0}


def prepare_vocoder_input(mels):
    """Wine 实测解码器输出为 [batch, time, channel]，声码器输入需转置并乘 0.25。"""
    mels = np.asarray(mels, dtype=np.float32)
    if mels.ndim != 3 or not np.isfinite(mels).all():
        raise ValueError('解码器输出必须是三维有限值张量')
    return np.ascontiguousarray(mels.transpose(0, 2, 1) * np.float32(0.25))


def read_reference_wav(path):
    with wave.open(str(path), 'rb') as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, 24000):
            raise ValueError('参考 WAV 必须是 24kHz、16 位、单声道')
        return np.frombuffer(audio.readframes(audio.getnframes()), dtype='<i2').astype(np.float32) / 32768


def write_wav(path, samples):
    """对超出 PCM 范围的实验波形截幅，并报告截幅比例。"""
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(samples, -1, 1)
    pcm = np.rint(clipped * 32767).astype('<i2')
    with wave.open(str(path), 'wb') as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(24000)
        audio.writeframes(pcm.tobytes())
    return float(np.mean(np.abs(samples) > 1)) if samples.size else 0.0


def replay(directory, wav_path, tolerance):
    directory = pathlib.Path(directory).resolve()
    started = time.perf_counter()
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.log_severity_level = 3
    sessions, conversions = [], []
    for index in (1, 2, 3):
        data, count = convert_model(directory / f'model-{index:03d}.bin')
        sessions.append(ort.InferenceSession(data, sess_options=options, providers=['CPUExecutionProvider']))
        conversions.append(count)
    init_ms = (time.perf_counter() - started) * 1000
    encoder_input = read_run(directory, 1, 1, 'i')
    reference_encoder = read_run(directory, 1, 1, 'o')['decoder_inputs']
    decoder_runs = reference_runs(directory, 2, 'o')
    vocoder_runs = reference_runs(directory, 3, 'o')
    if vocoder_runs != reference_runs(directory, 3, 'i'):
        raise ValueError('声码器参考输入和输出分段不匹配')
    reference_decoder = np.concatenate([read_run(directory, 2, index, 'o')['output_mels']
                                        for index in decoder_runs], axis=1)
    reference_mel = np.concatenate([read_run(directory, 3, index, 'i')['mel']
                                   for index in vocoder_runs], axis=2)
    reference_vocoder = np.concatenate([read_run(directory, 3, index, 'o')['wave']
                                       for index in vocoder_runs], axis=2)
    decoder_inputs = read_run(directory, 2, 1, 'i')
    vocoder_inputs = read_run(directory, 3, 1, 'i')
    started = time.perf_counter()
    encoded = sessions[0].run(None, encoder_input)[0]
    encoder_ms = (time.perf_counter() - started) * 1000
    diagnostic_start = time.perf_counter()
    decoder_inputs['decoder_inputs'] = reference_encoder
    isolated_decoder = sessions[1].run(None, decoder_inputs)[0]
    vocoder_inputs['mel'] = reference_mel
    isolated_vocoder = sessions[2].run(None, vocoder_inputs)[0]
    diagnostic_ms = (time.perf_counter() - diagnostic_start) * 1000
    started = time.perf_counter()
    decoder_inputs['decoder_inputs'] = encoded
    decoded = sessions[1].run(None, decoder_inputs)[0]
    vocoder_inputs['mel'] = prepare_vocoder_input(decoded)
    samples = sessions[2].run(None, vocoder_inputs)[0].reshape(-1)
    pipeline_ms = encoder_ms + (time.perf_counter() - started) * 1000
    reference_wave = read_reference_wav(directory / 'reference.wav')
    clip_ratio = write_wav(wav_path, samples)
    checks = {
        'encoder': compare(encoded, reference_encoder, tolerance),
        'decoder_reference_input': compare(isolated_decoder, reference_decoder, tolerance),
        'vocoder_reference_input': compare(isolated_vocoder, reference_vocoder, tolerance),
        'end_to_end_waveform': compare(samples, reference_wave, tolerance),
    }
    correlation = None
    if samples.shape == reference_wave.shape and samples.size and np.std(samples) and np.std(reference_wave):
        correlation = float(np.corrcoef(samples, reference_wave)[0, 1])
    return {
        'model_operator_replacements': conversions,
        'initialization_ms': round(init_ms, 3),
        'cpu_pipeline_ms': round(pipeline_ms, 3),
        'isolated_diagnostics_ms': round(diagnostic_ms, 3),
        'audio_samples': int(samples.size),
        'reference_chunks': {'decoder': len(decoder_runs), 'vocoder': len(vocoder_runs)},
        'experimental_wav': str(pathlib.Path(wav_path).resolve()),
        'clip_ratio': clip_ratio,
        'waveform_correlation': correlation,
        'tolerance': tolerance,
        'checks': checks,
        'equivalent': all(item['match'] for item in checks.values()),
        'scope': '基于 Wine 捕获的模型输入；不包含任意文本前处理，流式算子为实验性替换',
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference-dir', required=True, help='capture:reference 输出目录')
    parser.add_argument('--wav', default=str(ROOT / '.cache/cpu-experimental.wav'))
    parser.add_argument('--tolerance', type=float, default=0.0001)
    args = parser.parse_args()
    if not np.isfinite(args.tolerance) or args.tolerance < 0:
        parser.error('--tolerance 必须是非负有限数')
    try:
        result = replay(args.reference_dir, args.wav, args.tolerance)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result['equivalent'] else 2
    except Exception as error:
        print(f'CPU 复现失败：{error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
