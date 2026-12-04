import importlib.util
import json
import pathlib
import tempfile
import unittest
import wave

import numpy as np
import onnx
from onnx import helper

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('cpu_replay', ROOT / 'cpu-replay.py')
cpu = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cpu)


class CpuReplayTest(unittest.TestCase):
    def test_streaming_conversion_preserves_source_and_fixes_padding(self):
        nodes = [
            helper.make_node('StreamingAdd', ['a', 'b'], ['sum'], domain='test.customop'),
            helper.make_node('StreamingConvTranspose', ['sum', 'streaming_control', 'weights'],
                             ['out'], domain='test.customop', output_padding=0),
        ]
        model = helper.make_model(helper.make_graph(nodes, 'test', [], []))
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / 'source.onnx'
            path.write_bytes(model.SerializeToString())
            converted, count = cpu.convert_model(path)
            result = onnx.load_from_string(converted)
            self.assertEqual(count, 2)
            self.assertEqual(result.graph.node[0].op_type, 'Add')
            self.assertEqual(list(result.graph.node[1].input), ['sum', 'weights'])
            self.assertEqual(list(result.graph.node[1].attribute[0].ints), [0])
            self.assertEqual(onnx.load(str(path)).graph.node[0].op_type, 'StreamingAdd')

    def test_tensor_truncation_and_mismatch_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            meta = pathlib.Path(directory) / 'tensor.json'
            meta.write_text(json.dumps({'name': 'x', 'type': 1, 'shape': [2], 'bytes': 8}))
            np.array([1, 2], dtype='<f4').tofile(meta.with_suffix('.bin'))
            self.assertEqual(cpu.read_tensor(meta)[1].shape, (2,))
            np.array([1], dtype='<f4').tofile(meta.with_suffix('.bin'))
            with self.assertRaisesRegex(ValueError, '长度不匹配'):
                cpu.read_tensor(meta)
        self.assertFalse(cpu.compare(np.array([1.0]), np.array([1.1]), 0.0001)['match'])
        self.assertFalse(cpu.compare(np.ones(2), np.ones(3), 0.0001)['match'])

    def test_wav_is_mono_and_reports_clipping(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / 'sample.wav'
            clipped = cpu.write_wav(path, np.array([-1.5, 0, 0.5], dtype=np.float32))
            self.assertAlmostEqual(clipped, 1 / 3)
            with wave.open(str(path), 'rb') as audio:
                self.assertEqual((audio.getframerate(), audio.getnchannels(), audio.getnframes()), (24000, 1, 3))
            self.assertEqual(cpu.read_reference_wav(path).shape, (3,))

    def test_reference_chunks_must_be_complete(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory)
            for run in (1, 2, 3):
                (path / f's002-r{run:03d}-o00.json').touch()
            self.assertEqual(cpu.reference_runs(path, 2, 'o'), [1, 2, 3])
            (path / 's002-r002-o00.json').unlink()
            with self.assertRaisesRegex(ValueError, '缺失'):
                cpu.reference_runs(path, 2, 'o')

    def test_vocoder_input_layout_and_scaling(self):
        source = np.array([[[0, 4], [8, 12]]], dtype=np.float32)
        np.testing.assert_array_equal(cpu.prepare_vocoder_input(source),
                                      np.array([[[0, 2], [1, 3]]], dtype=np.float32))
        with self.assertRaisesRegex(ValueError, '三维有限值'):
            cpu.prepare_vocoder_input(np.array([np.nan], dtype=np.float32))


if __name__ == '__main__':
    unittest.main()
