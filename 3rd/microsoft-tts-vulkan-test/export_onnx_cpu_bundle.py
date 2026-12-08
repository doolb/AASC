#!/usr/bin/env python3
"""离线导出预解密 CPU 包；授权只从环境读取，不进入清单或日志。"""
import argparse
import json
import os
from pathlib import Path
from unittest.mock import patch

import numpy as np
import onnx
from onnx import numpy_helper

import win_sat_encoder as enc
from cpu_engine import cpu
from model_loader import load_model
from streaming_decoder import StreamingDecoder

ROOT = Path(__file__).resolve().parent


class Exporter:
    def __init__(self, directory):
        self.directory = directory
        self.directory.mkdir(parents=True, exist_ok=True)
        self.sessions = {}
        self.tensor_index = 0
        self.enc_index = 0

    def tensor(self, value, label):
        value = np.asarray(value)
        value = np.ascontiguousarray(value.astype(value.dtype.newbyteorder('<'))).reshape(value.shape)
        name = f'weight_{self.tensor_index:03}_{label}.bin'
        self.tensor_index += 1
        (self.directory / name).write_bytes(value.tobytes())
        return {'file': name, 'dtype': value.dtype.str, 'shape': list(value.shape), 'bytes': value.nbytes}

    def matrix(self, weights, label):
        # 同 Python 的稀疏修正完全一致；C++ 不必解析 protobuf 或再次扫描权重。
        return {'weights': self.tensor(weights.weights.astype(np.int8), label),
                'sums': self.tensor(weights.sums, label + '_sums'),
                'pairs': self.tensor(np.stack((weights.pair, weights.column), axis=1).astype('<i4'), label + '_pairs')}

    def session(self, model, name):
        data = model if isinstance(model, bytes) else model.SerializeToString()
        (self.directory / name).write_bytes(data)
        session = self.original_session(onnx.load_model_from_string(data))
        self.sessions[id(session)] = name
        return session

    def encoder_session(self, model, options=None):
        name = f'enc_part_{self.enc_index:02}.onnx'
        self.enc_index += 1
        return self.session(model, name)

    def export(self, models):
        self.original_session = enc._make_session
        (self.directory / 'encoder_raw.onnx').write_bytes(models[0])
        with patch.object(enc, '_make_session', self.encoder_session):
            encoder = enc.WinSatEncoder(models[0])
        steps = []
        for operation, inputs, outputs in encoder.parts:
            if inputs is not None:
                steps.append({'type': 'ort', 'file': self.sessions[id(operation)], 'inputs': inputs, 'outputs': outputs})
                continue
            item = {'type': 'lstm' if isinstance(operation, enc._QuantizedLSTM) else 'matmul',
                    'inputs': list(operation.node.input), 'outputs': outputs}
            if item['type'] == 'matmul':
                item['matrix'] = self.matrix(operation.weights, 'matmul')
                item['constants'] = {name: self.tensor(operation.constants[name], 'constant')
                                     for name in operation.node.input if name in operation.constants}
            else:
                item.update(hidden=operation.hidden, direction='bidirectional', gateOrder='IOFC', inputForget=0,
                            gate=self.sessions[id(operation.gates)],
                            w=[self.matrix(w, 'lstm_w') for w in operation.w],
                            r=[self.matrix(r, 'lstm_r') for r in operation.r])
                for name in ('bias', 'ws', 'wz', 'rs', 'rz'):
                    item[name] = self.tensor(getattr(operation, name), name)
            steps.append(item)
        def decoder_session(data, name):
            return self.session(data, 'dec_part_' + name.removeprefix('decoder.').replace('.', '_') + '.onnx')
        decoder = StreamingDecoder(models[1], session_factory=decoder_session)
        blocks = []
        for index in range(2):
            session, input_name = decoder.lstm[index]
            blocks.append({'lstm': self.sessions[id(session)], 'input': input_name,
                           'hidden': 128, 'source': 'decoder_inputs' if index == 0 else 'block_0_output',
                           'output': f'block_{index}_output',
                           'alpha': self.tensor(decoder.weights[f'dec_{index}.alpha'], 'alpha'),
                           'conv': [{'file': self.sessions[id(conv.session)], 'pads': [conv.left, conv.right],
                                     'stride': conv.stride, 'dilation': conv.dilation, 'groups': conv.groups,
                                     'weights': self.tensor(conv.weights, 'conv'),
                                     'bias': self.tensor(conv.bias, 'conv_bias')} for conv in decoder.conv[index]],
                           'adds': [{'axis': 1, 'inputs': ['ffn', 'lstm']},
                                    {'axis': 1, 'inputs': ['add0', 'residual']}]})
            blocks[-1]['steps'] = [
                {'type': 'Mul', 'inputs': ['value', 'alpha'], 'output': 'residual'},
                {'type': 'Transpose', 'input': 'value', 'perm': [1, 0, 2], 'output': 'lstm_input'},
                {'type': 'ORT', 'file': self.sessions[id(session)], 'stateInputs': [f'h{index+1}', f'c{index+1}']},
                {'type': 'SqueezeTransposeTile', 'input': 'lstm_output', 'squeeze': 1,
                 'perm': [1, 0, 2], 'repeats': [1, 1, 2], 'output': 'lstm'},
                {'type': 'Transpose', 'input': 'value', 'perm': [0, 2, 1], 'output': 'ffn'},
                *[{'type': 'StreamingConvGLU', 'convIndex': layer, 'input': 'ffn', 'output': 'ffn',
                   'splitAxis': 1, 'gateClip': [-80, 80], 'activation': 'first/(1+exp(-gate))'} for layer in range(3)],
                {'type': 'Transpose', 'input': 'ffn', 'perm': [0, 2, 1], 'output': 'ffn'},
                {'type': 'StreamingAdd', 'axis': 1, 'inputs': ['ffn', 'lstm'], 'output': 'add0'},
                {'type': 'StreamingAdd', 'axis': 1, 'inputs': ['add0', 'residual'], 'output': f'block_{index}_output'}]
        (self.directory / 'vocoder.onnx').write_bytes(cpu.convert_model(models[2])[0])
        bundle = {'version': 1, 'sampleRate': 24000, 'samplesPerFrame': 300,
                  'encoder': {'raw': 'encoder_raw.onnx', 'inputs': [x.name for x in encoder._inputs],
                              'outputs': [x.name for x in encoder._outputs], 'steps': steps},
                  'decoder': {'blocks': blocks, 'projection': self.sessions[id(decoder.projection)],
                              'bias': self.tensor(decoder.weights['mel_proj.bias'], 'mel_bias'),
                              'biasAdd': {'axis': 1, 'broadcast': True}},
                  'vocoder': 'vocoder.onnx'}
        bundle['decoder']['steps'] = [{'type': 'Block', 'index': index} for index in range(2)] + [
            {'type': 'ORT', 'file': bundle['decoder']['projection'], 'input': 'input.52', 'output': 'onnx::Add_273'},
            {'type': 'StreamingAdd', 'axis': 1, 'inputs': ['bias', 'onnx::Add_273'], 'output': 'output_mels'}]
        bundle['audio'] = {'melTranspose': [0, 2, 1], 'melScale': 0.25, 'edgeMuteSamples': 300,
                           'ssmlPcm': 'truncate', 'plainPcm': 'roundTiesToEven', 'wavFmtBytes': 18}
        # 附带每个子图的接口形状与类型，运行端只需要 ORT API 和清单。
        bundle['graphs'] = {}
        for file in sorted(self.directory.glob('*.onnx')):
            model = onnx.load(file)
            def info(value):
                tensor = value.type.tensor_type
                return {'name': value.name, 'type': tensor.elem_type,
                        'shape': [dim.dim_value if dim.HasField('dim_value') else None for dim in tensor.shape.dim]}
            bundle['graphs'][file.name] = {'inputs': [info(x) for x in model.graph.input],
                                         'outputs': [info(x) for x in model.graph.output]}
        # 清单最后原子替换；中断导出不会留下一个看似已就绪的新清单。
        temporary = self.directory / 'bundle.json.tmp'
        temporary.write_text(json.dumps(bundle, ensure_ascii=False, indent=2) + '\n')
        temporary.replace(self.directory / 'bundle.json')
        return bundle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model-dir', type=Path, default=ROOT.parent / 'tts-server/models/extracted')
    parser.add_argument('--out-dir', type=Path, default=ROOT.parent / 'tts-server/models/onnx-cpu')
    args = parser.parse_args()
    try:
        key = os.environ['AASC_TTS_MODEL_LICENSE']
        models = [load_model(args.model_dir / name, key) for name in
                  ('am_v5_encoder.bin', 'am_v5_decoder.bin', 'device_vocoder_v6_streaming.bin')]
        Exporter(args.out_dir).export(models)
        files = [p for p in args.out_dir.iterdir() if p.is_file()]
        print(json.dumps({'files': len(files), 'bytes': sum(p.stat().st_size for p in files)}))
        return 0
    except Exception:
        print('CPU 模型包导出失败，请检查模型、环境授权和导出依赖', file=__import__('sys').stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
