#!/usr/bin/env python3
"""按 Wine 参考分段对照独立 CPU 流式解码器及其 LSTM 状态。"""

import argparse
import importlib.util
import json
import pathlib
import sys
import time

import numpy as np

from streaming_decoder import StreamingDecoder

ROOT = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('cpu_replay', ROOT / 'cpu-replay.py')
cpu_replay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cpu_replay)


def compare_stream(directory, tolerance, propagate_states):
    """分别测试每段采用参考状态，以及完全使用上一段计算状态的情况。"""
    decoder = StreamingDecoder(directory / 'model-002.bin')
    runs = cpu_replay.reference_runs(directory, 2, 'o')
    if runs != cpu_replay.reference_runs(directory, 2, 'i'):
        raise ValueError('解码器参考输入和输出分段不匹配')
    states = None
    chunks = []
    started = time.perf_counter()
    for number in runs:
        inputs = cpu_replay.read_run(directory, 2, number, 'i')
        if propagate_states and states is not None:
            inputs.update(states)
        actual = decoder.run(inputs)
        expected = cpu_replay.read_run(directory, 2, number, 'o')
        checks = {name: cpu_replay.compare(value, expected[name], tolerance) for name, value in actual.items()}
        states = {key: actual[f'{key}_new'] for key in ('h1', 'c1', 'h2', 'c2')}
        chunks.append({'chunk': number, 'control': int(inputs['streaming_control'].reshape(-1)[0]),
                       'checks': checks, 'match': all(item['match'] for item in checks.values())})
    return {'state_source': 'previous_cpu_chunk' if propagate_states else 'wine_reference',
            'elapsed_ms': round((time.perf_counter() - started) * 1000, 3),
            'chunks': chunks, 'match': all(item['match'] for item in chunks)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference-dir', required=True)
    parser.add_argument('--tolerance', type=float, default=0.0001)
    args = parser.parse_args()
    if not np.isfinite(args.tolerance) or args.tolerance < 0:
        parser.error('--tolerance 必须是非负有限数')
    try:
        directory = pathlib.Path(args.reference_dir).resolve()
        results = [compare_stream(directory, args.tolerance, False), compare_stream(directory, args.tolerance, True)]
        match = all(result['match'] for result in results)
        print(json.dumps({'tolerance': args.tolerance, 'results': results, 'match': match,
                          'scope': '当前 Wine 版双层解码器；尚未覆盖完整模型或所有算子参数'},
                         ensure_ascii=False, indent=2))
        return 0 if match else 2
    except Exception as error:
        print(f'解码器对照失败：{error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
