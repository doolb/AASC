import pathlib
import sys
import unittest

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from cpu_engine import CpuEngine, frame_chunks, prepare_inputs


class CpuEngineTest(unittest.TestCase):
    def test_frame_chunks_reproduce_observed_boundaries(self):
        self.assertEqual(frame_chunks(33), [32, 1])
        self.assertEqual(frame_chunks(95), [64, 31])
        self.assertEqual(frame_chunks(177), [64, 64, 32, 17])
        self.assertEqual(frame_chunks(223), [64, 64, 64, 31])
        for length in range(1, 500):
            result = frame_chunks(length)
            self.assertEqual(sum(result), length)
            self.assertTrue(all(1 <= n <= 64 for n in result))
            self.assertTrue(all(n % 32 == 0 for n in result[:-1]))

    def test_input_validation_and_speed(self):
        result = prepare_inputs([2, 68, 1], [1, 0.5, 2])
        np.testing.assert_array_equal(result['inputs'], np.array([[2, 68, 1]], dtype=np.int32))
        np.testing.assert_array_equal(result['speed_ratios'], np.array([[1, 0.5, 2]], dtype=np.float32))
        for ids, speed in (([], None), ([192], None), ([-1], None), ([1.2], None),
                           ([1], [0]), ([1], [float('nan')]), ([1], [1, 2])):
            with self.subTest(ids=ids, speed=speed):
                with self.assertRaises(ValueError):
                    prepare_inputs(ids, speed)

    def test_reused_engine_does_not_keep_stream_state_between_requests(self):
        class Encoder:
            def run(self, _, inputs):
                return [np.ones((1, int(inputs['inputs'][0, 0]), 256), dtype=np.float32)]

        class Decoder:
            def reset(self):
                self.count = 0

            def run(self, inputs):
                width = inputs['decoder_inputs'].shape[1]
                self.count += width
                out = {'output_mels': np.full((1, width, 80), self.count, dtype=np.float32)}
                out.update({name + '_new': inputs[name] + 1 for name in ('h1', 'c1', 'h2', 'c2')})
                return out

        class Vocoder:
            def run(self, _, inputs):
                return [inputs['mel'][:, :1, :]]

        engine = CpuEngine.__new__(CpuEngine)
        engine.encoder, engine.decoder, engine.vocoder = Encoder(), Decoder(), Vocoder()
        first = engine.synthesize([33])
        other = engine.synthesize([95])
        repeated = engine.synthesize([33])
        self.assertEqual(first.size, 33)
        self.assertEqual(other.size, 95)
        np.testing.assert_array_equal(first, repeated)


if __name__ == '__main__':
    unittest.main()
