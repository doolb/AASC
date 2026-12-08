"""显式静音、协议与真实 Wine SSML 音频回归；参考只提供测试模型和验收 WAV。"""
import io
import json
from pathlib import Path
import subprocess
import sys
import unittest
import wave
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from cpu_engine import CpuEngine, insert_silences
from cpu_worker import validate_request, synthesize_request, wav_bytes
from native_rate import change_native_rate_segments, segment_rate_values


def pcm(audio):
    with wave.open(io.BytesIO(audio)) as reader:
        return np.frombuffer(reader.readframes(reader.getnframes()), dtype='<i2')


class SsmlAudioTest(unittest.TestCase):
    def test_frame_boundaries_sorting_and_repeated_position(self):
        samples = np.ones(1800, dtype=np.float32)
        events = [{'phoneIndex': 2, 'durationMs': 1}, {'phoneIndex': 0, 'durationMs': .5},
                  {'phoneIndex': 0, 'durationMs': 1}]
        result = insert_silences(samples, [[1, 2, 3]], events, 3)
        self.assertEqual(result.dtype, np.float32)
        np.testing.assert_array_equal(result, np.r_[samples[:300], np.zeros(36), samples[300:], np.zeros(24)])
        np.testing.assert_array_equal(insert_silences(samples, None, [], 3), samples)
        for durations in (None, [[1, 2]], [[1, -1, 6]], [[1, 2, 3.5]], [[1, 2, 4]], [[1, float('nan'), 3]]):
            with self.subTest(durations=durations), self.assertRaises(ValueError):
                insert_silences(samples, durations, events, 3)

    def test_ssml_pcm_truncation_and_edge_mute_unified(self):
        samples = np.full(1200, 1.9 / 32767, dtype=np.float32)
        plain, ssml = pcm(wav_bytes(samples)), pcm(wav_bytes(samples, ssml=True))
        expected = np.r_[np.zeros(300), np.ones(600), np.zeros(300)]
        np.testing.assert_array_equal(plain, expected)
        np.testing.assert_array_equal(ssml, expected)
        # 合并倍率必须只做一次 float32 转换，不能把段倍率再量化成整数档。
        with patch('native_rate._change_rate_ratio', side_effect=lambda audio, ratio: audio) as change:
            audio = wav_bytes(samples)
            change_native_rate_segments([audio, audio], 2, [1, 1.2])
            self.assertEqual([call.args[1] for call in change.call_args_list],
                             [np.float32(1.2000000476837158).item(), np.float32(1.2000000476837158 * 1.2).item()])

    def test_protocol_rejects_invalid_metadata(self):
        request = {'id': 'ssml', 'chunks': [[1, 2]], 'speed': 0}
        for field, values in {
            'silences': [[], [None], [[{'phoneIndex': True, 'durationMs': 0}]],
                         [[{'phoneIndex': 2, 'durationMs': 1}]], [[{'phoneIndex': 0, 'durationMs': -1}]],
                         [[{'phoneIndex': 0, 'durationMs': float('nan')}]], [[{'phoneIndex': 0, 'durationMs': True}]]],
            'segmentRates': [[], [True], [0], [.01], [11], [float('inf')], ['1.2']]
        }.items():
            for value in values:
                with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                    validate_request({**request, field: value})
        self.assertEqual(validate_request({**request, 'silences': [[]], 'segmentRates': [1.2]}), ([[1, 2]], 0))
        with self.assertRaises(ValueError):
            segment_rate_values(10, [10], 1)

    def test_segment_rates_and_unity_bypass(self):
        audio = wav_bytes(np.sin(np.arange(6000) * .1).astype(np.float32) * .3)
        with patch('native_rate._load_sonic', side_effect=AssertionError('单位语速不应调用 Sonic')):
            self.assertEqual(pcm(change_native_rate_segments([audio], 0, [1])).tobytes(), pcm(audio).tobytes())
        joined = pcm(change_native_rate_segments([audio, audio], 0, [1, 1.2]))
        self.assertEqual(len(joined), 6000 + len(pcm(change_native_rate_segments([audio], 0, [1.2]))))
        np.testing.assert_array_equal(joined[:6000], pcm(audio))

    def test_real_wine_eight_ssml_wavs(self):
        manifest = ROOT / '.cache/ssml-refs-manifest.json'
        if not manifest.exists():
            self.skipTest('本地未安装 Wine SSML 参考')
        rows = json.loads(manifest.read_text())
        script = """
import fs from 'node:fs';
import {loadNativeSsmlRequestEncoder} from './native_ssml_request_encoder.mjs';
const encoder=loadNativeSsmlRequestEncoder('../tts-server/models/extracted');
const rows=JSON.parse(fs.readFileSync('.cache/ssml-refs-manifest.json','utf8'));
console.log(JSON.stringify(rows.map(row=>{const {segments}=encoder.prepare(row.ssml);return {
 chunks:segments.map(s=>s.ids),silences:segments.map(s=>s.silences),segmentRates:segments.map(s=>s.rateRatio)};})));
"""
        plans = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', script], cwd=ROOT, timeout=120))
        directory = Path(rows[0]['directory'])
        models = [(directory / f'model-{index:03}.bin').read_bytes() for index in range(1, 4)]
        # 只替换授权解包入口；编码器、流式解码器、声码器均执行当前正式 CPU 代码。
        with patch('cpu_engine.load_model', side_effect=models):
            engine = CpuEngine('/unused', 'test-model-source', win_saturate=True)
        report = []
        for row, plan in zip(rows, plans):
            with self.subTest(name=row['name']):
                validate_request({'id': row['name'], **plan})
                actual_wav = synthesize_request(engine, plan['chunks'], 0, plan['silences'], plan['segmentRates'])
                actual = pcm(actual_wav)
                expected = pcm((Path(row['directory']) / 'reference.wav').read_bytes())
                delta = len(actual) - len(expected)
                correlation = float(np.corrcoef(actual.astype(float), expected.astype(float))[0, 1]) if delta == 0 else None
                report.append({'name': row['name'], 'samples': len(actual), 'wineSamples': len(expected), 'delta': delta, 'correlation': correlation})
                self.assertEqual(delta, 0)
                self.assertGreater(correlation, .99)
        (ROOT / '.cache/ssml-audio-results.json').write_text(json.dumps(report, indent=2) + '\n')
        print(json.dumps({'wineSsmlAudio': report}), flush=True)
