#!/usr/bin/env python3
"""独立 Vulkan 声码器实验：导出完整计算图、常量及真实离线对照数据。

不读取授权配置。测试 mel 来自现有 Wine 捕获的真实编码器输出，再由
缓存中的解码器模型重放；波形统一使用预解密声码器的 ORT CPU 输出。
"""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnx import helper, numpy_helper
from onnx.reference import ReferenceEvaluator


ROOT = Path(__file__).resolve().parent
MODEL = ROOT.parent / 'tts-server/models/onnx-cpu/vocoder.onnx'
SUPPORTED = {'Unsqueeze', 'Squeeze', 'Shape', 'Gather', 'ConstantOfShape',
             'Concat', 'Reshape', 'Transpose', 'Pad', 'Conv', 'ConvTranspose',
             'GRU', 'LeakyRelu', 'Add', 'Mul', 'Div', 'Abs', 'MatMul'}


def attribute(value):
    """将属性转换为 JSON，保留整数精度和 TensorProto 的实际数值。"""
    if isinstance(value, onnx.TensorProto):
        arr = numpy_helper.to_array(value)
        return {'dtype': str(arr.dtype), 'shape': list(arr.shape), 'data': arr.tolist()}
    if isinstance(value, bytes):
        return value.decode('utf-8')
    if isinstance(value, (tuple, list)):
        return [attribute(item) for item in value]
    return value


def export_graph(model_path, bundle):
    model = onnx.load(str(model_path))
    onnx.checker.check_model(model)
    topology = []
    # 必须先输出完整拓扑，再做常量折叠；每个原节点都能在计划中追溯。
    for index, node in enumerate(model.graph.node):
        item = {'index': index, 'name': node.name, 'op': node.op_type,
                'inputs': list(node.input), 'outputs': list(node.output),
                'attrs': {a.name: attribute(helper.get_attribute_value(a)) for a in node.attribute}}
        topology.append(item)
        print(json.dumps(item, ensure_ascii=False), flush=True)
    values = {t.name: numpy_helper.to_array(t).copy() for t in model.graph.initializer}
    runtime = []
    for node, item in zip(model.graph.node, topology):
        if all(not name or name in values for name in node.input):
            result = ReferenceEvaluator(node).run(None, {name: values[name] for name in node.input if name})
            values.update(zip(node.output, result))
            continue
        if node.op_type not in SUPPORTED:
            raise ValueError(f'未实现的算子: {node.name}: {node.op_type}')
        runtime.append(item)
    constants = {}
    for index, (name, raw) in enumerate(values.items()):
        arr = np.asarray(raw)
        if arr.dtype not in (np.dtype('float32'), np.dtype('int64')):
            raise ValueError(f'不支持的常量类型: {name}: {arr.dtype}')
        filename = f'tensor_{index:03d}.bin'
        data = arr.astype(arr.dtype.newbyteorder('<'), copy=False).tobytes()
        (bundle / filename).write_bytes(data)
        constants[name] = {'file': filename, 'shape': list(arr.shape), 'dtype': str(arr.dtype),
                           'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
    plan = {'version': 1, 'modelSha256': hashlib.sha256(model_path.read_bytes()).hexdigest(),
            'sampleRate': 24000, 'samplesPerFrame': 300,
            'input': 'mel', 'output': 'wave', 'topology': topology,
            'nodes': runtime, 'constants': constants,
            'contract': {'mel': 'little-endian float32 [1,80,frames], already scaled by 0.25',
                         'state': 'zero initial states, complete offline utterance',
                         'streaming_control': 2}}
    (bundle / 'vocoder_plan.json').write_text(json.dumps(plan, indent=2, ensure_ascii=False) + '\n')
    return plan


def reference_candidates(cache):
    """只读取指定名称的捕获元数据，绝不遍历或打印授权文件。"""
    result = []
    for directory in sorted(cache.glob('reference-*')):
        metadata = directory / 's001-r001-o00.json'
        if not metadata.is_file() or not (directory / 'model-002.bin').is_file():
            continue
        try:
            meta = json.loads(metadata.read_text())
            shape = meta['shape']
            if meta['name'] == 'decoder_inputs' and len(shape) == 3 and shape[0] == 1 and shape[2] == 256:
                result.append((shape[1], directory))
        except (ValueError, KeyError, OSError):
            continue
    if not result:
        raise RuntimeError('未发现真实编码器输出捕获，无法生成真实 mel')
    return result


def export_cases(model_path, bundle, cache):
    from streaming_decoder import StreamingDecoder
    from cpu_engine import frame_chunks

    candidates = reference_candidates(cache)
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.log_severity_level = 3
    vocoder = ort.InferenceSession(str(model_path), sess_options=opts, providers=['CPUExecutionProvider'])
    cases = []
    for name, target in [('short', 2.8), ('medium', 10.35), ('long', 29.1)]:
        frames, directory = min(candidates, key=lambda row: abs(row[0] * .0125 - target))
        features = np.fromfile(directory / 's001-r001-o00.bin', dtype='<f4').reshape(1, frames, 256)
        decoder = StreamingDecoder(directory / 'model-002.bin')
        decoder.reset()
        states = {key: np.zeros((1, 1, 128), np.float32) for key in ('h1', 'c1', 'h2', 'c2')}
        parts, offset = [], 0
        widths = frame_chunks(frames)
        for index, width in enumerate(widths):
            control = 2 if index == len(widths) - 1 else int(index != 0)
            out = decoder.run({'decoder_inputs': features[:, offset:offset + width],
                               'streaming_control': np.array([control], np.int64), **states})
            parts.append(out['output_mels'])
            states = {key: out[key + '_new'] for key in states}
            offset += width
        mel = np.ascontiguousarray(np.concatenate(parts, axis=1).transpose(0, 2, 1) * np.float32(.25))
        if mel.shape != (1, 80, frames) or not np.isfinite(mel).all():
            raise ValueError('真实 mel 的形状或数值无效')
        output = vocoder.run(None, {'mel': mel, 'state1_in': np.zeros((1, 128), np.float32),
                                   'state2_in': np.zeros((1, 64), np.float32),
                                   'streaming_control': np.array(2, np.int64)})
        wave = np.asarray(output[0], dtype='<f4').reshape(-1)
        if wave.size != frames * 300 or not np.isfinite(wave).all():
            raise ValueError('CPU 参考波形的长度或数值无效')
        mel_file, ref_file = f'case_{name}_mel.bin', f'case_{name}_ref_wave.bin'
        mel.astype('<f4').tofile(bundle / mel_file)
        wave.tofile(bundle / ref_file)
        # 额外保留 CPU 终态，供宿主机进一步核对 GRU 的状态语义。
        for key, arr in zip(('state1_out', 'state2_out'), output[1:]):
            np.asarray(arr, dtype='<f4').tofile(bundle / f'case_{name}_{key}.bin')
        entry = {'name': name, 'source': str(directory.relative_to(ROOT)), 'frames': frames,
                 'samples': int(wave.size), 'seconds': wave.size / 24000,
                 'mel': mel_file, 'ref': ref_file}
        cases.append(entry)
        print(json.dumps({'case': entry}, ensure_ascii=False), flush=True)
    (bundle / 'cases.json').write_text(json.dumps(cases, indent=2, ensure_ascii=False) + '\n')
    return cases


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', type=Path, default=MODEL)
    parser.add_argument('--bundle', type=Path, default=ROOT / '.cache/vocoder-vk')
    parser.add_argument('--cache', type=Path, default=ROOT / '.cache')
    parser.add_argument('--graph-only', action='store_true')
    args = parser.parse_args()
    args.bundle.mkdir(parents=True, exist_ok=True)
    plan = export_graph(args.model, args.bundle)
    cases = [] if args.graph_only else export_cases(args.model, args.bundle, args.cache)
    print(json.dumps({'nodes': len(plan['topology']), 'runtimeNodes': len(plan['nodes']),
                      'constants': len(plan['constants']), 'cases': len(cases)}))


if __name__ == '__main__':
    main()
