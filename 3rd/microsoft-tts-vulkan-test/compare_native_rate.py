"""仅离线对照相同原PCM和实际段界的Sonic结果；不启动Wine或模型。"""
import io
import json
from pathlib import Path
import sys
import wave

from native_rate import change_native_rate_segments, _make_wav


def main():
    requests = json.load(sys.stdin)
    if not isinstance(requests, list) or not 1 <= len(requests) <= 1000:
        raise ValueError('语速比较列表无效')
    result = []
    for index, request in enumerate(requests):
        base = Path(request['base']).read_bytes()
        target = Path(request['target']).read_bytes()
        if len(base) > 16 * 1024 * 1024 or len(target) > 16 * 1024 * 1024:
            raise ValueError('比较音频超限')
        with wave.open(io.BytesIO(base)) as reader:
            if reader.getparams()[:3] != (1, 2, 24000):
                raise ValueError('比较音频格式错误')
            frames = reader.getnframes()
            pcm = reader.readframes(frames)
        lengths = request['segments']
        if not isinstance(lengths, list) or not 1 <= len(lengths) <= 64 or any(type(n) is not int or n <= 0 for n in lengths) or sum(lengths) != frames:
            raise ValueError('原段界与音频长度不符')
        offset, segments = 0, []
        for length in lengths:
            segments.append(_make_wav(pcm[offset * 2:(offset + length) * 2]))
            offset += length
        actual = change_native_rate_segments(segments, request['speed'])
        result.append({'index': index, 'matched': actual == target, 'segments': len(lengths),
                       'actualBytes': len(actual), 'targetBytes': len(target)})
    print(json.dumps(result))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('原语速比较失败：参考格式、边界或Sonic不可用', file=sys.stderr)
        sys.exit(1)
