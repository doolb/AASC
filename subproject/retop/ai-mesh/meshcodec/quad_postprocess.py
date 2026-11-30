"""独立CPU局部合面：仅标准库；不移动顶点，不改变官方解码器。"""

from collections import Counter, defaultdict
from dataclasses import dataclass, replace
import hashlib
import json
import math
from pathlib import Path
import shlex


def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def cross(a, b):
    return (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])


def norm(a):
    return math.sqrt(dot(a, a))


def unit(a):
    length = norm(a)
    if length <= 0:
        raise ValueError("零长度向量")
    return tuple(x / length for x in a)


def angle(a, b):
    return math.degrees(math.acos(max(-1.0, min(1.0, dot(unit(a), unit(b))))))


def mix(a, b, t):
    return tuple(x + t * (y - x) for x, y in zip(a, b))


def sha256(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


@dataclass(frozen=True)
class QuadOptions:
    max_face_angle: float = 8.0
    max_corner_deviation: float = 20.0
    max_aspect: float = 4.0
    max_planarity: float = 0.002
    max_diagonal_gap: float = 0.002
    uv_tolerance: float = 1e-5
    normal_tolerance: float = 1e-6

    def validate(self):
        if any(not math.isfinite(value) or value < 0 for value in self.__dict__.values()):
            raise ValueError("阈值必须是有限非负数")
        if self.max_face_angle >= 90 or self.max_corner_deviation >= 90 or self.max_aspect < 1:
            raise ValueError("夹角/角偏差必须小于90度，长宽比必须>=1")


@dataclass(frozen=True)
class Face:
    corners: tuple
    state: tuple = (None, None, None, None)
    line: int = -1

    @property
    def vertices(self):
        return tuple(c[0] for c in self.corners)


@dataclass
class ObjMesh:
    vertices: list
    texcoords: list
    normals: list
    faces: list
    lines: list
    path: Path


def _index(value, count):
    number = int(value)
    index = number - 1 if number > 0 else count + number
    if number == 0 or index < 0 or index >= count:
        raise ValueError("OBJ索引越界；只支持引用已声明的顶点/属性")
    return index


def read_obj(path):
    path = Path(path)
    if path.suffix.lower() != ".obj":
        raise ValueError("合面入口只接受OBJ")
    lines = path.read_text(encoding="utf-8-sig").splitlines()
    vertices, texcoords, normals, faces = [], [], [], []
    state = [None] * 4
    states = {"o": 0, "g": 1, "usemtl": 2, "s": 3}
    arrays = {"v": vertices, "vt": texcoords, "vn": normals}
    for line_id, line in enumerate(lines):
        fields = line.split("#", 1)[0].split()
        if not fields:
            continue
        key = fields[0]
        if key in arrays:
            values = tuple(float(v) for v in fields[1:])
            minimum = 1 if key == "vt" else 3
            if len(values) < minimum or not all(math.isfinite(v) for v in values):
                raise ValueError("OBJ坐标/属性无效")
            # 顶点颜色原文保留；非单位齐次坐标不能作为普通XYZ偷偷处理。
            if key == "v" and len(values) == 4 and values[3] != 1:
                raise ValueError("暂不支持非单位齐次OBJ顶点")
            arrays[key].append(values[:3] if key != "vt" else (values + (0.0, 0.0))[:3])
            continue
        if key in states:
            state[states[key]] = " ".join(fields[1:])
            continue
        if key == "f":
            corners = []
            for item in fields[1:]:
                parts = item.split("/")
                if len(parts) > 3 or not parts[0]:
                    raise ValueError("OBJ面角点格式错误")
                parts += [""] * (3-len(parts))
                corners.append((_index(parts[0], len(vertices)),
                                _index(parts[1], len(texcoords)) if parts[1] else None,
                                _index(parts[2], len(normals)) if parts[2] else None))
            faces.append(Face(tuple(corners), tuple(state), line_id))
    mesh = ObjMesh(vertices, texcoords, normals, faces, lines, path)
    validate_mesh(mesh)
    return mesh


def face_normal(mesh, face):
    points = [mesh.vertices[v] for v in face.vertices]
    edges = [cross(sub(points[i], points[0]), sub(points[i+1], points[0])) for i in range(1, len(points)-1)]
    return tuple(sum(e[k] for e in edges) for k in range(3))


def validate_mesh(mesh):
    if not mesh.vertices or not mesh.faces:
        raise ValueError("网格必须有顶点和面")
    if any(len(v) != 3 or not all(math.isfinite(x) for x in v) for v in mesh.vertices):
        raise ValueError("顶点必须是有限三维坐标")
    seen = set()
    for face in mesh.faces:
        indices = face.vertices
        if len(indices) < 3 or len(set(indices)) != len(indices):
            raise ValueError("面含重复顶点或不足三点")
        if min(indices) < 0 or max(indices) >= len(mesh.vertices):
            raise ValueError("面顶点越界")
        key = tuple(sorted(indices))
        if key in seen:
            raise ValueError("输入含重复面，请先修复")
        seen.add(key)
        points = [mesh.vertices[v] for v in indices]
        scale = max(norm(sub(p, points[0])) for p in points)
        if scale <= 0 or norm(face_normal(mesh, face)) / scale**2 <= 1e-12:
            raise ValueError("输入含退化面，请先修复")


def edge_map(faces):
    edges = defaultdict(list)
    for index, face in enumerate(faces):
        ids = face.vertices
        for a, b in zip(ids, ids[1:] + ids[:1]):
            edges[tuple(sorted((a, b)))].append((index, a, b))
    return edges


def audit(faces, vertex_count):
    edges = edge_map(faces)
    boundary = {edge for edge, uses in edges.items() if len(uses) == 1}
    nonmanifold = {edge for edge, uses in edges.items() if len(uses) > 2}
    winding = {edge for edge, uses in edges.items() if len(uses) == 2 and uses[0][1:] == uses[1][1:]}
    links = defaultdict(list)
    for face in faces:
        ids = face.vertices
        for i, v in enumerate(ids):
            links[v].append((ids[i-1], ids[(i+1) % len(ids)]))
    invalid = set()
    for vertex, pairs in links.items():
        graph = defaultdict(list)
        for a, b in pairs:
            graph[a].append(b)
            graph[b].append(a)
        visited, pending = set(), [next(iter(graph))]
        while pending:
            node = pending.pop()
            if node not in visited:
                visited.add(node)
                pending.extend(n for n in graph[node] if n not in visited)
        degrees = [len(v) for v in graph.values()]
        valid_degrees = all(d == 2 for d in degrees) or (degrees.count(1) == 2 and all(d in (1, 2) for d in degrees))
        if len(visited) != len(graph) or not valid_degrees:
            invalid.add(vertex)
    return {"boundary": boundary, "nonmanifold": nonmanifold, "winding": winding, "invalid_vertices": invalid,
            "vertices": vertex_count, "used_vertices": len(links), "edges": len(edges), "polygons": len(faces),
            "triangles": sum(len(f.corners) == 3 for f in faces), "quads": sum(len(f.corners) == 4 for f in faces),
            "triangle_equivalents": sum(len(f.corners)-2 for f in faces)}


def audit_json(result):
    return {key: sorted(value) if isinstance(value, set) else value for key, value in result.items()}


def _quad_boundary(first, second, shared):
    following, corners = {}, {}
    for face in (first, second):
        for i, corner in enumerate(face.corners):
            a, b = corner[0], face.corners[(i+1) % 3][0]
            corners.setdefault(a, corner)
            if tuple(sorted((a, b))) != shared:
                if a in following:
                    return None
                following[a] = b
    if len(following) != 4:
        return None
    start = min(following)
    order, current = [], start
    for _ in range(4):
        if current in order or current not in following:
            return None
        order.append(current)
        current = following[current]
    return tuple(corners[i] for i in order) if current == start else None


def quad_quality(points, options):
    # 在局部尺度中计算；不依赖资产坐标、轴向或尺寸。
    scale = max(norm(sub(a, b)) for a in points for b in points)
    if scale <= 0:
        return None, "degenerate"
    p = [tuple(x / scale for x in sub(v, points[0])) for v in points]
    normals = [cross(sub(p[i], p[i-1]), sub(p[(i+1) % 4], p[i])) for i in range(4)]
    reference = tuple(sum(n[k] for n in normals) for k in range(3))
    if norm(reference) < 1e-12:
        return None, "convexity"
    normal = unit(reference)
    if any(dot(n, normal) <= 1e-12 for n in normals):
        return None, "convexity"
    lengths = [norm(sub(p[(i+1) % 4], p[i])) for i in range(4)]
    if min(lengths) <= 1e-12:
        return None, "degenerate"
    aspect = max(lengths) / min(lengths)
    deviation = max(abs(angle(sub(p[i-1], p[i]), sub(p[(i+1) % 4], p[i])) - 90) for i in range(4))
    planarity = max(abs(dot(sub(v, p[0]), normal)) for v in p)
    # 比较两条对角线最近交点；共面凸四边形的交点应一致。
    u, v, w = sub(p[2], p[0]), sub(p[3], p[1]), sub(p[0], p[1])
    a, b, c, d, e = dot(u, u), dot(u, v), dot(v, v), dot(u, w), dot(v, w)
    denominator = a*c - b*b
    if denominator <= 1e-14:
        return None, "diagonal"
    t, s = (b*e-c*d)/denominator, (a*e-b*d)/denominator
    if not (0 < t < 1 and 0 < s < 1):
        return None, "convexity"
    gap = norm(sub(mix(p[0], p[2], t), mix(p[1], p[3], s)))
    limits = [(deviation, options.max_corner_deviation, "corner_angles"), (aspect, options.max_aspect, "aspect"),
              (planarity, options.max_planarity, "planarity"), (gap, options.max_diagonal_gap, "diagonal_gap")]
    for value, limit, reason in limits:
        if value > limit + 1e-12:
            return None, reason
    return {"corner_deviation": deviation, "aspect": aspect, "planarity": planarity,
            "diagonal_gap": gap, "diagonal_gap_absolute": gap*scale, "t": t, "s": s}, None


def _attribute_reason(mesh, first, second, shared, options):
    if first.state != second.state:
        return "face_state_boundary"
    left, right = {c[0]: c for c in first.corners}, {c[0]: c for c in second.corners}
    attributes = [(1, mesh.texcoords, options.uv_tolerance, "uv_seam"),
                  (2, mesh.normals, options.normal_tolerance, "normal_seam")]
    for slot, array, tolerance, reason in attributes:
        for vertex in shared:
            a, b = left[vertex][slot], right[vertex][slot]
            if (a is None) != (b is None):
                return reason
            if a is not None and norm(sub(array[a], array[b])) > tolerance:
                return reason
    return None


def combine_triangles(mesh, options=None, protected_edges=None, parts=None):
    options = options or QuadOptions()
    options.validate()
    validate_mesh(mesh)
    protected_edges = protected_edges or set()
    if parts is not None and len(parts) != len(mesh.vertices):
        raise ValueError("部位标签数与OBJ原顶点数不符")
    before = audit(mesh.faces, len(mesh.vertices))
    bad_vertices = before["invalid_vertices"] | {v for e in before["nonmanifold"] | before["winding"] for v in e}
    rejected, candidates = Counter(), []
    for edge, uses in sorted(edge_map(mesh.faces).items()):
        if len(uses) != 2:
            continue
        i, j = uses[0][0], uses[1][0]
        first, second = mesh.faces[i], mesh.faces[j]
        if len(first.corners) != 3 or len(second.corners) != 3:
            continue
        vertices = set(first.vertices + second.vertices)
        reasons = [(len(vertices) != 4, "not_four_vertices"), (bool(vertices & bad_vertices), "invalid_region"),
                   (edge in protected_edges, "protected_edge")]
        reason = next((name for condition, name in reasons if condition), None)
        if reason is None and parts is not None:
            labels = {parts[v] for v in vertices}
            if None in labels or len(labels) != 1:
                reason = "part_boundary_or_unknown"
        reason = reason or _attribute_reason(mesh, first, second, edge, options)
        if reason:
            rejected[reason] += 1
            continue
        face_angle = angle(face_normal(mesh, first), face_normal(mesh, second))
        if face_angle > options.max_face_angle + 1e-10:
            rejected["face_angle"] += 1
            continue
        if first.state[3] in ("off", "0") and face_angle > 1e-5:
            rejected["explicit_flat_edge"] += 1
            continue
        corners = _quad_boundary(first, second, edge)
        if corners is None:
            rejected["winding"] += 1
            continue
        quality, reason = quad_quality([mesh.vertices[c[0]] for c in corners], options)
        if reason:
            rejected[reason] += 1
            continue
        uv = [c[1] for c in corners]
        if any(index is not None for index in uv):
            if any(index is None for index in uv):
                rejected["partial_uv"] += 1
                continue
            tex = [mesh.texcoords[index] for index in uv]
            gap = norm(sub(mix(tex[0], tex[2], quality["t"]), mix(tex[1], tex[3], quality["s"])))
            if gap > options.uv_tolerance:
                rejected["uv_interpolation"] += 1
                continue
        score = quality["corner_deviation"] + face_angle + 10*(quality["aspect"]-1) + 1000*quality["diagonal_gap"]
        candidates.append((score, i, j, corners, dict(quality, face_angle=face_angle), edge))
    used, replacements, pairs = set(), {}, []
    for score, i, j, corners, quality, edge in sorted(candidates, key=lambda c: (c[0], c[1], c[2])):
        if i in used or j in used:
            rejected["already_paired"] += 1
            continue
        used.update((i, j))
        first = min(i, j)
        replacements[first] = replace(mesh.faces[first], corners=corners)
        pairs.append({"source_faces": [i, j], "removed_edge": edge, "quad_vertices": [c[0] for c in corners],
                      "quality": quality})
    faces = [replacements[i] if i in replacements else face for i, face in enumerate(mesh.faces)
             if i not in used or i in replacements]
    after = audit(faces, len(mesh.vertices))
    invariants = ("boundary", "nonmanifold", "winding", "invalid_vertices", "used_vertices", "triangle_equivalents")
    if any(before[key] != after[key] for key in invariants):
        raise ValueError("合并后拓扑/数量不变量改变，拒绝发布")
    report = {"before": audit_json(before), "after": audit_json(after), "merged_pairs": len(pairs),
              "eligible_pairs": len(candidates), "rejected": dict(rejected), "pairs": pairs,
              "matched_triangle_fraction": 2*len(pairs)/before["triangles"] if before["triangles"] else 0.0,
              "coordinates_unchanged": True, "topology_invariants_preserved": True,
              "input_has_topology_errors": bool(bad_vertices), "matching": "deterministic-quality-greedy",
              "max_diagonal_gap_absolute": max((p["quality"]["diagonal_gap_absolute"] for p in pairs), default=0),
              "limitations": "三角等价数不变；未验收动画或全局自交；对角线间隙不是Hausdorff距离"}
    return faces, report


def write_obj(mesh, faces, output):
    by_line = {face.line: face for face in faces}
    original = {face.line for face in mesh.faces}
    lines = []
    for index, line in enumerate(mesh.lines):
        if index in original:
            if index not in by_line:
                continue
            def corner_text(c):
                values = [str(c[0]+1), str(c[1]+1) if c[1] is not None else "", str(c[2]+1) if c[2] is not None else ""]
                return "/".join(values).rstrip("/")
            lines.append("f " + " ".join(corner_text(c) for c in by_line[index].corners))
            continue
        fields = line.strip().split(maxsplit=1)
        if fields and fields[0] == "mtllib" and len(fields) == 2:
            libraries = shlex.split(fields[1], comments=True)
            paths = [(mesh.path.parent / name).resolve().as_posix() for name in libraries]
            line = "mtllib " + " ".join(json.dumps(p, ensure_ascii=False) if any(c.isspace() for c in p) else p for p in paths)
        lines.append(line)
    Path(output).write_text("\n".join(lines) + "\n", encoding="utf-8")


def load_protection(mesh, edges_path=None, parts_path=None):
    fingerprint = sha256(mesh.path)
    protected, parts = set(), None
    for path, kind in ((edges_path, "edges"), (parts_path, "parts")):
        if path is None:
            continue
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        # 兼容识别predict结果的segmentation字段，但必须绑定同一个源OBJ。
        if kind == "parts":
            data = data.get("segmentation", data)
        if data.get("source_sha256") != fingerprint:
            raise ValueError("保护标注源SHA不匹配")
        if kind == "edges":
            for edge in data["edges"]:
                if (len(edge) != 2 or any(type(v) is not int or v < 0 or v >= len(mesh.vertices) for v in edge)
                        or edge[0] == edge[1]):
                    raise ValueError("受保护边顶点索引无效")
                protected.add(tuple(sorted(edge)))
            continue
        parts = data.get("vertex_parts")
        if (data.get("source_order") != "obj-v-lines" or not isinstance(parts, list)
                or len(parts) != len(mesh.vertices) or any(p is not None and not isinstance(p, str) for p in parts)):
            raise ValueError("部位预测必须按原OBJ的v行顺序")
    return protected, parts
