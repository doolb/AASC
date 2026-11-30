"""配对预检的真实几何测试；不以模拟工具输出替代原生工具验证。"""
import importlib
import tempfile
import unittest
from pathlib import Path

import numpy as np


class PairAuditTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def api(self):
        self.assertIsNotNone(importlib.util.find_spec('local_train.audit_pairs'),
                             '配对审计模块尚未实现')
        return importlib.import_module('local_train.audit_pairs')

    def obj(self, text, name='模型.obj'):
        path = self.root / name
        path.write_text(text, encoding='utf-8-sig')
        return path

    def test_preserves_quad_and_negative_indices(self):
        api = self.api()
        path = self.obj('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf -4 -3 -2 -1\n')
        mesh = api.load_obj(path)
        self.assertEqual(mesh.faces, [[0, 1, 2, 3]])
        report = api.audit_mesh(mesh)
        self.assertEqual(report['quads'], 1)
        self.assertEqual(report['triangles'], 0)
        self.assertEqual(report['boundary_edges'], 4)

    def test_rejects_nonfinite_invalid_and_empty_input(self):
        api = self.api()
        for text in ['v nan 0 0\nf 1 1 1', 'v 0 0 0\nf 1 2 0', '',
                     'v 0 0 0\nv 1 0 0\nv 0 1 0\nf -4 -2 -1']:
            with self.subTest(text=text), self.assertRaises(ValueError):
                api.load_obj(self.obj(text))

    def test_detects_nonmanifold_and_degenerate_faces(self):
        api = self.api()
        path = self.obj('v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 -1 0\nv 0 0 1\n'
                        'f 1 2 3\nf 2 1 4\nf 1 2 5\nf 3 3 4\n')
        report = api.audit_mesh(api.load_obj(path))
        self.assertGreater(report['nonmanifold_edges'], 0)
        self.assertGreater(report['repeated_vertex_faces'], 0)
        self.assertFalse(report['label_topology_eligible'])

    def test_detects_quad_bowtie(self):
        api = self.api()
        path = self.obj('v 0 0 0\nv 1 1 0\nv 0 1 0\nv 1 0 0\nf 1 2 3 4\n')
        self.assertGreater(api.audit_mesh(api.load_obj(path))['invalid_polygon_faces'], 0)

    def test_non_utf8_object_name_does_not_change_geometry(self):
        api = self.api()
        path = self.root / 'gbk.obj'
        path.write_bytes('o 人物\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3'.encode('gbk'))
        self.assertEqual(api.load_obj(path).faces, [[0, 1, 2]])

    def test_missing_source_path_is_rejected(self):
        api = self.api()
        with self.assertRaises((ValueError, OSError)):
            api.validate_pairs([{'asset_id': 'one', 'split': 'train', 'high': '', 'low': ''}], self.root)

    def test_shared_vertex_fans_and_reversed_duplicate_faces_are_rejected(self):
        api = self.api()
        vertices = np.array([[0., 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
                             [-1, 0, 0], [-1, -1, 0], [0, -1, 0]])
        pinch = api.audit_mesh(api.Mesh(vertices, [[0, 1, 2, 3], [0, 4, 5, 6]]))
        self.assertGreater(pinch.get('nonmanifold_vertices', 0), 0)
        self.assertFalse(pinch['label_topology_eligible'])
        repeated = api.audit_mesh(api.Mesh(vertices[:4], [[0, 1, 2, 3], [3, 2, 1, 0]]))
        self.assertEqual(repeated.get('duplicate_faces', 0), 1)
        self.assertFalse(repeated['label_topology_eligible'])

    def test_quad_validity_is_translation_invariant(self):
        api = self.api()
        points = np.array([[0., 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]])
        self.assertEqual(api.polygon_triangles(points), api.polygon_triangles(points+1e8))

    def test_rejects_asset_and_source_split_leakage(self):
        api = self.api()
        a = self.obj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3', 'a.obj')
        b = self.obj(a.read_text(encoding='utf-8-sig'), 'b.obj')
        items = [{'asset_id': 'one', 'split': 'train', 'high': str(a), 'low': str(b)},
                 {'asset_id': 'one', 'split': 'val', 'high': str(b), 'low': str(a)}]
        with self.assertRaises(ValueError):
            api.validate_pairs(items, self.root)
        items[1]['asset_id'] = 'renamed'
        with self.assertRaises(ValueError):
            api.validate_pairs(items, self.root)


class PairPreparationTests(unittest.TestCase):
    def api(self):
        self.assertIsNotNone(importlib.util.find_spec('local_train.prepare_pairs'),
                             '配准准备模块尚未实现')
        return importlib.import_module('local_train.prepare_pairs')

    def test_registration_recovers_similarity_without_anisotropic_scale(self):
        api = self.api()
        rng = np.random.default_rng(14)
        target = rng.normal(size=(1000, 3)) * [0.4, 1.1, 0.2]
        angle = 0.13
        rot = np.array([[np.cos(angle), -np.sin(angle), 0],
                        [np.sin(angle), np.cos(angle), 0], [0, 0, 1]])
        source = (target @ rot.T) * 23 + [10, -8, 4]
        matrix, info = api.register_pair(source, target, iterations=100, trim=1.0)
        recovered = api.transform_points(source, matrix)
        self.assertLess(np.sqrt(np.mean((recovered - target) ** 2)), 0.01)
        scales = np.linalg.svd(matrix[:3, :3], compute_uv=False)
        np.testing.assert_allclose(scales, [scales[0]] * 3, rtol=1e-10)
        self.assertGreater(np.linalg.det(matrix[:3, :3]), 0)

    def test_lost_component_prevents_candidate_acceptance(self):
        api = self.api()
        result = api.assess_candidate({'components': [1, 2], 'label_topology_eligible': False},
                                      {'components': [1], 'label_topology_eligible': True},
                                      {'low_to_candidate': {'coverage': 0.7}})
        self.assertIn('component_count_changed', result['blockers'])
        self.assertIn('incomplete_surface_coverage', result['blockers'])
        self.assertFalse(result['training_ready'])

    def test_good_geometry_still_requires_human_review(self):
        api = self.api()
        result = api.assess_candidate({'components': [1]},
                                      {'components': [1], 'label_topology_eligible': True},
                                      {'low_to_candidate': {'coverage': 1.0},
                                       'candidate_to_low': {'coverage': 1.0},
                                       'component_coverage': {'complete': True}})
        self.assertEqual(result['status'], 'needs_review')
        self.assertFalse(result['training_ready'])

    def test_existing_output_is_refused(self):
        api = self.api()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            (path / 'sentinel').write_text('keep')
            with self.assertRaises(FileExistsError):
                api.create_output(path)
            self.assertEqual((path / 'sentinel').read_text(), 'keep')

    def test_distance_measures_surface_not_nearest_vertex(self):
        api = self.api()
        from local_train.audit_pairs import Mesh
        target = api.as_surface(Mesh(np.array([[0., 0, 0], [1, 0, 0], [0, 1, 0]]), [[0, 1, 2]]))
        metrics = api.surface_metrics(np.array([[0.25, 0.25, 0.1]]), target, 1)
        self.assertAlmostEqual(metrics['p95'], 0.1, places=10)

    def test_registration_rejects_zero_scale_and_invalid_options(self):
        api = self.api()
        for iterations, trim in [(0, 0.9), (10, 0.1)]:
            with self.assertRaises(ValueError):
                api.register_pair(np.zeros((8, 3)), np.ones((8, 3)), iterations, trim)
        with self.assertRaises(ValueError):
            api.register_pair(np.zeros((8, 3)), np.ones((8, 3)))

    def test_small_component_displacement_cannot_hide_in_global_sampling(self):
        api = self.api()
        from local_train.audit_pairs import Mesh
        quad = np.array([[0., 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]])
        source = Mesh(np.vstack([quad, quad*0.001+[2, 0, 0]]), [[0, 1, 2, 3], [4, 5, 6, 7]])
        candidate = Mesh(np.vstack([quad, quad*0.001+[5, 0, 0]]), source.faces)
        self.assertTrue(hasattr(api, 'component_coverage'), '缺少逐组件覆盖检查')
        result = api.component_coverage(source, candidate, 2.3)
        self.assertFalse(result['complete'])

    def test_reverse_coverage_also_blocks_candidate(self):
        api = self.api()
        result = api.assess_candidate({'components': [1]},
                    {'components': [1], 'label_topology_eligible': True},
                    {'low_to_candidate': {'coverage': 1}, 'candidate_to_low': {'coverage': 0.3},
                     'component_coverage': {'complete': True}})
        self.assertIn('incomplete_surface_coverage', result['blockers'])

    def test_invalid_candidate_is_reported_without_aborting_review(self):
        api = self.api()
        self.assertTrue(hasattr(api, 'read_candidate'), '缺少候选异常边界')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'empty.obj'; path.write_text('# no geometry')
            mesh, report = api.read_candidate(path)
            self.assertIsNone(mesh)
            self.assertEqual(report['status'], 'rejected')

    def test_icp_error_describes_returned_transform(self):
        api = self.api()
        from scipy.spatial import cKDTree
        target = np.random.default_rng(12).normal(size=(100, 3))
        source = target + np.random.default_rng(14).normal(size=(100, 3))*0.1
        matrix, info = api.register_pair(source, target, iterations=1, trim=1)
        errors = cKDTree(target).query(api.transform_points(source, matrix))[0]
        self.assertAlmostEqual(info.get('final_trimmed_sample_rms', -1), np.sqrt(np.mean(errors**2)))
        self.assertEqual(info['stop_reason'], 'iteration_limit')

    def test_exact_duplicate_cleanup_preserves_original_and_unique_faces(self):
        api = self.api()
        from local_train.audit_pairs import Mesh
        vertices = np.array([[0., 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]])
        original = Mesh(vertices, [[0, 1, 2, 3], [2, 1, 0, 3]])
        self.assertTrue(hasattr(api, 'deduplicate_faces'), '缺少显式重复面副本处理')
        cleaned, report = api.deduplicate_faces(original)
        self.assertEqual(cleaned.faces, [[0, 1, 2, 3]])
        self.assertEqual(len(original.faces), 2)
        np.testing.assert_array_equal(cleaned.vertices, original.vertices)
        self.assertEqual(report['removed_face_indices'], [1])


if __name__ == '__main__':
    unittest.main()
