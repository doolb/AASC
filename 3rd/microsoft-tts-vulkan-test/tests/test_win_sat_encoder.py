"""Windows 饱和量化的整数边界、引擎开关及可选 Wine 缓存回归。"""

import contextlib
import hashlib
import io
import os
from pathlib import Path
import sys
import time
import unittest
from unittest.mock import patch

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import cpu_engine
import cpu_worker
from win_sat_encoder import WinSatEncoder, _quantize, saturating_matmul


def scalar_reference(a, b, az=0, bz=0):
    """用 Python 整数逐对计算独立判据，覆盖稀疏修正中的重复列累加。"""
    result = np.zeros((len(a), b.shape[1]), dtype=np.int32)
    zeros = np.broadcast_to(bz, (b.shape[1],))
    for row in range(len(a)):
        for col in range(b.shape[1]):
            total = 0
            for k in range(0, b.shape[0], 2):
                pair = int(a[row, k]) * int(b[k, col])
                if k + 1 < b.shape[0]:
                    pair += int(a[row, k + 1]) * int(b[k + 1, col])
                total += min(32767, max(-32768, pair))
            total -= int(az) * sum(int(v) for v in b[:, col])
            total -= int(zeros[col]) * sum(int(v) for v in a[row])
            total += len(b) * int(az) * int(zeros[col])
            result[row, col] = total
    return result


class SaturatingMatmulTest(unittest.TestCase):
    def test_documented_positive_overflow(self):
        a = np.array([[239, 116]], dtype=np.uint8)
        b = np.array([[122], [36]], dtype=np.int8)
        exact = int((a.astype(np.int32) @ b.astype(np.int32))[0, 0])
        actual = saturating_matmul(a, b)
        self.assertEqual(actual.dtype, np.int32)
        self.assertEqual(actual.item(), 32767)
        self.assertEqual(exact - actual.item(), 567)

    def test_negative_overflow_and_exact_boundaries(self):
        for a, b, expected in [([255, 255], [-128, -128], -32768),
                                ([255, 1], [-128, -128], -32768),
                                ([255, 255], [127, 127], 32767),
                                ([255, 1], [127, -128], 32257),
                                ([255, 255], [64, 64], 32640)]:
            with self.subTest(a=a, b=b):
                self.assertEqual(saturating_matmul(np.array([a], np.uint8),
                                                  np.array(b, np.int8)[:, None]).item(), expected)

    def test_saturate_each_pair_before_accumulation(self):
        a = np.full((1, 4), 255, dtype=np.uint8)
        b = np.array([[127, 127], [127, 127], [-128, 127], [-128, 127]], dtype=np.int8)
        np.testing.assert_array_equal(saturating_matmul(a, b), [[-1, 65534]])

    def test_odd_even_dimensions_and_zero_points(self):
        rng = np.random.default_rng(18)
        for k in (1, 2, 3, 16, 17, 128, 129):
            a = rng.integers(0, 256, (3, k), dtype=np.uint8)
            b = rng.integers(-128, 128, (k, 7), dtype=np.int8)
            for az, bz in ((0, 0), (128, -3), (255, np.arange(-3, 4, dtype=np.int8))):
                with self.subTest(k=k, az=az):
                    np.testing.assert_array_equal(saturating_matmul(a, b, az, bz), scalar_reference(a, b, az, bz))
            np.testing.assert_array_equal(saturating_matmul(a.reshape(1, 3, k), b),
                                          scalar_reference(a, b).reshape(1, 3, 7))
            np.testing.assert_array_equal(saturating_matmul(a[0], b), scalar_reference(a[:1], b)[0])

    def test_zero_compensation_occurs_after_saturation(self):
        a = np.array([[239, 116]], np.uint8)
        b = np.array([[122], [36]], np.int8)
        actual = saturating_matmul(a, b, 128, -2).item()
        self.assertEqual(actual, 32767 - 128 * 158 + 2 * 355 - 2 * 2 * 128)
        self.assertNotEqual(actual, int(((a.astype(np.int32) - 128) @ (b.astype(np.int32) + 2)).item()))

    def test_noncontiguous_arrays(self):
        a = np.full((2, 10), 255, np.uint8)[:, ::2]
        b = np.full((10, 6), -128, np.int8)[::2, ::2]
        np.testing.assert_array_equal(saturating_matmul(a, b), scalar_reference(a, b))

    def test_reject_incorrect_types_and_dimensions(self):
        for a, b in [(np.ones((1, 2), np.int8), np.ones((2, 1), np.int8)),
                     (np.ones((1, 2), np.uint8), np.ones((2, 1), np.uint8)),
                     (np.ones((1, 3), np.uint8), np.ones((2, 1), np.int8))]:
            with self.assertRaises(ValueError):
                saturating_matmul(a, b)

    def test_quantization_zero_and_round_ties(self):
        q, scale, zero = _quantize(np.zeros((1, 3), np.float32))
        np.testing.assert_array_equal(q, [[0, 0, 0]])
        self.assertEqual((scale, zero), (1, 0))
        q, scale, zero = _quantize(np.array([0, 0.5, 1.5, 2.5, 255], np.float32))
        np.testing.assert_array_equal(q, [0, 0, 2, 2, 255])


class WinSaturateSwitchTest(unittest.TestCase):
    def test_explicit_switch_and_environment_default(self):
        cases = [(None, None, True), (None, '1', True), (None, '0', False),
                 (None, 'false', False), (None, ' OFF ', False), (None, 'True', True),
                 (True, '0', True), (False, '1', False)]
        for explicit, env, expected in cases:
            with self.subTest(explicit=explicit, env=env), contextlib.ExitStack() as stack:
                stack.enter_context(patch.dict(os.environ, {}, clear=True))
                if env is not None:
                    os.environ['TTS_CPU_WIN_SATURATE'] = env
                stack.enter_context(patch('cpu_engine.load_model', return_value=b'model'))
                stack.enter_context(patch('cpu_engine.cpu.convert_model', return_value=(b'vocoder', 0)))
                stack.enter_context(patch('cpu_engine.StreamingDecoder'))
                saturated = stack.enter_context(patch('cpu_engine.WinSatEncoder'))
                original = stack.enter_context(patch('cpu_engine.ort.InferenceSession'))
                engine = cpu_engine.CpuEngine('/unused', 'unused', win_saturate=explicit)
                self.assertIs(engine.win_saturate, expected)
                self.assertEqual(saturated.call_count, int(expected))
                self.assertEqual(original.call_count, 1 if expected else 2)
                self.assertIs(engine.encoder, saturated.return_value if expected else original.return_value)

    def test_explicit_parameter_requires_boolean(self):
        for invalid in (0, 1, 'false'):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                cpu_engine.CpuEngine('/unused', 'unused', win_saturate=invalid)

    def test_worker_preserves_environment_and_request_contract(self):
        for value in ('1', '0', 'false', 'off'):
            env = {'TTS_CPU_MODEL_DIR': '/unused', 'AASC_TTS_MODEL_LICENSE': 'unused',
                   'TTS_CPU_WIN_SATURATE': value}
            with patch.dict(os.environ, env, clear=True), patch('cpu_worker.initialize_native_rate'), \
                    patch('cpu_worker.CpuEngine') as engine, patch('sys.stdout', io.StringIO()), \
                    patch('sys.stdin', io.TextIOWrapper(io.BytesIO(b''))):
                self.assertEqual(cpu_worker.main(), 0)
                engine.assert_called_once_with('/unused', 'unused', win_saturate=None)
                self.assertEqual(os.environ['TTS_CPU_WIN_SATURATE'], value)
                self.assertEqual(cpu_worker.validate_request({'id': 'x', 'chunks': [[2, 68, 1]]}),
                                 ([[2, 68, 1]], 0))


class EncoderGraphTest(unittest.TestCase):
    def test_other_signed_integer_nodes_and_output_selection(self):
        weights = numpy_helper.from_array(np.array([[122], [36]], np.int8), 'weights')
        node = helper.make_node('MatMulInteger', ['a', 'weights'], ['y'])
        graph = helper.make_graph([node], 'signed_matmul',
                                  [helper.make_tensor_value_info('a', TensorProto.UINT8, [None, 2])],
                                  [helper.make_tensor_value_info('y', TensorProto.INT32, [None, 1])], [weights])
        model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 12)], ir_version=8)
        encoder = WinSatEncoder(model.SerializeToString())
        np.testing.assert_array_equal(encoder.run(['y'], {'a': np.array([[239, 116]], np.uint8)})[0], [[32767]])


class WineEncoderReferenceTest(unittest.TestCase):
    def test_cached_wine_encoder_outputs(self):
        # 使用已有捕获，不调用 DLL、不读取授权；无缓存的开发机可跳过集成对照。
        cache = ROOT / '.cache'
        preferred = ['reference-smp6Os', 'reference-hC6VUF', 'reference-BZDjnw',
                     'reference-6d6Im3', 'reference-pYdN4D', 'reference-Mx9Wz8']
        candidates = [cache / name for name in preferred]
        if cache.is_dir():
            candidates.extend(cache / entry.name for entry in sorted(os.scandir(cache), key=lambda e: e.name)
                              if entry.name.startswith('reference-'))
        selected, seen = [], set()
        for directory in candidates:
            if directory in seen:
                continue
            seen.add(directory)
            if all((directory / name).is_file() for name in
                   ('model-001.bin', 's001-r001-i00.json', 's001-r001-i01.json',
                    's001-r001-o00.json', 's001-r001-o01.json')):
                selected.append(directory)
            if len(selected) >= 8:
                break
        if not selected:
            self.skipTest('没有完整的 Wine 编码器参考缓存')
        sessions, timings, largest, duration_diff = {}, [], 0.0, 0
        for directory in selected:
            with self.subTest(reference=directory.name):
                source = (directory / 'model-001.bin').read_bytes()
                digest = hashlib.sha256(source).digest()
                if digest not in sessions:
                    sessions[digest] = WinSatEncoder(source)
                inputs = cpu_engine.cpu.read_run(directory, 1, 1, 'i')
                expected = cpu_engine.cpu.read_run(directory, 1, 1, 'o')
                started = time.perf_counter()
                features, durations = sessions[digest].run(None, inputs)
                timings.append((time.perf_counter() - started) * 1000)
                self.assertEqual(features.shape, expected['decoder_inputs'].shape)
                error = float(np.max(np.abs(features - expected['decoder_inputs'])))
                largest = max(largest, error)
                duration_diff += int(np.count_nonzero(durations != expected['prediction_durations']))
                np.testing.assert_allclose(features, expected['decoder_inputs'], atol=1e-6, rtol=0)
                np.testing.assert_array_equal(durations, expected['prediction_durations'])
        print(f'Wine 编码器对照：{len(selected)} 个样本，最大绝对误差 {largest:.9g}，'
              f'时长差异 {duration_diff}，推理 {min(timings):.1f}～{max(timings):.1f} ms')


if __name__ == '__main__':
    unittest.main()
