"""只读网格入口、规范化与候选检查；不依赖 Blender 或 trimesh。"""

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch


@dataclass
class Mesh:
    vertices: np.ndarray
    faces: np.ndarray

    def validate(self):
        v, f = self.vertices, self.faces
        if v.ndim != 2 or v.shape[1] != 3 or len(v) < 3 or not np.isfinite(v).all():
            raise ValueError("vertices 必须为有限的 [V,3] 数组，V>=3")
        if f.ndim != 2 or f.shape[1] != 3 or len(f) < 1 or not np.issubdtype(f.dtype, np.integer):
            raise ValueError("faces 必须为非空整数 [F,3] 数组")
        if f.min() < 0 or f.max() >= len(v):
            raise ValueError("三角面索引越界")
        p = v[f].astype(np.float64)
        scale = np.ptp(v.astype(np.float64), axis=0).max()
        if scale <= 0:
            raise ValueError("模型没有有效尺寸")
        area2 = np.linalg.norm(np.cross((p[:, 1] - p[:, 0]) / scale, (p[:, 2] - p[:, 0]) / scale), axis=-1)
        if np.any(area2 <= 1e-14):
            raise ValueError("含退化三角形，未丢弃任何输入；请先修复")
        return self


def read_mesh(path):
    path = Path(path)
    if path.suffix.lower() == ".npz":
        with np.load(path, allow_pickle=False) as archive:
            mesh = Mesh(np.array(archive["vertices"], dtype=np.float64), np.array(archive["faces"]))
        return mesh.validate()
    if path.suffix.lower() != ".obj":
        raise ValueError("首版仅支持三角 OBJ 和数值 NPZ")
    vertices, faces = [], []
    for line in path.read_text(encoding="utf-8").splitlines():
        words = line.partition("#")[0].split()
        if not words:
            continue
        if words[0] == "v":
            if len(words) != 4:
                raise ValueError("OBJ 顶点只支持三维坐标，请先导出标准三角 OBJ")
            vertices.append([float(x) for x in words[1:]])
        if words[0] == "f":
            if len(words) != 4:
                raise ValueError("OBJ 含非三角面，请显式三角化，避免改变原件而不知情")
            raw = [int(x.split("/")[0]) for x in words[1:]]
            if 0 in raw:
                raise ValueError("OBJ 索引不能为零")
            faces.append([x - 1 if x > 0 else len(vertices) + x for x in raw])
    return Mesh(np.asarray(vertices, dtype=np.float64), np.asarray(faces, dtype=np.int64)).validate()


def canonicalize(mesh):
    """保留绕序和每个源元素；重复坐标以原编号作稳定次序，不合并顶点。"""
    order = np.lexsort(mesh.vertices.T[::-1])
    inverse = np.empty_like(order)
    inverse[order] = np.arange(len(order))
    faces = inverse[mesh.faces]
    offset = faces.argmin(axis=1)
    faces = np.take_along_axis(faces, (np.arange(3)[None] + offset[:, None]) % 3, axis=1)
    face_order = np.lexsort(faces.T[::-1])
    return Mesh(mesh.vertices[order], faces[face_order]), order, face_order


def prepare(mesh, device="cpu", transform=None):
    mesh.validate()
    canonical, vertex_ids, face_ids = canonicalize(mesh)
    if transform is None:
        center = (mesh.vertices.min(0) + mesh.vertices.max(0)) / 2
        scale = float(np.linalg.norm(mesh.vertices - center, axis=1).max())
        transform = {"center": center.tolist(), "scale": scale}
    center, scale = np.asarray(transform["center"]), float(transform["scale"])
    if center.shape != (3,) or not np.isfinite(center).all() or not np.isfinite(scale) or scale <= 0:
        raise ValueError("无效归一化变换")
    vertices = torch.tensor((canonical.vertices - center) / scale, dtype=torch.float32, device=device)
    faces = torch.tensor(canonical.faces, dtype=torch.long, device=device)
    used = np.unique(canonical.faces)
    isolated = np.setdiff1d(np.arange(len(canonical.vertices)), used)
    return {
        "vertices": vertices, "faces": faces,
        "isolated": torch.tensor(isolated, dtype=torch.long, device=device),
        "vertex_source_ids": vertex_ids, "face_source_ids": face_ids, "transform": transform,
        "coverage": {"input_vertices": len(vertices), "encoded_vertices": len(vertices),
                     "input_triangles": len(faces), "encoded_triangles": len(faces),
                     "isolated_vertices": len(isolated)},
    }


def features(batch):
    """19 维面特征；面积对数和边长使用归一化坐标，不使用编号作语义。"""
    points = batch["vertices"][batch["faces"]]
    center = points.mean(1)
    edges = torch.roll(points, -1, dims=1) - points
    cross = torch.linalg.cross(edges[:, 0], -edges[:, 2])
    area2 = cross.norm(dim=-1, keepdim=True).clamp_min(1e-20)
    result = torch.cat((center, (points - center[:, None]).flatten(1), cross / area2,
                        area2.log(), edges.norm(dim=-1)), dim=-1)
    return result, area2[:, 0] / 2


def neighbor_mean(tokens, faces):
    """按真实共享边聚合，支持边关联多个面，不按空间距离混合贴近的表面。"""
    edges = torch.stack((faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]), dim=1)
    _, inverse = torch.unique(edges.sort(dim=-1).values.reshape(-1, 2), dim=0, return_inverse=True)
    count = torch.bincount(inverse)
    sums = tokens.new_zeros((len(count), tokens.shape[-1])).index_add(0, inverse, tokens.repeat_interleave(3, dim=0))
    other = (sums[inverse] - tokens.repeat_interleave(3, dim=0)) / (count[inverse] - 1).clamp_min(1)[:, None]
    return other.reshape(len(faces), 3, -1).mean(1)


def quality(mesh, requested_faces):
    """只报告实际检查的项目；没有执行的相交、动画和表面误差保持未验收。"""
    errors = []
    try:
        mesh.validate()
    except ValueError as exc:
        errors.append(str(exc))
    duplicate = len(mesh.faces) - len(np.unique(np.sort(mesh.faces, axis=1), axis=0))
    edges = np.sort(np.concatenate((mesh.faces[:, [0, 1]], mesh.faces[:, [1, 2]], mesh.faces[:, [2, 0]])), axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    nonmanifold = int((counts > 2).sum())
    if duplicate:
        errors.append(f"重复三角面 {duplicate}")
    if nonmanifold:
        errors.append(f"非流形边 {nonmanifold}")
    budget_met = len(mesh.faces) == requested_faces
    return {"status": "candidate_passed_basic_checks" if not errors and budget_met else "failed_basic_checks",
            "requested_triangles": requested_faces, "actual_triangles": len(mesh.faces), "budget_met": budget_met,
            "vertices": len(mesh.vertices), "duplicate_triangles": duplicate, "nonmanifold_edges": nonmanifold,
            "boundary_edges": int((counts == 1).sum()), "errors": errors,
            "untested": ["self_intersection", "vertex_manifoldness", "surface_distance", "animation", "UV", "textures", "artist_quality"]}


def write_obj(path, mesh):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf-8") as stream:
        stream.write("# meshcodec research candidate; consult the quality report\n")
        for vertex in mesh.vertices:
            stream.write("v " + " ".join(format(float(x), ".9g") for x in vertex) + "\n")
        for face in mesh.faces:
            stream.write("f " + " ".join(str(int(x) + 1) for x in face) + "\n")
