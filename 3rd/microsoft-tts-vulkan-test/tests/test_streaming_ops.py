import pathlib
import sys
import unittest

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from streaming_ops import StreamingAdd, StreamingConv, StreamingConvTranspose, StreamingPad


def tensor(values):
    return np.asarray(values, dtype=np.float32).reshape(1, 1, -1)


class StreamingOpsTest(unittest.TestCase):
    # 期望值由 Wine 原始微软 DLL 中的单算子测试直接采集。
    def test_conv_lookahead_flush_and_reset(self):
        conv = StreamingConv(tensor([1, 2, 3]), pads=(1, 1))
        expected = ([8, 14, 20], [26, 32, 38, 44], [50, 56, 62, 68, 35])
        for i, control in enumerate((0, 1, 2)):
            np.testing.assert_array_equal(conv.run(tensor(range(1 + 4 * i, 5 + 4 * i)), control), tensor(expected[i]))
        np.testing.assert_array_equal(conv.run(tensor([13, 14, 15, 16]), 0), tensor([68, 86, 92]))
        one = StreamingConv(tensor([1, 2, 3]), pads=(1, 1))
        np.testing.assert_array_equal(one.run(tensor([1, 2, 3, 4]), 2), tensor([8, 14, 20, 11]))

    def test_edge_padding_initial_middle_final_and_single(self):
        pad = StreamingPad(1, 1, mode='edge')
        expected = ([1, 1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12, 12])
        for i, control in enumerate((0, 1, 2)):
            np.testing.assert_array_equal(pad.run(tensor(range(1 + 4 * i, 5 + 4 * i)), control), tensor(expected[i]))
        np.testing.assert_array_equal(StreamingPad(1, 1, mode='edge').run(tensor([1, 2, 3, 4]), 2),
                                      tensor([1, 1, 2, 3, 4, 4]))

    def test_reflect_and_constant_padding(self):
        for mode, expected in (
            ('reflect', ([3, 2, 1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12, 11, 10])),
            ('constant', ([0, 0, 1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12, 0, 0])),
        ):
            pad = StreamingPad(2, 2, mode=mode)
            for i, control in enumerate((0, 1, 2)):
                np.testing.assert_array_equal(pad.run(tensor(range(1 + 4 * i, 5 + 4 * i)), control), tensor(expected[i]))

    def test_transposed_convolution_overlap_and_single(self):
        op = StreamingConvTranspose(tensor([1, 2, 3]), pads=(1, 1), stride=2, output_padding=1)
        expected = ([2, 5, 4, 9, 6, 13, 8], [17, 10, 21, 12, 25, 14, 29, 16],
                    [33, 18, 37, 20, 41, 22, 45, 24, 36])
        for i, control in enumerate((0, 1, 2)):
            np.testing.assert_array_equal(op.run(tensor(range(1 + 4 * i, 5 + 4 * i)), control), tensor(expected[i]))
        one = StreamingConvTranspose(tensor([1, 2, 3]), pads=(1, 1), stride=2, output_padding=1)
        np.testing.assert_array_equal(one.run(tensor([1, 2, 3, 4]), 2), tensor([2, 5, 4, 9, 6, 13, 8, 12]))

    def test_add_queues_unequal_lengths_even_for_length_one(self):
        add = StreamingAdd()
        pairs = [([1, 2, 3, 4], [101, 102, 103]), ([5, 6, 7, 8], [104, 105, 106, 107, 108]),
                 ([9, 10, 11, 12], [109, 110, 111, 112])]
        expected = ([102, 104, 106], [108, 110, 112, 114, 116], [118, 120, 122, 124])
        for (left, right), result in zip(pairs, expected):
            np.testing.assert_array_equal(add.run(tensor(left), tensor(right)), tensor(result))
        add = StreamingAdd()
        for i, result in enumerate((102, 104, 106)):
            np.testing.assert_array_equal(add.run(tensor(range(1 + 4 * i, 5 + 4 * i)), tensor([101 + i])),
                                          tensor([result]))

    def test_add_time_axis_one_and_vector_bias(self):
        add = StreamingAdd(axis=1)
        pairs = [([1, 2, 3, 4], [101, 102, 103]), ([5, 6, 7, 8], [104, 105, 106, 107, 108]),
                 ([9, 10, 11, 12], [109, 110, 111, 112])]
        expected = ([102, 104, 106], [108, 110, 112, 114, 116], [118, 120, 122, 124])
        for (left, right), result in zip(pairs, expected):
            np.testing.assert_array_equal(add.run(tensor(left).transpose(0, 2, 1), tensor(right).transpose(0, 2, 1)),
                                          tensor(result).transpose(0, 2, 1))
        bias = StreamingAdd(axis=1)
        data = np.arange(1, 13, dtype=np.float32).reshape(1, 4, 3)
        np.testing.assert_array_equal(bias.run(data, np.array([101, 102, 103], dtype=np.float32)),
                                      np.array([[[102, 104, 106], [105, 107, 109],
                                                 [108, 110, 112], [111, 113, 115]]], dtype=np.float32))

    def test_grouped_convolutions_match_onnx_whole_sequence(self):
        data = np.arange(24, dtype=np.float32).reshape(1, 2, 12) / 10
        weights = np.array([[[1, 2, 3]], [[-1, 0.5, 2]]], dtype=np.float32)
        bias = np.array([0.2, -0.3], dtype=np.float32)
        for name, operator, attributes in (
            ('Conv', StreamingConv(weights, bias, pads=(1, 1), groups=2),
             {'group': 2, 'pads': [1, 1], 'strides': [1]}),
            ('ConvTranspose', StreamingConvTranspose(weights, bias, pads=(1, 1), stride=2, groups=2, output_padding=1),
             {'group': 2, 'pads': [1, 1], 'strides': [2], 'output_padding': [1]}),
        ):
            graph = helper.make_graph(
                [helper.make_node(name, ['x', 'w', 'b'], ['out'], **attributes)], name,
                [helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 2, 12])],
                [helper.make_tensor_value_info('out', TensorProto.FLOAT, None)],
                [numpy_helper.from_array(weights, 'w'), numpy_helper.from_array(bias, 'b')],
            )
            model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 12)], ir_version=8)
            options = ort.SessionOptions()
            options.intra_op_num_threads = 1
            reference = ort.InferenceSession(model.SerializeToString(), sess_options=options,
                                             providers=['CPUExecutionProvider']).run(None, {'x': data})[0]
            actual = np.concatenate([operator.run(data[..., start:start + 4], control)
                                     for start, control in ((0, 0), (4, 1), (8, 2))], axis=-1)
            np.testing.assert_allclose(actual, reference, rtol=1e-6, atol=1e-6)

    def test_sliding_window_conv_matches_whole_sequence_across_params_and_tiny_chunks(self):
        rng = np.random.default_rng(20261207)
        configs = [
            # (kernel, stride, dilation, pads, groups, channels, length, chunk_sizes)
            (1, 3, 1, (0, 0), 1, 2, 11, [1] * 11),
            (3, 1, 1, (1, 1), 4, 8, 64, [1, 2, 1, 5, 3, 17, 1, 34]),
            (5, 2, 1, (2, 3), 2, 4, 25, [1, 1, 2, 1, 3, 1, 4, 12]),
            (3, 1, 2, (2, 2), 2, 4, 20, [1] * 20),
            (5, 3, 2, (4, 1), 1, 3, 29, [2, 1, 3, 1, 2, 5, 1, 14]),
        ]
        for kernel, stride, dilation, pads, groups, channels, length, sizes in configs:
            data = rng.standard_normal((2, channels, length)).astype(np.float32)
            weights = rng.standard_normal((channels, channels // groups, kernel)).astype(np.float32)
            bias = rng.standard_normal((channels,)).astype(np.float32)
            graph = helper.make_graph(
                [helper.make_node('Conv', ['x', 'w', 'b'], ['out'],
                                  group=groups, pads=[pads[0], pads[1]], strides=[stride], dilations=[dilation])],
                'conv_ref',
                [helper.make_tensor_value_info('x', TensorProto.FLOAT, [2, channels, length])],
                [helper.make_tensor_value_info('out', TensorProto.FLOAT, None)],
                [numpy_helper.from_array(weights, 'w'), numpy_helper.from_array(bias, 'b')],
            )
            model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 12)], ir_version=8)
            options = ort.SessionOptions()
            options.intra_op_num_threads = 1
            reference = ort.InferenceSession(model.SerializeToString(), sess_options=options,
                                             providers=['CPUExecutionProvider']).run(None, {'x': data})[0]
            effective = (kernel - 1) * dilation + 1
            for backend in ('numpy', 'onnxruntime'):
                with self.subTest(kernel=kernel, stride=stride, dilation=dilation, pads=pads, backend=backend):
                    op = StreamingConv(weights, bias, pads=pads, stride=stride, dilation=dilation,
                                       groups=groups, backend=backend)
                    outputs, offset = [], 0
                    for idx, width in enumerate(sizes):
                        control = 2 if idx == len(sizes) - 1 else (0 if idx == 0 else 1)
                        outputs.append(op.run(data[:, :, offset:offset + width], control))
                        offset += width
                        if control != 2:
                            self.assertLess(op._buf.shape[-1], effective)
                    actual = np.concatenate(outputs, axis=-1)
                    np.testing.assert_allclose(actual, reference, rtol=1e-5, atol=1e-5)


if __name__ == '__main__':
    unittest.main()
