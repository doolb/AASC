#!/usr/bin/env python3
"""通过 stdin/stdout 管道验收原生 Worker；不启动 HTTP，不向 Worker 传授权。"""
import base64
import io
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import time
import wave
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT.parent / 'tts-server/models/onnx-cpu'
sys.path.insert(0, str(ROOT))
from cpu_engine import CpuEngine
from cpu_worker import synthesize_request


def pcm(audio):
    with wave.open(io.BytesIO(audio)) as reader:
        assert (reader.getnchannels(), reader.getsampwidth(), reader.getframerate()) == (1, 2, 24000)
        return np.frombuffer(reader.readframes(reader.getnframes()), dtype='<i2')


def main():
    rows = json.loads((ROOT / '.cache/ssml-refs-manifest.json').read_text())
    script = """
import fs from 'node:fs';
import {loadNativeSsmlRequestEncoder} from './native_ssml_request_encoder.mjs';
const encoder=loadNativeSsmlRequestEncoder('../tts-server/models/extracted');
const rows=JSON.parse(fs.readFileSync('.cache/ssml-refs-manifest.json','utf8'));
console.log(JSON.stringify(rows.map(row=>{const {segments}=encoder.prepare(row.ssml);return {
 id:row.name,speed:0,chunks:segments.map(s=>s.ids),silences:segments.map(s=>s.silences),segmentRates:segments.map(s=>s.rateRatio)};})));
"""
    plans = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', script], cwd=ROOT, timeout=120))
    results = []
    model_dir = Path(rows[0]['directory'])
    models = [(model_dir / f'model-{i:03}.bin').read_bytes() for i in range(1, 4)]
    for mode in ('1', '0'):
        env = {k: v for k, v in os.environ.items() if k != 'AASC_TTS_MODEL_LICENSE'}
        env.update(TTS_CPU_BUNDLE_DIR=str(BUNDLE), TTS_CPU_WIN_SATURATE=mode)
        start = time.perf_counter()
        process = subprocess.Popen([str(BUNDLE / 'native_cpu_worker')], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL, env=env)
        try:
            assert json.loads(process.stdout.readline()) == {'type': 'ready'}
            report = {'winSaturate': mode == '1', 'startupMs': (time.perf_counter() - start) * 1000, 'wine': []}
            # Python 仅作为离线测试 oracle；被测原生子进程不继承授权，也不启动解释器。
            with patch('cpu_engine.load_model', side_effect=models):
                oracle = CpuEngine('/unused', 'unused-test-source', win_saturate=mode == '1')
            for row, plan in zip(rows, plans):
                start = time.perf_counter()
                process.stdin.write(json.dumps(plan, separators=(',', ':')).encode() + b'\n')
                process.stdin.flush()
                response = json.loads(process.stdout.readline())
                elapsed = (time.perf_counter() - start) * 1000
                assert response.get('id') == plan['id'] and 'audio' in response, response
                actual = pcm(base64.b64decode(response['audio']))
                expected = pcm((Path(row['directory']) / 'reference.wav').read_bytes())
                n = min(len(actual), len(expected))
                corr = float(np.corrcoef(actual[:n].astype(float), expected[:n].astype(float))[0, 1])
                result = {'name': row['name'], 'samples': len(actual), 'wineSamples': len(expected),
                          'sampleDelta': len(actual) - len(expected), 'correlation': corr, 'synthesisMs': elapsed}
                baseline = synthesize_request(oracle, plan['chunks'], plan['speed'], plan['silences'], plan['segmentRates'])
                result['pythonByteExact'] = baseline == base64.b64decode(response['audio'])
                assert result['pythonByteExact'], row['name']
                if len(actual) == len(expected):
                    diff = actual.astype(np.int32) - expected.astype(np.int32)
                    result.update(pcmDifferentSamples=int(np.count_nonzero(diff)), pcmMaxAbsError=int(np.abs(diff).max()))
                report['wine'].append(result)
                print(json.dumps({'winSaturate': mode, **result}), flush=True)
            warm = []
            for _ in range(3):
                start = time.perf_counter()
                process.stdin.write(json.dumps(plans[4]).encode() + b'\n'); process.stdin.flush()
                assert 'audio' in json.loads(process.stdout.readline())
                warm.append((time.perf_counter() - start) * 1000)
            report['warmSynthesisMs'] = warm
            report['warmMedianMs'] = statistics.median(warm)
            results.append(report)
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill(); process.wait()
            process.stdout.close()
    files = [p for p in BUNDLE.iterdir() if p.is_file()]
    summary = {'bundle': {'files': len(files), 'bytes': sum(p.stat().st_size for p in files)}, 'modes': results,
               'sampleDeltaMeaning': '输出与 Wine 的采样数之差；PCM 数值差异另列，不声称逐样本位相同'}
    target = ROOT / '.cache/native-cpu-results.json'
    target.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(summary, ensure_ascii=False), flush=True)
    # 原始 ORT 模式用于消融对比；仅 Windows 饱和兼容模式要求达到 Wine 验收线。
    assert all(r['sampleDelta'] == 0 and r['correlation'] >= .998 for r in results[0]['wine'])


if __name__ == '__main__':
    main()
