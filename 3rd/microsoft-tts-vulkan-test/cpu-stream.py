#!/usr/bin/env python3
"""按参考分段运行 Wine 版模型的独立 CPU 流式解码实验。"""

import argparse
import importlib.util
import json
import os
import pathlib
import sys
import time

import numpy as np
import onnxruntime as ort

from streaming_decoder import StreamingDecoder
from model_loader import load_model

ROOT = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('cpu_replay', ROOT / 'cpu-replay.py')
cpu = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cpu)


def run(directory, encoder_mode, wav_path, tolerance, model_dir=None, license_key=None):
    directory = pathlib.Path(directory).resolve()
    initial = time.perf_counter()
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.log_severity_level = 3
    if model_dir is None:
        model_data = [(directory / f'model-{index:03d}.bin').read_bytes() for index in (1, 2, 3)]
    else:
        model_dir = pathlib.Path(model_dir).resolve()
        model_data = [load_model(model_dir / name, license_key) for name in
                      ('am_v5_encoder.bin', 'am_v5_decoder.bin', 'device_vocoder_v6_streaming.bin')]
    encoder = ort.InferenceSession(model_data[0], sess_options=options,
                                   providers=['CPUExecutionProvider'])
    decoder = StreamingDecoder(model_data[1])
    vocoder = ort.InferenceSession(cpu.convert_model(model_data[2])[0], sess_options=options,
                                   providers=['CPUExecutionProvider'])
    initialization_ms = (time.perf_counter() - initial) * 1000
    encoder_inputs = cpu.read_run(directory, 1, 1, 'i')
    reference_encoder = cpu.read_run(directory, 1, 1, 'o')['decoder_inputs']
    decoder_runs = cpu.reference_runs(directory, 2, 'i')
    vocoder_runs = cpu.reference_runs(directory, 3, 'i')
    if decoder_runs != cpu.reference_runs(directory, 2, 'o') or vocoder_runs != cpu.reference_runs(directory, 3, 'o'):
        raise ValueError('参考输入与输出的分段不匹配')
    decoder_chunks = [cpu.read_run(directory, 2, index, 'i') for index in decoder_runs]
    reference_mels = np.concatenate([cpu.read_run(directory, 2, index, 'o')['output_mels']
                                     for index in decoder_runs], axis=1)
    reference_vocoder_inputs = np.concatenate([cpu.read_run(directory, 3, index, 'i')['mel']
                                               for index in vocoder_runs], axis=2)
    reference_raw = np.concatenate([cpu.read_run(directory, 3, index, 'o')['wave']
                                    for index in vocoder_runs], axis=2).reshape(-1)
    reference_wav = cpu.read_reference_wav(directory / 'reference.wav')
    vocoder_input = cpu.read_run(directory, 3, 1, 'i')

    started = time.perf_counter()
    features = encoder.run(None, encoder_inputs)[0] if encoder_mode == 'cpu' else reference_encoder.copy()
    mels, states, offset = [], None, 0
    for captured in decoder_chunks:
        inputs = dict(captured)
        width = inputs['decoder_inputs'].shape[1]
        if offset + width > features.shape[1]:
            raise ValueError('编码器帧数少于参考分段，不能安全复用分段')
        inputs['decoder_inputs'] = features[:, offset:offset + width, :]
        offset += width
        if states is not None:
            inputs.update(states)
        output = decoder.run(inputs)
        mels.append(output['output_mels'])
        states = {name: output[f'{name}_new'] for name in ('h1', 'c1', 'h2', 'c2')}
    if offset != features.shape[1]:
        raise ValueError('编码器帧数超过参考分段，不能安全复用分段')
    mels = np.concatenate(mels, axis=1)
    # 从 Wine 逐段捕获数据验证：声码器输入是解码器输出的四分之一。
    vocoder_input['mel'] = cpu.prepare_vocoder_input(mels)
    samples = vocoder.run(None, vocoder_input)[0].reshape(-1)
    elapsed_ms = (time.perf_counter() - started) * 1000
    clip_ratio = cpu.write_wav(wav_path, samples)
    checks = {
        'encoder': cpu.compare(features, reference_encoder, tolerance),
        'decoder': cpu.compare(mels, reference_mels, tolerance),
        'vocoder_input': cpu.compare(vocoder_input['mel'], reference_vocoder_inputs, tolerance),
        'vocoder_raw_wave': cpu.compare(samples, reference_raw, tolerance),
    }
    correlation = None
    if samples.shape == reference_wav.shape and samples.size and np.std(samples) and np.std(reference_wav):
        correlation = float(np.corrcoef(samples, reference_wav)[0, 1])
    return {
        'encoder_mode': encoder_mode,
        'model_source': 'packaged' if model_dir is not None else 'captured',
        'initialization_ms': round(initialization_ms, 3),
        'cpu_pipeline_ms': round(elapsed_ms, 3),
        'decoder_chunks': len(decoder_chunks),
        'audio_samples': int(samples.size),
        'wav': str(pathlib.Path(wav_path).resolve()),
        'clip_ratio': clip_ratio,
        'waveform_correlation_with_wine_pcm': correlation,
        'tolerance': tolerance,
        'checks': checks,
        'equivalent': all(item['match'] for item in checks.values()),
        'scope': '基于已捕获的文本输入与分段；声码器按整段运行，未实现任意文本前处理',
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference-dir', required=True)
    parser.add_argument('--encoder-mode', choices=('cpu', 'reference'), default='cpu')
    parser.add_argument('--wav', help='输出 WAV 文件路径；默认写入项目 .cache')
    parser.add_argument('--tolerance', type=float, default=0.0001)
    parser.add_argument('--model-dir', help='可选：正式封装模型所在目录')
    parser.add_argument('--license-env', default='AASC_TTS_MODEL_LICENSE', help='保存模型授权的环境变量名称')
    args = parser.parse_args()
    if not np.isfinite(args.tolerance) or args.tolerance < 0:
        parser.error('--tolerance 必须是非负有限数')
    output = args.wav or ROOT / '.cache' / f'cpu-stream-{args.encoder_mode}.wav'
    try:
        license_key = os.environ.get(args.license_env) if args.model_dir else None
        result = run(args.reference_dir, args.encoder_mode, output, args.tolerance,
                     model_dir=args.model_dir, license_key=license_key)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result['equivalent'] else 2
    except Exception as error:
        print(f'CPU 流式实验失败：{error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
