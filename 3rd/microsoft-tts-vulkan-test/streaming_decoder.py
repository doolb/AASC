"""根据 Wine 版捕获模型的节点和权重重建流式解码器，供 CPU 研究。"""

import copy

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper

from streaming_ops import StreamingAdd, StreamingConv


def _small_session(model, nodes, inputs, outputs, session_factory=None, session_name='decoder'):
    """将标准节点及其常量组成独立 ORT 子图，保留微软模型中的量化算法。"""
    all_initializers = {item.name: item for item in model.graph.initializer}
    needed = {name for node in nodes for name in node.input if name in all_initializers}
    tensors = [helper.make_tensor_value_info(name, TensorProto.FLOAT, shape) for name, shape in inputs]
    result = [helper.make_tensor_value_info(name, TensorProto.FLOAT, None) for name in outputs]
    graph = helper.make_graph([copy.deepcopy(node) for node in nodes], 'decoder_part', tensors, result,
                              [copy.deepcopy(all_initializers[name]) for name in sorted(needed)])
    submodel = helper.make_model(graph, opset_imports=[copy.deepcopy(opset) for opset in model.opset_import], ir_version=8)
    if session_factory is not None:
        return session_factory(submodel.SerializeToString(), session_name)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.log_severity_level = 3
    return ort.InferenceSession(submodel.SerializeToString(), sess_options=options, providers=['CPUExecutionProvider'])


class StreamingDecoder:
    """固定针对当前捕获的双层解码器；每个算子实例保存各自的分段状态。"""

    def __init__(self, model_path, session_factory=None):
        model = onnx.load_model_from_string(model_path) if isinstance(model_path, bytes) else onnx.load(str(model_path))
        self.weights = {item.name: numpy_helper.to_array(item) for item in model.graph.initializer}
        nodes = {node.name: node for node in model.graph.node}
        self.lstm = []
        for index, node_name, input_name in ((0, 'LSTM_2_quant', 'onnx::LSTM_97'),
                                             (1, 'LSTM_27_quant', 'onnx::LSTM_185')):
            node = nodes[node_name]
            self.lstm.append((_small_session(model, [node],
                                             [(input_name, [None, 1, 256]),
                                              (f'h{index + 1}', [1, 1, 128]),
                                              (f'c{index + 1}', [1, 1, 128])],
                                             list(node.output), session_factory, f'decoder.lstm.{index}'), input_name))
        projection_start = next(index for index, node in enumerate(model.graph.node)
                                if node.name == 'input.52_QuantizeLinear')
        projection_end = next(index for index, node in enumerate(model.graph.node)
                              if node.name == 'Add_51')
        self.projection = _small_session(model, list(model.graph.node)[projection_start:projection_end],
                                         [('input.52', [1, None, 256])], ['onnx::Add_273'],
                                         session_factory, 'decoder.projection')
        self.conv = []
        for block in range(2):
            group = []
            for layer in (0, 2, 4):
                name = f'dec_{block}.rnn_module.ffn.{layer}'
                group.append(StreamingConv(self.weights[f'{name}.weight'], self.weights[f'{name}.bias'],
                                           pads=(1, 1), groups=32, backend='onnxruntime',
                                           session_factory=session_factory, session_name=f'decoder.conv.{block}.{layer}'))
            self.conv.append(group)
        self.add = [[StreamingAdd(axis=1), StreamingAdd(axis=1)] for _ in range(2)]
        self.bias = StreamingAdd(axis=1)

    def reset(self):
        """复用模型会话时重置各卷积和残差流，避免请求之间互相污染。"""
        for group in self.conv:
            for conv in group:
                conv.reset()
        self.add = [[StreamingAdd(axis=1), StreamingAdd(axis=1)] for _ in range(2)]
        self.bias = StreamingAdd(axis=1)

    def run(self, inputs):
        control = int(np.asarray(inputs['streaming_control']).reshape(-1)[0])
        value = np.asarray(inputs['decoder_inputs'], dtype=np.float32)
        states = []
        for index in range(2):
            hidden, cell = inputs[f'h{index + 1}'], inputs[f'c{index + 1}']
            residual = value * self.weights[f'dec_{index}.alpha']
            lstm_session, input_name = self.lstm[index]
            lstm_out, new_hidden, new_cell = lstm_session.run(None, {
                input_name: value.transpose(1, 0, 2), f'h{index + 1}': hidden, f'c{index + 1}': cell,
            })
            lstm_out = np.tile(lstm_out.squeeze(1).transpose(1, 0, 2), (1, 1, 2))
            feed_forward = value.transpose(0, 2, 1)
            for conv in self.conv[index]:
                feed_forward = conv.run(feed_forward, control)
                first, gate = np.split(feed_forward, 2, axis=1)
                feed_forward = first / (1 + np.exp(-np.clip(gate, -80, 80)))
            feed_forward = feed_forward.transpose(0, 2, 1)
            value = self.add[index][1].run(self.add[index][0].run(feed_forward, lstm_out), residual)
            states.extend((new_hidden, new_cell))
        projected = self.projection.run(None, {'input.52': value})[0]
        return {'output_mels': self.bias.run(self.weights['mel_proj.bias'], projected),
                'h1_new': states[0], 'c1_new': states[1], 'h2_new': states[2], 'c2_new': states[3]}
