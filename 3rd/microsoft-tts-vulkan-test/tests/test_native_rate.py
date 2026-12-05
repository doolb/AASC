"""原语速研究模块的格式、失败路径和 Sonic 基本行为测试。"""
import io
import math
import struct
import sys
import unittest
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from native_rate import change_native_rate, change_native_rate_segments, _load_sonic


def make_wav(rate=24000, channels=1):
    output = io.BytesIO()
    with wave.open(output, 'wb') as writer:
        writer.setparams((channels, 2, rate, 0, 'NONE', 'not compressed'))
        writer.writeframes(b''.join(struct.pack('<h', int(9000 * math.sin(i * 0.1))) * channels for i in range(6000)))
    return output.getvalue()


class NativeRateTest(unittest.TestCase):
    def test_validation_and_zero_speed_does_not_require_library(self):
        audio = make_wav()
        with patch('native_rate._load_sonic', side_effect=RuntimeError('缺少库')):
            self.assertEqual(change_native_rate(audio, 0), audio)
            with self.assertRaises(RuntimeError):
                change_native_rate(audio, 1)
        for value in (-11, 11, True, 0.5, '0'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                change_native_rate(audio, value)
        for invalid in (b'bad', audio[:-4], make_wav(rate=16000), make_wav(channels=2)):
            with self.subTest(length=len(invalid)), self.assertRaises(ValueError):
                change_native_rate(invalid, 1)

    def test_sonic_changes_duration_and_is_deterministic(self):
        try:
            _load_sonic()
        except RuntimeError:
            self.skipTest('系统未提供 Sonic 动态库')
        audio = make_wav()
        for speed in (-10, -6, 5, 10):
            with self.subTest(speed=speed):
                result = change_native_rate(audio, speed)
                self.assertEqual(change_native_rate(audio, speed), result)
                with wave.open(io.BytesIO(result), 'rb') as reader:
                    self.assertEqual((reader.getframerate(), reader.getnchannels(), reader.getsampwidth()), (24000, 1, 2))
                    frames = reader.getnframes()
                self.assertGreater(frames, 6000) if speed < 0 else self.assertLess(frames, 6000)

    def test_parallel_streams_match_serial_results(self):
        try:
            _load_sonic()
        except RuntimeError:
            self.skipTest('系统未提供 Sonic 动态库')
        audio = make_wav()
        speeds = [-10, -6, 5, 10] * 4
        expected = {speed: change_native_rate(audio, speed) for speed in set(speeds)}
        with ThreadPoolExecutor(max_workers=4) as pool:
            actual = list(pool.map(lambda speed: change_native_rate(audio, speed), speeds))
        self.assertEqual(actual, [expected[speed] for speed in speeds])

    def test_segments_keep_independent_stream_boundaries(self):
        try:
            _load_sonic()
        except RuntimeError:
            self.skipTest('系统未提供 Sonic 动态库')
        audio = make_wav()
        parts = [change_native_rate(audio, -6), change_native_rate(audio, -6)]
        with wave.open(io.BytesIO(change_native_rate_segments([audio, audio], -6))) as reader:
            actual = reader.readframes(reader.getnframes())
        expected = []
        for part in parts:
            with wave.open(io.BytesIO(part)) as reader:
                expected.append(reader.readframes(reader.getnframes()))
        self.assertEqual(actual, b''.join(expected))
        for segments in ([], [audio] * 65, [audio, b'bad']):
            with self.assertRaises(ValueError):
                change_native_rate_segments(segments, -6)
