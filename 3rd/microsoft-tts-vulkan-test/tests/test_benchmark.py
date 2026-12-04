import json
import pathlib
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from benchmark import compare_outputs, load_inputs


class BenchmarkTest(unittest.TestCase):
    def test_real_input_format_and_truncation(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp)
            (path / "inputs.json").write_text(json.dumps({"width": 2, "inputs": "a.raw", "speed_ratios": "b.raw"}))
            np.array([1, 2], dtype="<i4").tofile(path / "a.raw")
            np.array([1, 1], dtype="<f4").tofile(path / "b.raw")
            data = load_inputs(path)
            self.assertEqual(data["inputs"].shape, (1, 2))
            np.array([1], dtype="<i4").tofile(path / "a.raw")
            with self.assertRaisesRegex(ValueError, "长度不匹配"):
                load_inputs(path)

    def test_input_rejects_path_escape(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp)
            (path / "inputs.json").write_text(json.dumps({"width": 2, "inputs": "../a.raw", "speed_ratios": "b.raw"}))
            with self.assertRaisesRegex(ValueError, "输入文件名无效"):
                load_inputs(path)

    def test_comparison_rejects_nonfinite_and_mismatch(self):
        self.assertEqual(compare_outputs([np.array([1.0])], [np.array([1.0])])[0]["max_abs_diff"], 0)
        with self.assertRaisesRegex(ValueError, "形状不一致"):
            compare_outputs([np.ones(2)], [np.ones(3)])
        with self.assertRaisesRegex(ValueError, "非有限值"):
            compare_outputs([np.array([np.nan])], [np.array([np.nan])])
        with self.assertRaisesRegex(ValueError, "超过误差容差"):
            compare_outputs([np.array([1.0])], [np.array([1.1])])


if __name__ == "__main__":
    unittest.main()
