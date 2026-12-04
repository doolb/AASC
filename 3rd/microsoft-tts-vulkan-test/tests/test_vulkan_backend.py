import json
import pathlib
import sys
import tempfile
import unittest

import numpy as np
import onnxruntime as ort

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from streaming_ops import StreamingConv
from vulkan_backend import SessionBackend


class VulkanBackendTest(unittest.TestCase):
    def test_streaming_conv_uses_injected_session_without_changing_output(self):
        created = []

        def factory(model, name):
            created.append(name)
            options = ort.SessionOptions()
            options.intra_op_num_threads = 1
            return ort.InferenceSession(model, sess_options=options, providers=['CPUExecutionProvider'])

        weights = np.array([[[1, 2, 3]]], dtype=np.float32)
        conv = StreamingConv(weights, pads=(1, 1), backend='onnxruntime',
                             session_factory=factory, session_name='decoder.conv.test')
        first = conv.run(np.array([[[1, 2, 3, 4]]], dtype=np.float32), 0)
        last = conv.run(np.array([[[5, 6]]], dtype=np.float32), 2)
        np.testing.assert_array_equal(np.concatenate((first, last), axis=2),
                                      np.array([[[8, 14, 20, 26, 32, 17]]], dtype=np.float32))
        self.assertEqual(created, ['decoder.conv.test'])

    def test_profile_counts_actual_events_and_cpu_fallback(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / 'profile.json'
            path.write_text(json.dumps([
                {'args': {'provider': 'WebGpuExecutionProvider', 'op_name': 'Conv'}},
                {'args': {'provider': 'CPUExecutionProvider', 'op_name': 'DynamicQuantizeLSTM'}},
                {'args': {'provider': 'CPUExecutionProvider', 'op_name': 'DynamicQuantizeLSTM'}},
                {'args': {'op_name': 'not_an_execution'}},
            ]), encoding='utf-8')

            class FakeSession:
                def end_profiling(self):
                    return str(path)

            backend = SessionBackend.__new__(SessionBackend)
            backend.sessions = [('decoder.lstm.0', FakeSession())]
            report = backend.finish()
            self.assertEqual(report['decoder']['providers'],
                             {'WebGpuExecutionProvider': 1, 'CPUExecutionProvider': 2})
            self.assertEqual(report['decoder']['cpu_operators'], {'DynamicQuantizeLSTM': 2})


if __name__ == '__main__':
    unittest.main()
