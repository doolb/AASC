"""只读审计高低模配对；原生多边形统计不经过隐式三角化或焊接。"""
import argparse
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path

import numpy as np


@dataclass
class Mesh:
    vertices: np.ndarray
    faces: list


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def write_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2,
                                    allow_nan=False) + '\n', encoding='utf-8')


def load_obj(path):
    """仅解释几何位置索引；负索引按该行已读顶点数解析，最终检查正索引。"""
    vertices, faces = [], []
    # 某些OBJ把对象名写成GBK；非几何元数据可忽略，位置与索引仍须严格转数值。
    with Path(path).open(encoding='utf-8-sig', errors='replace') as stream:
        for number, line in enumerate(stream, 1):
            tokens = line.split('#', 1)[0].split()
            if not tokens:
                continue
            try:
                if tokens[0] == 'v':
                    if len(tokens) < 4:
                        raise ValueError('顶点坐标不足')
                    vertices.append([float(x) for x in tokens[1:4]])
                if tokens[0] == 'f':
                    indices = [int(x.split('/')[0]) for x in tokens[1:]]
                    if len(indices) < 3 or 0 in indices:
                        raise ValueError('面角不足或零索引')
                    if any(x < -len(vertices) for x in indices):
                        raise ValueError('负索引越界')
                    faces.append([x - 1 if x > 0 else len(vertices) + x for x in indices])
            except (ValueError, IndexError) as exc:
                raise ValueError(f'{path}:{number}: {exc}') from exc
    points = np.asarray(vertices, dtype=np.float64)
    if not vertices or not faces or not np.isfinite(points).all():
        raise ValueError('网格为空或坐标不是有限数')
    if any(min(face) < 0 or max(face) >= len(points) for face in faces):
        raise ValueError('面的位置索引越界')
    return Mesh(points, faces)


def polygon_triangles(points):
    """三角/四边形选择有效对角线；拒绝交叉、零面积和其他未支持多边形。"""
    points = np.asarray(points) - points[0]
    n = len(points)
    extent = np.linalg.norm(np.ptp(points, axis=0))
    eps = max(extent ** 2 * 1e-12, 1e-30)
    if n == 3:
        return [(0, 1, 2)] if np.linalg.norm(np.cross(points[1]-points[0], points[2]-points[0])) > eps else []
    if n != 4:
        return []
    normal = np.cross(points, np.roll(points, -1, axis=0)).sum(axis=0)
    if np.linalg.norm(normal) <= eps:
        return []
    # 投影后要求两个三角形与原多边形有一致的有向面积，排除蝴蝶结及错误凹四边对角线。
    projected = np.delete(points, np.argmax(np.abs(normal)), axis=1)
    signed = sum(projected[i, 0]*projected[(i+1)%4, 1] -
                 projected[i, 1]*projected[(i+1)%4, 0] for i in range(4))
    choices = [[(0, 1, 2), (0, 2, 3)], [(0, 1, 3), (1, 2, 3)]]
    for triangles in choices:
        areas = []
        for a, b, c in triangles:
            u, v = projected[b]-projected[a], projected[c]-projected[a]
            areas.append(u[0]*v[1] - u[1]*v[0])
        if all(area*signed > eps*abs(signed) for area in areas):
            return triangles
    return []


def triangulate(mesh):
    """生成仅用于距离和显示的代理；非法多边形不能悄悄修复后进入训练。"""
    if all(len(face) == 3 for face in mesh.faces):
        return np.asarray(mesh.faces, dtype=np.int64)
    triangles = []
    for face in mesh.faces:
        local = polygon_triangles(mesh.vertices[face])
        if not local:
            raise ValueError('严格三角化失败；不能生成合法表面代理')
        triangles.extend([[face[i] for i in tri] for tri in local])
    return np.asarray(triangles, dtype=np.int64)


def audit_mesh(mesh):
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    sizes = np.fromiter((len(f) for f in mesh.faces), dtype=np.int64)
    flat = np.concatenate(mesh.faces)
    ends = np.cumsum(sizes)
    starts = np.r_[0, ends[:-1]]
    next_positions = np.arange(len(flat)) + 1
    next_positions[ends-1] = starts
    directed = np.column_stack((flat, flat[next_positions]))
    edges, inverse, counts = np.unique(np.sort(directed, axis=1), axis=0,
                                       return_inverse=True, return_counts=True)
    signs = np.where(directed[:, 0] < directed[:, 1], 1, -1)
    orientation = np.bincount(inverse, weights=signs, minlength=len(edges))
    # 面角作为顶点扇节点；共享边的两端分别连接。仅数边无法识别只共顶点的两片壳体。
    ordering = np.argsort(inverse)
    offsets = np.r_[0, np.cumsum(counts)[:-1]]
    paired = offsets[counts == 2]
    left, right = ordering[paired], ordering[paired+1]
    same = flat[left] == flat[right]
    first = np.r_[left, next_positions[left]]
    second = np.r_[np.where(same, right, next_positions[right]),
                   np.where(same, next_positions[right], right)]
    fan_graph = coo_matrix((np.ones(len(first), dtype=np.uint8), (first, second)),
                           shape=(len(flat),)*2).tocsr()
    _, fan_labels = connected_components(fan_graph, directed=False)
    _, representatives = np.unique(fan_labels, return_index=True)
    fan_counts = np.bincount(flat[representatives], minlength=len(mesh.vertices))
    bad_vertices = set(np.flatnonzero(fan_counts > 1).tolist())
    bad_vertices.update(edges[counts > 2].ravel().tolist())
    # 同一原生面循环移位或反向重复均算重复；三角网格用向量排序降低大高模开销。
    if np.all(sizes == 3):
        canonical = np.sort(np.asarray(mesh.faces), axis=1)
        duplicate_faces = len(mesh.faces)-len(np.unique(canonical, axis=0))
    else:
        canonical = set()
        for face in mesh.faces:
            rotations = [tuple(face[i:]+face[:i]) for i in range(len(face))]
            reverse = list(reversed(face))
            rotations.extend(tuple(reverse[i:]+reverse[:i]) for i in range(len(face)))
            canonical.add(min(rotations))
        duplicate_faces = len(mesh.faces)-len(canonical)
    graph = coo_matrix((np.ones(len(edges), dtype=np.uint8),
                        (edges[:, 0], edges[:, 1])), shape=(len(mesh.vertices),)*2).tocsr()
    _, labels = connected_components(graph, directed=False)
    face_labels = labels[flat[starts]]
    component_ids, component_faces = np.unique(face_labels, return_counts=True)
    repeated = sum(len(set(face)) != len(face) for face in mesh.faces)
    if np.all(sizes == 3):
        points = mesh.vertices[np.asarray(mesh.faces)]
        double_area = np.linalg.norm(np.cross(points[:, 1]-points[:, 0], points[:, 2]-points[:, 0]), axis=1)
        edge_scale = np.max(np.linalg.norm(points-np.roll(points, 1, axis=1), axis=2), axis=1)
        invalid = int(np.count_nonzero(double_area <= np.maximum(edge_scale**2*1e-12, 1e-30)))
    else:
        invalid = sum(not polygon_triangles(mesh.vertices[face]) for face in mesh.faces)
    topology = dict(vertices=len(mesh.vertices), polygons=len(mesh.faces),
                    triangles=int(np.sum(sizes == 3)), quads=int(np.sum(sizes == 4)),
                    other_polygons=int(np.sum((sizes != 3) & (sizes != 4))),
                    equivalent_triangles=int(np.sum(sizes-2)),
                    boundary_edges=int(np.sum(counts == 1)), nonmanifold_edges=int(np.sum(counts > 2)),
                    orientation_conflicts=int(np.sum((counts == 2) & (np.abs(orientation) == 2))),
                    repeated_vertex_faces=repeated, invalid_polygon_faces=invalid,
                    nonmanifold_vertices=len(bad_vertices), duplicate_faces=duplicate_faces,
                    unused_vertices=len(mesh.vertices)-len(np.unique(flat)),
                    bounds=[mesh.vertices.min(axis=0).tolist(), mesh.vertices.max(axis=0).tolist()],
                    components=[dict(id=int(cid), faces=int(n)) for cid, n in zip(component_ids, component_faces)],
                    self_intersections='not_checked')
    topology['label_topology_eligible'] = bool(topology['quads'] == len(mesh.faces) and
        not any(topology[key] for key in ('nonmanifold_edges', 'nonmanifold_vertices', 'duplicate_faces', 'orientation_conflicts',
                                          'repeated_vertex_faces', 'invalid_polygon_faces')))
    return topology


def validate_pairs(items, root):
    """资产身份和源文件内容双重防泄漏，重命名不能绕过分组保护。"""
    if not isinstance(items, list) or not items:
        raise ValueError('配对清单必须为非空数组')
    assets, sources, result = {}, {}, []
    for item in items:
        asset, split = item.get('asset_id'), item.get('split')
        if not isinstance(asset, str) or not asset.strip() or split not in {'train', 'val', 'test'}:
            raise ValueError('需要非空asset_id和有效split')
        if asset in assets and assets[asset] != split:
            raise ValueError('同一资产跨split')
        assets[asset] = split
        record = dict(item)
        for role in ('high', 'low'):
            if not isinstance(item.get(role), str) or not item[role].strip():
                raise ValueError(f'缺少{role}路径')
            path = (Path(root) / item[role]).resolve(strict=True)
            if not path.is_file() or path.suffix.lower() != '.obj':
                raise ValueError('需要OBJ普通文件')
            digest = sha256(path)
            if digest in sources and sources[digest] != split:
                raise ValueError('同一源内容跨split')
            sources[digest] = split
            record[role], record[role+'_sha256'] = str(path), digest
        result.append(record)
    return result


def audit_pairs(items, root):
    records = validate_pairs(items, root)
    for record in records:
        for role in ('high', 'low'):
            record[role+'_audit'] = audit_mesh(load_obj(record[role]))
            if sha256(record[role]) != record[role+'_sha256']:
                raise RuntimeError('审计期间源文件改变')
        record.update(alignment_approved=False, label_approved=False, training_ready=False)
    return dict(format_version=1, asset_count=len({r['asset_id'] for r in records}),
                scope='preparation_only', pairs=records)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.output.exists():
            raise FileExistsError(args.output)
        result = audit_pairs(json.loads(args.manifest.read_text(encoding='utf-8-sig')), args.manifest.parent)
        with args.output.open('x', encoding='utf-8') as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
    except (ValueError, OSError, RuntimeError) as exc:
        parser.exit(1, f'审计失败: {exc}\n')


if __name__ == '__main__':
    main()
