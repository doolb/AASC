import pathlib
import sys
import tempfile
import unittest

import onnx
from onnx import TensorProto, helper

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from model_loader import decode_model, load_model


def fixture_model():
    graph = helper.make_graph(
        [helper.make_node('Identity', ['x'], ['y'])], 'test',
        [helper.make_tensor_value_info('x', TensorProto.FLOAT, [1])],
        [helper.make_tensor_value_info('y', TensorProto.FLOAT, [1])],
    )
    return helper.make_model(graph, opset_imports=[helper.make_opsetid('', 12)], ir_version=8).SerializeToString()


def wrap(data, key='example-key'):
    header = b'example-header'
    key_bytes = key.encode('utf-8')
    payload = bytes(value ^ key_bytes[index % len(key_bytes)] for index, value in enumerate(data))
    return len(header).to_bytes(4, 'little') + header + payload


class ModelLoaderTest(unittest.TestCase):
    def test_in_memory_and_file_loading_match_original(self):
        original = fixture_model()
        wrapped = wrap(original)
        self.assertEqual(decode_model(wrapped, 'Key:example-key'), original)
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / 'model.bin'
            path.write_bytes(wrapped)
            self.assertEqual(load_model(path, 'Key:example-key'), original)
            self.assertEqual(list(path.parent.iterdir()), [path])

    def test_rejects_invalid_boundaries_and_keys(self):
        wrapped = wrap(fixture_model())
        for data, key in ((b'', 'Key:example-key'), (wrapped, ''), (wrapped, 'Key:'),
                          (wrapped, 'Key:wrong'), (b'\xff\xff\xff\xffabc', 'Key:example-key'),
                          ((4).to_bytes(4, 'little') + b'abcd', 'Key:example-key')):
            with self.subTest(length=len(data), key_format=key[:4]):
                with self.assertRaises(ValueError):
                    decode_model(data, key)

    def test_rejects_decodable_but_empty_onnx_graph(self):
        model = onnx.ModelProto()
        model.ir_version = 8
        with self.assertRaises(ValueError):
            decode_model(wrap(model.SerializeToString()), 'Key:example-key')


if __name__ == '__main__':
    unittest.main()
