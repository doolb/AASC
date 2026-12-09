#!/usr/bin/env python3
"""从已解密 ONNX 导出纯 C++ 计算计划；不读取授权，不依赖 ORT。

运行时只需两个文件。所有原始节点（包括 If 子图）均保存在 topology；
nodes 是折叠常量后的执行计划，常量按类型、形状和字节内容全局去重。
"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import helper, numpy_helper
from onnx.reference import ReferenceEvaluator

ROOT = Path(__file__).resolve().parent


class Exporter:
    def __init__(self):
        self.data = bytearray()
        self.tensors = []
        self.seen = {}

    def tensor(self, array):
        array = np.asarray(array)
        array = array.astype(array.dtype.newbyteorder('<'), copy=False)
        raw = array.tobytes(order='C')
        key = (array.dtype.str, tuple(array.shape), raw)
        if key not in self.seen:
            self.data.extend(b'\0' * (-len(self.data) % 16))
            self.seen[key] = len(self.tensors)
            self.tensors.append({'offset': len(self.data), 'bytes': len(raw),
                                 'dtype': array.dtype.str, 'shape': list(array.shape)})
            self.data.extend(raw)
        return self.seen[key]

    def attribute(self, value):
        if isinstance(value, onnx.TensorProto):
            return {'tensor': self.tensor(numpy_helper.to_array(value))}
        if isinstance(value, onnx.GraphProto):
            return self.graph(value)
        if isinstance(value, bytes):
            return value.decode('utf-8')
        if isinstance(value, (list, tuple)):
            return [self.attribute(v) for v in value]
        return value

    def graph(self, graph):
        values = {t.name: numpy_helper.to_array(t) for t in graph.initializer}
        topology, nodes = [], []
        for index, node in enumerate(graph.node):
            desc = {'op': node.op_type, 'name': node.name or str(index),
                    'inputs': list(node.input), 'outputs': list(node.output),
                    'attrs': {a.name: self.attribute(helper.get_attribute_value(a)) for a in node.attribute}}
            topology.append(desc)
            if all(not name or name in values for name in node.input) and node.op_type != 'If':
                result = ReferenceEvaluator(node).run(None, {k: values[k] for k in node.input if k})
                values.update(zip(node.output, result))
            else:
                nodes.append(desc)
        # topology 使用原始命名和属性，便于离线审计及逐节点比对。
        return {'inputs': [v.name for v in graph.input], 'outputs': [v.name for v in graph.output],
                'constants': {k: self.tensor(v) for k, v in values.items()},
                'topology': topology, 'nodes': nodes}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model-dir', type=Path, default=ROOT.parent / 'tts-server/models/onnx-cpu')
    parser.add_argument('--out-dir', type=Path, default=ROOT.parent / 'tts-server/models/pure-cpp')
    args = parser.parse_args()
    export = Exporter()
    source = json.loads((args.model_dir / 'bundle.json').read_text())
    graphs = {}
    hashes = {}
    for path in [args.model_dir / 'encoder_raw.onnx', *sorted(args.model_dir.glob('dec_part_*.onnx')),
                 args.model_dir / 'vocoder.onnx']:
        model = onnx.load(path)
        graphs[path.name] = export.graph(model.graph)
        hashes[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()

    def packed(desc):
        raw = (args.model_dir / desc['file']).read_bytes()
        array = np.frombuffer(raw, dtype=desc['dtype']).reshape(desc['shape'])
        return export.tensor(array)

    decoder = source['decoder']
    blocks = []
    for block in decoder['blocks']:
        blocks.append({'lstm': block['lstm'], 'input': block['input'], 'alpha': packed(block['alpha']),
                       'conv': [{'file': c['file'], 'pads': c['pads']} for c in block['conv']]})
    export.data.extend(b'\0' * (-len(export.data) % 16))
    manifest = {'version': 1, 'format': 'aasc-pure-cpp17', 'sampleRate': 24000, 'samplesPerFrame': 300,
                'weightsBytes': len(export.data), 'weightsSha256': hashlib.sha256(export.data).hexdigest(),
                'tensors': export.tensors, 'graphs': graphs, 'sourceSha256': hashes,
                'decoder': {'blocks': blocks, 'projection': decoder['projection'], 'bias': packed(decoder['bias'])}}
    # bias 已在 ONNX 或原清单中去重；防止将来模型结构改变后清单长度失配。
    export.data.extend(b'\0' * (-len(export.data) % 16))
    manifest['weightsBytes'] = len(export.data)
    manifest['weightsSha256'] = hashlib.sha256(export.data).hexdigest()
    args.out_dir.mkdir(parents=True, exist_ok=True)
    weights_tmp = args.out_dir / 'weights.bin.tmp'
    manifest_tmp = args.out_dir / 'manifest.json.tmp'
    weights_tmp.write_bytes(export.data)
    manifest_tmp.write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':')) + '\n')
    weights_tmp.replace(args.out_dir / 'weights.bin')
    manifest_tmp.replace(args.out_dir / 'manifest.json')
    print(json.dumps({'weightsBytes': len(export.data), 'manifestBytes': (args.out_dir / 'manifest.json').stat().st_size,
                      'tensors': len(export.tensors), 'graphs': len(graphs),
                      'vocoderNodes': len(graphs['vocoder.onnx']['topology'])}))


if __name__ == '__main__':
    main()
