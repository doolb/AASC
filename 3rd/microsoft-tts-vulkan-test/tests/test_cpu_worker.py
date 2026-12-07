import io
import pathlib
import sys
import unittest
import wave
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import cpu_worker
from cpu_worker import change_speed, validate_request, wav_bytes, synthesize_request
from native_rate import _load_sonic, change_native_rate_segments


class CpuWorkerTest(unittest.TestCase):
    def test_missing_rate_dependency_never_reports_ready_or_initializes_models(self):
        output = io.StringIO()
        with patch('cpu_worker.initialize_native_rate', side_effect=RuntimeError('private diagnostic')), \
                patch('cpu_worker.CpuEngine') as engine, patch('sys.stdout', output):
            self.assertEqual(cpu_worker.main(), 1)
            engine.assert_not_called()
        result = output.getvalue()
        self.assertIn('"type":"fatal"', result)
        self.assertNotIn('ready', result)
        self.assertNotIn('private', result)

    def test_protocol_rejects_malformed_requests(self):
        for request in [None, {}, {'id': '1', 'chunks': []}, {'id': '1', 'chunks': [[True]]},
                        {'id': '1', 'chunks': [[192]]}, {'id': '1', 'chunks': [[1]], 'speed': True},
                        {'id': '1', 'chunks': [[1]], 'speed': 11},
                        {'id': '1', 'chunks': [[1] * 4097]},
                        {'id': '1', 'chunks': [[1] * 4096] * 5},
                        {'id': '1', 'chunks': [[1]] * 257}]:
            with self.subTest(request=str(request)[:50]), self.assertRaises(ValueError):
                validate_request(request)
        self.assertEqual(validate_request({'id': '1', 'chunks': [[2, 68, 1]], 'speed': -5}), ([[2, 68, 1]], -5))
        self.assertEqual(len(validate_request({'id': '2', 'chunks': [[1] * 3000, [1] * 3000], 'speed': 0})[0]), 2)
        self.assertEqual(len(validate_request({'id': '3', 'chunks': [[1]] * 128, 'speed': 0})[0]), 128)

    def test_speed_changes_duration_and_preserves_pitch(self):
        try:
            _load_sonic()
        except RuntimeError:
            self.skipTest('非零语速需要系统Sonic')
        samples = (np.sin(np.arange(24000) * (2 * np.pi * 440 / 24000)) * 0.3).astype(np.float32)
        original = wav_bytes(samples)
        self.assertEqual(change_speed(original, 0), original)
        for speed, expected_duration in [(-10, 3), (-5, 2), (5, 2 / 3), (10, 0.5)]:
            with self.subTest(speed=speed):
                audio = change_speed(original, speed)
                with wave.open(io.BytesIO(audio)) as stream:
                    self.assertEqual(stream.getframerate(), 24000)
                    pcm = np.frombuffer(stream.readframes(stream.getnframes()), dtype='<i2')
                self.assertAlmostEqual(len(pcm) / 24000, expected_duration, delta=0.12)
                spectrum = np.abs(np.fft.rfft(pcm.astype(np.float32)))
                frequency = np.argmax(spectrum) * 24000 / len(pcm)
                self.assertAlmostEqual(frequency, 440, delta=10)

    def test_request_applies_rate_to_independent_segments_before_join(self):
        try:
            _load_sonic()
        except RuntimeError:
            self.skipTest('非零语速需要系统Sonic')
        segments = [(np.sin(np.arange(6000) * (2 * np.pi * hz / 24000)) * 0.3).astype(np.float32)
                    for hz in (440, 880)]

        class Engine:
            def synthesize(self, chunk):
                return segments[chunk[0]]

        inputs = [wav_bytes(segment) for segment in segments]
        for speed in (-10, -6, 0, 1, 10):
            with self.subTest(speed=speed):
                result = synthesize_request(Engine(), [[0], [1]], speed)
                self.assertEqual(result, change_native_rate_segments(inputs, speed))
                self.assertEqual(int.from_bytes(result[16:20], 'little'), 18)
        self.assertNotEqual(synthesize_request(Engine(), [[0], [1]], -6),
                            change_speed(wav_bytes(np.concatenate(segments)), -6))


if __name__ == '__main__':
    unittest.main()
