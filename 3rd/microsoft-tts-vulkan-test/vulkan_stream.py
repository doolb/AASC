#!/usr/bin/env python3
"""使用捕获输入，比较独立 CPU 与 Vulkan/CPU 混合 TTS 推理。"""

import argparse
import importlib.util
import json
import pathlib
import statistics
import sys
import time

import numpy as np

from streaming_decoder import StreamingDecoder
from vulkan_backend import SessionBackend

ROOT = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('cpu_replay', ROOT / 'cpu-replay.py')
cpu = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cpu)


class Pipeline:
    """在模型初始化之后复用会话，且每次合成都从干净的流状态开始。"""

    def __init__(self, directory, mode):
        self.directory = pathlib.Path(directory).resolve()
        started = time.perf_counter()
        self.backend = SessionBackend(mode, ROOT / '.cache')
        self.encoder = self.backend.create((self.directory / 'model-001.bin').read_bytes(), 'encoder')
        self.decoder = StreamingDecoder(self.directory / 'model-002.bin', session_factory=self.backend.create)
        self.vocoder = self.backend.create(cpu.convert_model(self.directory / 'model-003.bin')[0], 'vocoder')
        self.initialization_ms = (time.perf_counter() - started) * 1000
        self.encoder_inputs = cpu.read_run(self.directory, 1, 1, 'i')
        runs = cpu.reference_runs(self.directory, 2, 'i')
        if runs != cpu.reference_runs(self.directory, 2, 'o'):
            raise ValueError('解码器参考输入输出分段不匹配')
        self.chunks = [cpu.read_run(self.directory, 2, index, 'i') for index in runs]
        self.vocoder_inputs = cpu.read_run(self.directory, 3, 1, 'i')

    def run(self):
        # 每次重复先清理两个残差流的缓冲，卷积流由第一段的控制值重置。
        for group in self.decoder.add:
            for op in group:
                op.left = op.right = None
        self.decoder.bias.left = self.decoder.bias.right = None
        durations = {}
        started = time.perf_counter()
        features = self.encoder.run(None, self.encoder_inputs)[0]
        durations['encoder_ms'] = (time.perf_counter() - started) * 1000
        started = time.perf_counter()
        mels, states, offset = [], None, 0
        for captured in self.chunks:
            inputs = dict(captured)
            width = inputs['decoder_inputs'].shape[1]
            if offset + width > features.shape[1]:
                raise ValueError('编码器帧数不足，不能复用参考分段')
            inputs['decoder_inputs'] = features[:, offset:offset + width, :]
            offset += width
            if states is not None:
                inputs.update(states)
            result = self.decoder.run(inputs)
            mels.append(result['output_mels'])
            states = {name: result[f'{name}_new'] for name in ('h1', 'c1', 'h2', 'c2')}
        if offset != features.shape[1]:
            raise ValueError('编码器帧数与参考分段不一致')
        mels = np.concatenate(mels, axis=1)
        durations['decoder_ms'] = (time.perf_counter() - started) * 1000
        started = time.perf_counter()
        inputs = dict(self.vocoder_inputs)
        inputs['mel'] = cpu.prepare_vocoder_input(mels)
        samples = self.vocoder.run(None, inputs)[0].reshape(-1)
        durations['vocoder_ms'] = (time.perf_counter() - started) * 1000
        durations['pipeline_ms'] = sum(durations.values())
        if not np.isfinite(samples).all():
            raise ValueError('声码器输出包含非有限值')
        return features, mels, samples, durations


def compare(actual, expected):
    """分别报告最大误差和波形相关性，不把数值误差隐藏成成功。"""
    result = cpu.compare(actual, expected, 1e-4)
    if actual.shape == expected.shape and actual.size and np.std(actual) and np.std(expected):
        result['correlation'] = float(np.corrcoef(actual.reshape(-1), expected.reshape(-1))[0, 1])
    return result


def run(directory, repeats, wav):
    pipelines = {}
    for mode in ('cpu', 'vulkan'):
        pipeline = Pipeline(directory, mode)
        pipeline.run()  # 每个模型先预热一次，避免把编译成本误当作稳态。
        measurements, output = [], None
        for _ in range(repeats):
            *output, times = pipeline.run()
            measurements.append(times)
        pipelines[mode] = (pipeline, output, measurements)
    cpu_pipe, cpu_output, cpu_times = pipelines['cpu']
    gpu_pipe, gpu_output, gpu_times = pipelines['vulkan']
    cpu_profile, gpu_profile = cpu_pipe.backend.finish(), gpu_pipe.backend.finish()
    gpu_events = sum(stage['providers'].get('WebGpuExecutionProvider', 0) for stage in gpu_profile.values())
    if not gpu_events:
        raise RuntimeError('profiling 未发现 GPU 执行节点，不能将其作为 Vulkan 成功')
    gpu_clip = cpu.write_wav(wav, gpu_output[2])
    cpu_wav = pathlib.Path(wav).with_name(pathlib.Path(wav).stem + '-cpu.wav')
    cpu.write_wav(cpu_wav, cpu_output[2])
    timings = lambda values: {key: round(statistics.median(row[key] for row in values), 3) for key in values[0]}
    checks = {name: compare(gpu, reference) for name, gpu, reference in
              zip(('encoder', 'decoder', 'wave'), gpu_output, cpu_output)}
    return {
        'device': gpu_pipe.backend.device_info(), 'repeats': repeats, 'warmups': 1,
        'initialization_ms': {'cpu': round(cpu_pipe.initialization_ms, 3), 'vulkan': round(gpu_pipe.initialization_ms, 3)},
        'median_ms': {'cpu': timings(cpu_times), 'vulkan': timings(gpu_times)},
        'checks_vs_cpu': checks, 'equivalent_to_cpu': all(item['match'] for item in checks.values()),
        'samples': int(gpu_output[2].size), 'sample_rate': 24000, 'clip_ratio': gpu_clip,
        'vulkan_wav': str(pathlib.Path(wav).resolve()), 'cpu_wav': str(cpu_wav.resolve()),
        'profile_events_including_warmup': {'cpu': cpu_profile, 'vulkan': gpu_profile},
        'profile_directory': str(gpu_pipe.backend.profile_dir),
        'scope': 'GPU/CPU 混合推理；时间包含 profiling；Python 流状态和预后处理在 CPU，使用捕获输入和分段，不包含文本前处理',
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference-dir', required=True)
    parser.add_argument('--repeats', type=int, default=2)
    parser.add_argument('--wav', default=str(ROOT / '.cache/vulkan-stream.wav'))
    args = parser.parse_args()
    if not 1 <= args.repeats <= 20:
        parser.error('--repeats 必须在 1 到 20 之间')
    try:
        result = run(args.reference_dir, args.repeats, args.wav)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result['equivalent_to_cpu'] else 2
    except Exception as error:
        print(f'Vulkan 推理失败：{error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
