"""自由生成闭环验收：参考只用于评分，不参与生成或修补候选。"""

from collections import Counter
import json
import math
from pathlib import Path

import numpy as np
import torch

from .official_meshvae_adapter import OfficialMeshVAEAdapter, load_generation_latent, sha256


def score_geometry(vertices, faces, reference, expected_count, decoded_count, condition_count):
    """固定阈值同时检查数量、点集距离及面结构，不能靠删点或空网格通过。"""
    from scipy.spatial import cKDTree
    vertices, faces, reference = np.asarray(vertices), np.asarray(faces), np.asarray(reference)
    tolerance = max(2, math.ceil(expected_count * 0.1))
    finite = (vertices.ndim == 2 and vertices.shape[1] == 3 and len(vertices) > 0
              and np.isfinite(vertices).all() and reference.ndim == 2 and len(reference) > 0
              and np.isfinite(reference).all())
    triangles = (faces.ndim == 2 and faces.shape[1] == 3 and len(faces) > 0
                 and faces.dtype.kind in 'iu' and finite and faces.min() >= 0 and faces.max() < len(vertices))
    used, nonmanifold, winding_errors, duplicates, degenerate = 0, 0, 0, 0, 0
    chamfer = None
    if finite:
        chamfer = float((cKDTree(reference).query(vertices)[0].mean()
                         + cKDTree(vertices).query(reference)[0].mean()) / 2)
    if triangles:
        used = len(np.unique(faces))
        canonical = np.sort(faces, axis=1)
        duplicates = len(faces) - len(np.unique(canonical, axis=0))
        degenerate = int(np.any(np.diff(canonical, axis=1) == 0, axis=1).sum())
        edge_counts, directions = Counter(), Counter()
        for tri in faces:
            for a, b in zip(tri, np.roll(tri, -1)):
                edge = (min(int(a), int(b)), max(int(a), int(b)))
                edge_counts[edge] += 1
                directions[edge] += 1 if a < b else -1
        nonmanifold = sum(n > 2 for n in edge_counts.values())
        winding_errors = sum(n == 2 and directions[e] != 0 for e, n in edge_counts.items())
    checks = {'finite_vertices': bool(finite), 'nonempty_faces': bool(triangles),
              'count_matches_reference': abs(decoded_count - expected_count) <= tolerance,
              'text_count_matches_reference': abs(condition_count - expected_count) <= tolerance,
              'count_matches_condition': abs(decoded_count - condition_count) <= tolerance,
              'shape_error': chamfer is not None and chamfer <= 0.12,
              'used_vertices': decoded_count > 0 and used / decoded_count >= 0.9,
              'no_nonmanifold_edges': nonmanifold == 0, 'consistent_winding': winding_errors == 0,
              'no_duplicate_or_degenerate_faces': duplicates == 0 and degenerate == 0}
    return {'passed': all(checks.values()), 'checks': checks, 'chamfer': chamfer,
            'expected_vertices': expected_count, 'decoded_vertices': decoded_count,
            'condition_vertices': condition_count, 'mesh_vertices': len(vertices), 'faces': len(faces),
            'used_fraction': used / max(1, decoded_count), 'nonmanifold_edges': nonmanifold,
            'winding_errors': winding_errors, 'duplicate_faces': duplicates, 'degenerate_faces': degenerate,
            'thresholds': {'count_tolerance': tolerance, 'chamfer_max': 0.12, 'used_fraction_min': 0.9}}


def audit_generation(args):
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=False)

    def save(report):
        (output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2,
                                                       allow_nan=False) + '\n', encoding='utf-8')
        return report

    try:
        adapter = OfficialMeshVAEAdapter(args.repository, args.config, args.weights, args.device, args.seed)
        with np.load(args.latent, allow_pickle=False) as data:
            z = np.array(data['latent'], dtype=np.float32)
            metadata = json.loads(str(data['metadata'].item()))
        if metadata.get('format') != 'qwen-generated-full-latent-v2' or metadata.get('count_source') != 'text_prediction':
            raise ValueError('闭环门槛只接受v2纯文本自主数量生成，不接受显式真值数量')
        if (metadata.get('codec_id') != adapter.codec_id or z.shape != tuple(adapter.model.latent_shape)
                or not np.isfinite(z).all()):
            raise ValueError('生成latent的codec/形状/有限性错误')
        target, target_mask, info = load_generation_latent(args.target, adapter.codec_id)
        count = int(target_mask.sum())
        if not torch.equal(target_mask, torch.arange(len(target_mask)) < count):
            raise ValueError('目标mask不是连续前缀')
        report = {'passed': False, 'latent_sha256': sha256(args.latent), 'target_cache_id': info['cache_id'],
                  'metadata': metadata, 'reference_used_only_for_evaluation': True, 'repair_applied': False}
        with torch.no_grad():
            reference = adapter.model.decode(target.to(args.device)[None])
            refmask = reference['mask'][0, :, 0] > 0
            if not torch.equal(refmask.cpu(), target_mask):
                return save(dict(report, reason='原缓存解码mask未恢复，先修参考基线'))
            reference_vertices = reference['verts'][0, refmask].cpu().numpy()
            del reference
            pred = adapter.model.decode(torch.from_numpy(z).to(args.device)[None])
            np.savez_compressed(output / 'decoded.npz', **{k: v[0].float().cpu().numpy() for k, v in pred.items()})
            valid = pred['mask'][0, :, 0] > 0
            actual = int(valid.sum())
            report.update(expected_vertices=count, decoded_vertices=actual,
                          false_positive=int((valid.cpu() & ~target_mask).sum()),
                          false_negative=int((~valid.cpu() & target_mask).sum()))
            if not 1 <= actual <= 1024:
                return save(dict(report, reason='预测数量超出提取容量；未截断或覆盖mask'))
            adj = pred['adjacency_emb'][0, valid].float() / adapter.model.adjacency_emb_rescale
            distances = adapter.model.compute_spacetime_distances(adj, adj.shape[-1] // 2)
            edges = int(torch.triu(distances > float(adapter.model.tau), diagonal=1).sum())
            report['predicted_edges'] = edges
            if edges > 50000:
                return save(dict(report, reason='连接过密，未进入面提取'))
            # 官方返回的是张量Mesh；通过其无处理转换接口取得导出与统计对象。
            mesh = adapter.model.extract_mesh(pred, fill_holes=False)[0].to_trimesh()
            mesh.export(str(output / 'candidate.obj'))
            report.update(score_geometry(mesh.vertices, mesh.faces, reference_vertices, count, actual,
                                         metadata['condition_vertex_count']))
        return save(report)
    except Exception as error:
        save({'passed': False, 'error': str(error), 'type': type(error).__name__})
        raise
