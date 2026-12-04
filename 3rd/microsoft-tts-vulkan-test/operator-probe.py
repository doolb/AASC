#!/usr/bin/env python3
"""用 Wine 微软 DLL 的单算子执行结果核验独立流式算子研究代码。"""

import argparse
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

from streaming_ops import StreamingAdd, StreamingConv, StreamingConvTranspose, StreamingPad

ROOT = pathlib.Path(__file__).resolve().parent
SERVER = ROOT.parent / 'tts-server'
CASES = [
    ('StreamingConv', 'normal'), ('StreamingConv', 'single'), ('StreamingConv', 'reset'),
    ('StreamingPad', 'normal'), ('StreamingPad', 'single'),
    ('StreamingPad_reflect', 'normal'), ('StreamingPad_constant', 'normal'),
    ('StreamingConvTranspose', 'normal'), ('StreamingConvTranspose', 'single'),
    ('StreamingAdd', 'add'), ('StreamingAdd', 'add-unequal'), ('StreamingAdd', 'add-broadcast'),
    ('StreamingAddAxis1', 'add-axis1'), ('StreamingAddBias', 'add-bias'),
]


def make_models(directory):
    """构造包含一个微软自定义算子的最小 ONNX 图，控制每次输入。"""
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 1, 'L'])
    control = helper.make_tensor_value_info('control', TensorProto.INT64, [1])
    out = helper.make_tensor_value_info('out', TensorProto.FLOAT, [1, 1, 'M'])
    weights = numpy_helper.from_array(np.array([[[1, 2, 3]]], dtype=np.float32), 'w')
    bias = numpy_helper.from_array(np.array([0], dtype=np.float32), 'bias')
    pads = numpy_helper.from_array(np.array([0, 0, 1, 0, 0, 1], dtype=np.int64), 'pads')
    for op in ('StreamingConv', 'StreamingConvTranspose', 'StreamingPad', 'StreamingAdd'):
        inputs, initializers = [x, control], []
        if op == 'StreamingAdd':
            inputs = [x, helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 1, 'L'])]
            node = helper.make_node(op, ['x', 'y'], ['out'], domain='test.customop')
        elif op == 'StreamingPad':
            initializers = [pads]
            node = helper.make_node(op, ['x', 'control', 'pads'], ['out'], domain='test.customop', mode='edge')
        else:
            initializers = [weights, bias]
            attributes = {'dilations': [1], 'group': 1, 'kernel_shape': [3], 'pads': [1, 1],
                          'strides': [2] if op == 'StreamingConvTranspose' else [1]}
            if op == 'StreamingConvTranspose':
                attributes['output_padding'] = [1]
            node = helper.make_node(op, ['x', 'control', 'w', 'bias'], ['out'],
                                    domain='test.customop', **attributes)
        graph = helper.make_graph([node], 'operator_probe', inputs, [out], initializer=initializers)
        model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 12),
                                                        helper.make_opsetid('test.customop', 1)], ir_version=8)
        onnx.save(model, directory / f'{op}.onnx')
    for mode in ('reflect', 'constant'):
        extra_pads = numpy_helper.from_array(np.array([0, 0, 2, 0, 0, 2], dtype=np.int64), 'pads')
        node = helper.make_node('StreamingPad', ['x', 'control', 'pads'], ['out'],
                                domain='test.customop', mode=mode)
        graph = helper.make_graph([node], f'pad_{mode}', [x, control], [out], initializer=[extra_pads])
        model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 12),
                                                        helper.make_opsetid('test.customop', 1)], ir_version=8)
        onnx.save(model, directory / f'StreamingPad_{mode}.onnx')
    # 模拟真实解码器的 [batch, time, channels] 布局及一维偏置输入。
    for name, x_shape, y_shape, out_shape in (
        ('StreamingAddAxis1', [1, 'L', 1], [1, 'K', 1], [1, 'M', 1]),
        ('StreamingAddBias', [1, 'L', 3], [3], [1, 'M', 3]),
    ):
        inputs = [helper.make_tensor_value_info('x', TensorProto.FLOAT, x_shape),
                  helper.make_tensor_value_info('y', TensorProto.FLOAT, y_shape)]
        output = helper.make_tensor_value_info('out', TensorProto.FLOAT, out_shape)
        node = helper.make_node('StreamingAdd', ['x', 'y'], ['out'], domain='test.customop')
        graph = helper.make_graph([node], name, inputs, [output])
        model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 12),
                                                        helper.make_opsetid('test.customop', 1)], ir_version=8)
        onnx.save(model, directory / f'{name}.onnx')


def expected_outputs(op, mode):
    weights = np.array([[[1, 2, 3]]], dtype=np.float32)
    factory = {
        'StreamingConv': lambda: StreamingConv(weights, pads=(1, 1)),
        'StreamingPad': lambda: StreamingPad(1, 1, mode='edge'),
        'StreamingPad_reflect': lambda: StreamingPad(2, 2, mode='reflect'),
        'StreamingPad_constant': lambda: StreamingPad(2, 2, mode='constant'),
        'StreamingConvTranspose': lambda: StreamingConvTranspose(weights, pads=(1, 1), stride=2, output_padding=1),
        'StreamingAdd': StreamingAdd,
        'StreamingAddAxis1': lambda: StreamingAdd(axis=1),
        'StreamingAddBias': lambda: StreamingAdd(axis=1),
    }
    operator = factory[op]()
    number = 1 if mode == 'single' else 4 if mode == 'reset' else 3
    other_start, result = 101, []
    for step in range(number):
        ninput = 12 if mode == 'add-bias' else 4
        x = np.arange(1 + ninput * step, 1 + ninput * (step + 1), dtype=np.float32)
        x = x.reshape(1, 4, 3) if mode == 'add-bias' else x.reshape(1, 4, 1) if mode == 'add-axis1' else x.reshape(1, 1, 4)
        if op.startswith('StreamingAdd'):
            width = 1 if mode == 'add-broadcast' else 3 if mode == 'add-bias' else (3, 5, 4)[step] if mode in ('add-unequal', 'add-axis1') else 4
            other = np.arange(other_start, other_start + width, dtype=np.float32).reshape(1, 1, width)
            if mode == 'add-bias':
                other = np.array([101, 102, 103], dtype=np.float32)
            elif mode == 'add-axis1':
                other = np.moveaxis(other, -1, 1)
            other_start += width
            result.append(operator.run(x, other))
        else:
            control = 2 if mode == 'single' else step % 3
            result.append(operator.run(x, control))
    return result


def parse_output(output):
    results = []
    for line in output.splitlines():
        match = re.fullmatch(r'step=(\d+) shape=([\d,]+) values=([\d.,-]*)', line.strip())
        if not match:
            continue
        if int(match.group(1)) != len(results):
            raise ValueError('微软算子输出的步骤不连续')
        shape = tuple(int(value) for value in match.group(2).split(','))
        values = np.array([float(value) for value in match.group(3).split(',') if value], dtype=np.float32)
        results.append(values.reshape(shape))
    return results


def run(include_dir):
    include = pathlib.Path(include_dir)
    if not (include / 'onnxruntime_c_api.h').is_file():
        raise ValueError(f'找不到 ONNX Runtime C 头文件：{include}')
    sdk_lib = SERVER / 'wine/runtime/sdk-win41/onnx/build/native/x64/Release/Microsoft.CognitiveServices.Speech.extension.onnxruntime.lib'
    bin_dir = SERVER / 'wine/bin'
    prefix = SERVER / 'wine/runtime/prefix'
    if not sdk_lib.is_file() or not bin_dir.is_dir() or not prefix.is_dir():
        raise ValueError('缺少已准备的 Wine SDK、运行库或 Wine prefix')
    cache = ROOT / '.cache'
    cache.mkdir(exist_ok=True)
    directory = pathlib.Path(tempfile.mkdtemp(prefix='operator-probe-', dir=cache))
    for file in bin_dir.iterdir():
        if file.is_file():
            (directory / file.name).symlink_to(file.resolve())
    env = dict(os.environ, TMPDIR=str(directory), WINEPREFIX=str(prefix), WINEARCH='win64', WINEDEBUG='-all')
    compile_args = ['x86_64-w64-mingw32-gcc', '-O2', '-Wall', '-Wextra', '-Werror',
                    f'-I{include}', '-o', str(directory / 'probe.exe'), str(ROOT / 'operator-probe.c'), str(sdk_lib)]
    built = subprocess.run(compile_args, env=env, capture_output=True, text=True, timeout=60)
    if built.returncode:
        raise RuntimeError(f'单算子测试编译失败：{built.stderr.strip()}')
    make_models(directory)
    checked = []
    for op, mode in CASES:
        windows_model = 'Z:' + str(directory / f'{op}.onnx').replace('/', '\\')
        process = subprocess.run(['wine', str(directory / 'probe.exe'), windows_model, mode],
                                 cwd=directory, env=env, capture_output=True, text=True, timeout=45)
        if process.returncode:
            raise RuntimeError(f'{op}/{mode} 微软 DLL 执行失败：{process.stderr.strip()}')
        actual, expected = parse_output(process.stdout), expected_outputs(op, mode)
        if len(actual) != len(expected):
            raise RuntimeError(f'{op}/{mode} 的分段数量不一致')
        for index, (observed, predicted) in enumerate(zip(actual, expected)):
            if observed.shape != predicted.shape or not np.allclose(observed, predicted, rtol=1e-6, atol=1e-6):
                raise RuntimeError(f'{op}/{mode} 第 {index + 1} 段与微软 DLL 不一致')
        checked.append({'operator': op, 'case': mode, 'segments': len(actual), 'match': True})
    return {'cases': checked, 'workdir': str(directory),
            'scope': '仅验证这些一维样例；真实模型的全部算子参数和完整合成尚未覆盖'}


def main():
    default_header = ROOT / '.cache/ort115'
    if not (default_header / 'onnxruntime_c_api.h').is_file():
        default_header = pathlib.Path('/usr/include/onnxruntime')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--include-dir', default=str(default_header), help='ONNX Runtime C 头文件目录')
    args = parser.parse_args()
    try:
        print(json.dumps(run(args.include_dir), ensure_ascii=False, indent=2))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f'算子对照失败：{error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
