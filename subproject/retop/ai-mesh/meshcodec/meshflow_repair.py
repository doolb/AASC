"""官方解码张量的独立结构提取实验；修复阶段不接收源网格或参考连接。"""

from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
import multiprocessing
import time
from types import SimpleNamespace

import numpy as np


@dataclass(frozen=True)
class RepairOptions:
    """闭合假设必须由调用方明确给出，不能从预测缺口猜测。"""

    topology_mode: str = "unsupported"
    tau: float = 0.6
    adjacency_rescale: float = 1.0
    candidate_margin: float = 0.2
    candidate_limit: int = 50000
    edge_limit: int = 50000
    vertex_limit: int = 4096
    time_limit: float = 60.0


class CandidateLimitError(ValueError):
    """候选图规模超限时立即退出，不无限枚举三边环。"""


def _components(adjacency):
    unseen = set(adjacency)
    count = 0
    while unseen:
        count += 1
        stack = [unseen.pop()]
        while stack:
            neighbors = set(adjacency[stack.pop()]) & unseen
            unseen.difference_update(neighbors)
            stack.extend(neighbors)
    return count


def audit_mesh(vertices, faces):
    """独立检查边、绕序和每个顶点的link；不认证自交或动画质量。"""
    vertices = np.asarray(vertices, dtype=np.float64)
    faces = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
    if faces.size and (faces.min() < 0 or faces.max() >= len(vertices)):
        raise ValueError("面索引越界")
    edges, links, graph = defaultdict(list), defaultdict(list), defaultdict(set)
    for face in faces:
        a, b, c = map(int, face)
        for u, v, center in [(a, b, c), (b, c, a), (c, a, b)]:
            edges[tuple(sorted((u, v)))].append(1 if u < v else -1)
            links[center].append((u, v))
            graph[u].add(v)
            graph[v].add(u)
    incidence = Counter(map(len, edges.values()))
    conflicts = sum(len(signs) == 2 and sum(signs) != 0 for signs in edges.values())
    invalid_links = 0
    for pairs in links.values():
        adjacency, degree = defaultdict(set), Counter()
        for a, b in pairs:
            adjacency[a].add(b)
            adjacency[b].add(a)
            degree[a] += 1
            degree[b] += 1
        invalid_links += int(any(d != 2 for d in degree.values()) or _components(adjacency) != 1)
    diagonal = float(np.linalg.norm(np.ptp(vertices, axis=0))) if len(vertices) else 0.0
    area2 = np.linalg.norm(np.cross(vertices[faces[:, 1]] - vertices[faces[:, 0]],
                                    vertices[faces[:, 2]] - vertices[faces[:, 0]]), axis=-1)
    degenerate = int((area2 <= max(diagonal ** 2 * 1e-12, 1e-30)).sum())
    duplicates = len(faces) - len({tuple(sorted(f)) for f in faces.tolist()})
    unused = len(vertices) - len(links)
    closed = bool(len(faces) and set(incidence) == {2} and conflicts == 0
                  and duplicates == 0 and degenerate == 0 and invalid_links == 0
                  and unused == 0 and np.isfinite(vertices).all())
    return dict(vertices=len(vertices), triangles=len(faces), boundary_edges=incidence[1],
                nonmanifold_edges=sum(n for k, n in incidence.items() if k > 2),
                winding_conflict_edges=int(conflicts), duplicate_faces=duplicates,
                degenerate_faces=degenerate, invalid_vertex_links=invalid_links,
                unreferenced_vertices=unused, vertex_components=_components(graph) + unused,
                closed_oriented_vertex_manifold=closed, self_intersection_checked=False)


def candidate_faces(scores, threshold, options):
    """按固定阈值带枚举三边环，保持排序使同分输入可复现。"""
    pairs = np.argwhere(np.triu(scores > threshold, k=1))
    if len(pairs) > options.edge_limit:
        raise CandidateLimitError("候选边超过上限")
    adjacency = [set() for _ in range(len(scores))]
    for a, b in pairs:
        adjacency[a].add(int(b))
        adjacency[b].add(int(a))
    triangles = []
    for a, b in pairs:
        for c in sorted(adjacency[a] & adjacency[b]):
            if c > b:
                triangles.append((int(a), int(b), c))
                if len(triangles) > options.candidate_limit:
                    raise CandidateLimitError("候选面超过上限")
    return np.asarray(triangles, dtype=np.int64).reshape(-1, 3)


def _face_geometry(vertices, normals, faces):
    triangles = vertices[faces]
    vectors = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    area2 = np.linalg.norm(vectors, axis=-1)
    average = normals[faces].mean(axis=1)
    length = np.linalg.norm(average, axis=-1)
    alignment = np.einsum("ij,ij->i", vectors, average) / np.maximum(area2 * length, 1e-30)
    lengths2 = ((triangles - np.roll(triangles, 1, axis=1)) ** 2).sum(axis=(1, 2))
    quality = 2 * np.sqrt(3) * area2 / np.maximum(lengths2, 1e-30)
    return area2, alignment, quality


def original_faces(vertices, normals, scores, options):
    """复现官方三边环和逐面法线朝向，作为不修改的输入基线。"""
    faces = candidate_faces(scores, options.tau, options)
    _, alignment, _ = _face_geometry(vertices, normals, faces)
    faces[alignment < 0] = faces[alignment < 0][:, [0, 2, 1]]
    return faces


def _validate(vertices, normals, scores, options):
    if vertices.ndim != 2 or vertices.shape[1] != 3 or normals.shape != vertices.shape:
        raise ValueError("坐标和法线必须为相同的[N,3]数组")
    n = len(vertices)
    if n < 4 or n > options.vertex_limit or scores.shape != (n, n):
        raise ValueError("有效顶点数量或连接分数维度无效")
    if not all(np.isfinite(x).all() for x in (vertices, normals, scores)):
        raise ValueError("输入包含非有限值")
    if not np.allclose(scores, scores.T, atol=1e-5):
        raise ValueError("连接分数必须对称")
    scalars = (options.tau, options.adjacency_rescale, options.candidate_margin, options.time_limit)
    if not np.isfinite(scalars).all() or options.adjacency_rescale <= 0:
        raise ValueError("阈值/缩放/资源参数无效")
    if options.candidate_margin < 0 or options.time_limit <= 0:
        raise ValueError("候选余量必须非负，求解时间必须为正")
    if min(options.candidate_limit, options.edge_limit, options.vertex_limit) < 1:
        raise ValueError("规模上限必须为正")


def _milp_worker(sender, objective, matrix, lower, upper, time_limit):
    """原生求解在独立进程执行，避免求解器内部预处理绕过时间限制。"""
    try:
        from scipy.optimize import Bounds, LinearConstraint, milp
        solved = milp(objective, integrality=np.ones(len(objective)), bounds=Bounds(0, 1),
                      constraints=LinearConstraint(matrix, lower, upper),
                      options={"time_limit": time_limit, "mip_rel_gap": 0.0, "presolve": False})
        sender.send(solved)
    except Exception as exc:
        sender.send(SimpleNamespace(status=4, message=f"求解器异常：{exc}", x=None))
    finally:
        sender.close()


def _run_milp_limited(objective, matrix, lower, upper, time_limit):
    context = multiprocessing.get_context("spawn")
    receiver, sender = context.Pipe(duplex=False)
    process = context.Process(target=_milp_worker, args=(sender, objective, matrix, lower, upper, time_limit))
    try:
        process.start()
        sender.close()
        if receiver.poll(time_limit + 10):
            try:
                return receiver.recv()
            except EOFError:
                return SimpleNamespace(status=4, message="求解进程退出，未返回结果", x=None)
        return SimpleNamespace(status=1, message="独立进程超过硬时间上限，已终止", x=None)
    finally:
        if process.pid is not None:
            process.join(timeout=.2)
            if process.is_alive():
                process.terminate()
                process.join(timeout=2)
            if process.is_alive():
                process.kill()
                process.join(timeout=2)
        receiver.close()
        sender.close()


def _solve(vertices, normals, scores, faces, options):
    """稀疏整数规划：每面选一个方向，每条已使用边关联两面且方向相抵。"""
    try:
        from scipy.optimize import milp
        from scipy.sparse import coo_matrix
    except ImportError as exc:
        raise RuntimeError("结构提取需要可选依赖SciPy及scipy.optimize.milp，请使用已有兼容环境") from exc
    count = len(faces)
    pairs = sorted({tuple(sorted((int(a), int(b)))) for f in faces for a, b in zip(f, np.roll(f, -1))})
    edge_ids = {edge: i for i, edge in enumerate(pairs)}
    edge_count, n = len(pairs), len(vertices)
    row_count = count + 2 * edge_count + n
    lower, upper = np.zeros(row_count), np.zeros(row_count)
    upper[:count] = 1
    lower[count + 2 * edge_count:] = 3
    upper[count + 2 * edge_count:] = np.inf
    rows, columns, data = [], [], []

    def add(row, col, value):
        rows.append(row)
        columns.append(col)
        data.append(value)

    for i, face in enumerate(faces):
        for col in (i, count + i):
            add(i, col, 1)
            for vertex in face:
                add(count + 2 * edge_count + int(vertex), col, 1)
        for a, b in zip(face, np.roll(face, -1)):
            edge = edge_ids[tuple(sorted((int(a), int(b))))]
            sign = 1 if a < b else -1
            add(count + edge, i, 1)
            add(count + edge, count + i, 1)
            add(count + edge_count + edge, i, sign)
            add(count + edge_count + edge, count + i, -sign)
    for edge in range(edge_count):
        add(count + edge, 2 * count + edge, -2)
    matrix = coo_matrix((data, (rows, columns)), shape=(row_count, 2 * count + edge_count)).tocsc()
    _, alignment, quality = _face_geometry(vertices, normals, faces)
    edge_reward = np.array([np.clip(scores[a, b] - options.tau, -8, 8) for a, b in pairs])
    objective = -np.concatenate((.25 * alignment + .05 * quality,
                                 -.25 * alignment + .05 * quality, edge_reward))
    start = time.monotonic()
    solved = _run_milp_limited(objective, matrix, lower, upper, options.time_limit)
    record = dict(status=int(solved.status), message=str(solved.message),
                  seconds=time.monotonic() - start, optimal=bool(solved.status == 0),
                  variables=len(objective), constraints=row_count)
    if solved.x is None:
        return None, record
    solution = np.rint(solved.x)
    activity = matrix @ solution
    # 超时可行解也独立检查，不能把求解器的非整数中间状态当成网格。
    valid = (np.isfinite(solved.x).all() and np.max(np.abs(solution - solved.x)) < 1e-5
             and np.all(solution >= 0) and np.all(solution <= 1)
             and np.all(activity >= lower - 1e-6) and np.all(activity <= upper + 1e-6))
    record["independent_constraint_check"] = bool(valid)
    if not valid:
        return None, record
    forward = faces[solution[:count] > .5]
    reverse = faces[solution[count:2 * count] > .5][:, [0, 2, 1]]
    return np.concatenate((forward, reverse)), record


def repair_geometry(vertices, normals, scores, options):
    """唯一几何修复入口，只接受预测数组和策略；源连接不能进入此接口。"""
    vertices, normals, scores = (np.asarray(x, dtype=np.float64) for x in (vertices, normals, scores))
    _validate(vertices, normals, scores, options)
    result = dict(status="unsupported_mode", options=asdict(options), vertices=vertices,
                  faces=np.empty((0, 3), dtype=np.int64), training=False)
    if options.topology_mode != "closed":
        return result
    try:
        baseline = original_faces(vertices, normals, scores, options)
        result["baseline_faces"] = baseline
        result["before"] = audit_mesh(vertices, baseline)
        if result["before"]["closed_oriented_vertex_manifold"]:
            result.update(status="unchanged", faces=baseline.copy(), after=result["before"])
            return result
        faces = candidate_faces(scores, options.tau - options.candidate_margin, options)
        area2, _, _ = _face_geometry(vertices, normals, faces)
        epsilon = max(float(np.linalg.norm(np.ptp(vertices, axis=0))) ** 2 * 1e-12, 1e-30)
        faces = faces[area2 > epsilon]
        result["candidate_faces"] = len(faces)
        if not len(faces):
            result["status"] = "no_candidates"
            return result
        selected, solver = _solve(vertices, normals, scores, faces, options)
        result["solver"] = solver
        if selected is None:
            result["status"] = "no_feasible_solution"
            return result
        result["faces"] = selected
        result["after"] = audit_mesh(vertices, selected)
        result["status"] = "repaired" if result["after"]["closed_oriented_vertex_manifold"] else "validation_failed"
        before_set = {tuple(sorted(f)) for f in baseline.tolist()}
        after_set = {tuple(sorted(f)) for f in selected.tolist()}
        result["added_faces"] = len(after_set - before_set)
        result["removed_faces"] = len(before_set - after_set)
        return result
    except CandidateLimitError as exc:
        result.update(status="candidate_limit", message=str(exc))
        return result


def prediction_arrays(prediction, options):
    """依官方方式选择有效槽位和计算距离，不加载模型或权重。"""
    import torch
    required = ("mask", "verts", "verts_normal", "adjacency_emb")
    tensors = {key: prediction[key].detach().cpu() for key in required}
    if tensors["mask"].ndim == 3:
        if any(value.shape[0] != 1 for value in tensors.values()):
            raise ValueError("独立入口仅支持单个网格")
        tensors = {key: value[0] for key, value in tensors.items()}
    mask = tensors["mask"]
    n = len(mask)
    if mask.shape != (n, 1) or n > options.vertex_limit:
        raise ValueError("mask维度或槽位数量不合法")
    for key, value in tensors.items():
        if value.ndim != 2 or len(value) != n or not torch.isfinite(value).all():
            raise ValueError(f"预测字段不合法：{key}")
    if tensors["verts"].shape[1] != 3 or tensors["verts_normal"].shape[1] != 3:
        raise ValueError("坐标/法线维度必须为3")
    width = tensors["adjacency_emb"].shape[-1]
    if width < 2 or width % 2 or not np.isfinite(options.adjacency_rescale) or options.adjacency_rescale <= 0:
        raise ValueError("连接嵌入维度或缩放不合法")
    valid = mask.squeeze(-1) > 0
    adjacency = tensors["adjacency_emb"][valid].float() / options.adjacency_rescale
    half = width // 2
    with torch.inference_mode():
        scores = torch.cdist(adjacency[:, :half], adjacency[:, :half]) ** 2
        scores -= torch.cdist(adjacency[:, half:], adjacency[:, half:]) ** 2
    # cdist的浮点矩阵实现可能有微小非对称误差，官方只使用上三角。
    upper = torch.triu(scores, diagonal=1)
    scores = upper + upper.T
    return (tensors["verts"][valid].float().numpy(),
            tensors["verts_normal"][valid].float().clamp(-1, 1).numpy(), scores.numpy())


def repair_prediction(prediction, options):
    return repair_geometry(*prediction_arrays(prediction, options), options)
