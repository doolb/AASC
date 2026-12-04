import io
import pathlib
import shutil
import sys
import unittest
import wave

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from cpu_worker import change_speed, validate_request, wav_bytes


class CpuWorkerTest(unittest.TestCase):
    def test_protocol_rejects_malformed_requests(self):
        for request in [None, {}, {'id': '1', 'chunks': []}, {'id': '1', 'chunks': [[True]]},
                        {'id': '1', 'chunks': [[192]]}, {'id': '1', 'chunks': [[1]], 'speed': True},
                        {'id': '1', 'chunks': [[1]], 'speed': 11},
                        {'id': '1', 'chunks': [[1] * 3000, [1] * 3000]}]:
            with self.subTest(request=str(request)[:50]), self.assertRaises(ValueError):
                validate_request(request)
        self.assertEqual(validate_request({'id': '1', 'chunks': [[2, 68, 1]], 'speed': -5}), ([[2, 68, 1]], -5))

    @unittest.skipUnless(shutil.which('ffmpeg'), '非零语速需要 FFmpeg')
    def test_speed_changes_duration_and_preserves_pitch(self):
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


if __name__ == '__main__':
    unittest.main()
