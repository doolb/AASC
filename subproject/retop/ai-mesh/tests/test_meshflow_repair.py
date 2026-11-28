"""结构提取契约：闭合、顶点邻域、资源失败及无参考网格依赖。"""

from dataclasses import replace
import inspect
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
import torch

from meshcodec.meshflow_repair import (
    RepairOptions, audit_mesh, prediction_arrays, repair_geometry, _run_milp_limited,
)


def blocked_solver_worker(sender, *args):
    """模拟不返回的原生求解器，由父进程硬截止终止。"""
    time.sleep(30)


def tetrahedron():
    vertices = np.array([[1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]], dtype=float)
    normals = vertices / np.linalg.norm(vertices, axis=1, keepdims=True)
    scores = np.full((4, 4), 4.0)
    np.fill_diagonal(scores, 0)
    return vertices, normals, scores


class StructuredExtractionTests(unittest.TestCase):
    def setUp(self):
        self.options = RepairOptions(topology_mode="closed", time_limit=5)

    def test_clean_tetrahedron_is_unchanged(self):
        result = repair_geometry(*tetrahedron(), self.options)
        self.assertEqual(result["status"], "unchanged")
        self.assertEqual(result["after"]["triangles"], 4)
        self.assertNotIn("solver", result)

    def test_weak_missing_edge_can_be_recovered(self):
        vertices, normals, scores = tetrahedron()
        scores[0, 1] = scores[1, 0] = .53
        result = repair_geometry(vertices, normals, scores, self.options)
        self.assertEqual(result["status"], "repaired")
        self.assertEqual(result["before"]["triangles"], 2)
        self.assertEqual(result["after"]["triangles"], 4)
        self.assertEqual(result["added_faces"], 2)

    def test_extra_internal_triangle_is_removed(self):
        # 三角双锥图的三个赤道顶点形成内部假面；全部三边环会多提取此面。
        vertices = np.array([[1, 0, 0], [-.5, .866, 0], [-.5, -.866, 0], [0, 0, 1], [0, 0, -1]])
        scores = np.full((5, 5), 4.0)
        np.fill_diagonal(scores, 0)
        scores[3, 4] = scores[4, 3] = -8
        result = repair_geometry(vertices, vertices, scores, self.options)
        self.assertEqual(result["status"], "repaired")
        self.assertEqual(result["before"]["triangles"], 7)
        self.assertEqual(result["after"]["triangles"], 6)
        self.assertNotIn((0, 1, 2), {tuple(sorted(f)) for f in result["faces"]})

    def test_winding_is_fixed_without_connectivity_change(self):
        vertices, normals, scores = tetrahedron()
        normals[:] = [0, 0, 1]
        result = repair_geometry(vertices, normals, scores, self.options)
        self.assertEqual(result["status"], "repaired")
        self.assertGreater(result["before"]["winding_conflict_edges"], 0)
        self.assertEqual(result["after"]["winding_conflict_edges"], 0)
        self.assertEqual(result["added_faces"] + result["removed_faces"], 0)

    def test_open_mode_is_not_silently_filled(self):
        result = repair_geometry(*tetrahedron(), replace(self.options, topology_mode="open"))
        self.assertEqual(result["status"], "unsupported_mode")
        self.assertEqual(len(result["faces"]), 0)

    def test_pinched_vertex_fails_even_when_edges_are_manifold(self):
        v, n, s = tetrahedron()
        first = repair_geometry(v, n, s, self.options)["faces"]
        vertices = np.vstack([v, v[1:] * -1 + 2 * v[0]])
        second = np.array([0, 4, 5, 6])[first]
        report = audit_mesh(vertices, np.vstack([first, second]))
        self.assertEqual(report["nonmanifold_edges"], 0)
        self.assertEqual(report["invalid_vertex_links"], 1)
        self.assertFalse(report["closed_oriented_vertex_manifold"])

    def test_candidate_limit_is_explicit(self):
        result = repair_geometry(*tetrahedron(), replace(self.options, candidate_limit=1))
        self.assertEqual(result["status"], "candidate_limit")

    def test_infeasible_missing_candidates_cannot_pass_as_empty_mesh(self):
        v, n, s = tetrahedron()
        s[0, 1] = s[1, 0] = -8
        result = repair_geometry(v, n, s, self.options)
        self.assertEqual(result["status"], "no_feasible_solution")

    def test_timeout_without_solution_is_not_success(self):
        v, n, s = tetrahedron()
        s[0, 1] = s[1, 0] = .53
        with patch("meshcodec.meshflow_repair._run_milp_limited", return_value=SimpleNamespace(status=1, message="time limit", x=None)):
            result = repair_geometry(v, n, s, self.options)
        self.assertEqual(result["status"], "no_feasible_solution")
        self.assertFalse(result["solver"]["optimal"])

    def test_hard_deadline_terminates_unresponsive_worker(self):
        start = time.monotonic()
        with patch("meshcodec.meshflow_repair._milp_worker", blocked_solver_worker):
            result = _run_milp_limited(np.zeros(1), None, None, None, .01)
        self.assertEqual(result.status, 1)
        self.assertIsNone(result.x)
        self.assertLess(time.monotonic() - start, 20)

    def test_bad_solver_incumbent_is_independently_rejected(self):
        v, n, s = tetrahedron()
        s[0, 1] = s[1, 0] = .53
        with patch("meshcodec.meshflow_repair._run_milp_limited", return_value=SimpleNamespace(status=1, message="bad", x=np.zeros(14))):
            result = repair_geometry(v, n, s, self.options)
        self.assertEqual(result["status"], "no_feasible_solution")
        self.assertFalse(result["solver"]["independent_constraint_check"])

    def test_decoder_masks_and_scaling_match_manual_distance(self):
        pred = dict(mask=torch.tensor([[[1.], [-1.], [1.], [1.]]]),
                    verts=torch.zeros(1, 4, 3), verts_normal=torch.ones(1, 4, 3),
                    adjacency_emb=torch.tensor([[[0., 1.], [9., 9.], [4., 2.], [2., 4.]]]))
        options = replace(self.options, adjacency_rescale=2)
        vertices, normals, scores = prediction_arrays(pred, options)
        self.assertEqual(vertices.shape, (3, 3))
        self.assertAlmostEqual(scores[0, 1], 3.75)
        self.assertTrue(np.array_equal(scores, scores.T))

    def test_no_reference_argument_and_input_arrays_unchanged(self):
        self.assertEqual(list(inspect.signature(repair_geometry).parameters), ["vertices", "normals", "scores", "options"])
        arrays = tetrahedron()
        copies = [x.copy() for x in arrays]
        repair_geometry(*arrays, self.options)
        for original, saved in zip(arrays, copies):
            np.testing.assert_array_equal(original, saved)

    def test_nonfinite_input_is_rejected(self):
        v, n, s = tetrahedron()
        s[0, 1] = np.nan
        with self.assertRaises(ValueError):
            repair_geometry(v, n, s, self.options)

    def test_standalone_cli_without_reference_files_and_refuses_overwrite(self):
        # 在独立临时目录只放解码张量，确认命令不暗中寻找原网格。
        v, n, _ = tetrahedron()
        prediction = dict(mask=torch.ones(1, 4, 1), verts=torch.tensor(v)[None],
                          verts_normal=torch.tensor(n)[None],
                          adjacency_emb=torch.tensor(np.concatenate([v, np.zeros_like(v)], axis=1))[None])
        root = Path(__file__).resolve().parents[1]
        temporary_root = root / "outputs" / "structured-repair-tests"
        temporary_root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=temporary_root) as name:
            work = Path(name)
            torch.save(prediction, work / "decoded.pt")
            command = [sys.executable, str(root / "repair_meshflow.py"), "--input", str(work / "decoded.pt"),
                       "--output", str(work / "result"), "--topology", "closed"]
            run = subprocess.run(command, capture_output=True, text=True, timeout=30)
            self.assertEqual(run.returncode, 0, run.stderr)
            report = json.loads((work / "result/report.json").read_text())
            self.assertEqual(report["samples"][0]["status"], "unchanged")
            self.assertNotIn("evaluation", report["samples"][0])
            before = (work / "result/report.json").read_bytes()
            repeated = subprocess.run(command, capture_output=True, text=True, timeout=30)
            self.assertEqual(repeated.returncode, 2)
            self.assertEqual(before, (work / "result/report.json").read_bytes())


if __name__ == "__main__":
    unittest.main()
