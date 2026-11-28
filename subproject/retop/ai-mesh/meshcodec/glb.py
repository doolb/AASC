"""严格的静态 GLB 三角网格入口；仅转换几何，不合并重合点或修补拓扑。"""

import json
from pathlib import Path
import struct

import numpy as np

from .mesh import Mesh


def _integer(value, name):
    if type(value) is not int or value < 0:
        raise ValueError(f"{name} 必须为非负整数")
    return value


def _item(items, index):
    index = _integer(index, "索引")
    if index >= len(items):
        raise ValueError("GLB 对象索引越界")
    return items[index]


def _parse(raw):
    if len(raw) < 20:
        raise ValueError("GLB 文件过短")
    magic, version, length = struct.unpack_from("<4sII", raw)
    if magic != b"glTF" or version != 2 or length != len(raw):
        raise ValueError("GLB 版本或长度不正确")
    chunks, offset = [], 12
    while offset < len(raw):
        if offset + 8 > len(raw):
            raise ValueError("GLB chunk 头截断")
        size, kind = struct.unpack_from("<II", raw, offset)
        offset += 8
        if size % 4 or offset + size > len(raw):
            raise ValueError("GLB chunk 长度错误")
        chunks.append((kind, raw[offset:offset + size]))
        offset += size
    if [k for k, _ in chunks] != [0x4E4F534A, 0x004E4942]:
        raise ValueError("仅支持一个 JSON 和一个内嵌 BIN chunk")
    doc = json.loads(chunks[0][1])
    if doc.get("asset", {}).get("version") != "2.0":
        raise ValueError("仅支持 glTF 2.0")
    # 必需扩展可能改变几何解释，未知扩展不忽略；材质可选扩展不影响位置。
    if doc.get("extensionsRequired") or doc.get("animations") or doc.get("skins"):
        raise ValueError("暂不支持必需扩展、动画或蒙皮")
    buffers = doc.get("buffers", [])
    if len(buffers) != 1 or "uri" in buffers[0]:
        raise ValueError("仅支持 GLB 内嵌缓冲")
    size = _integer(buffers[0]["byteLength"], "buffer 长度")
    if not size <= len(chunks[1][1]) <= size + 3:
        raise ValueError("BIN 缓冲长度不符")
    return doc, chunks[1][1][:size]


def _accessor(doc, binary, index, expected):
    access = _item(doc.get("accessors", []), index)
    types = {"VEC3": (3, {5126: "<f4"}), "SCALAR": (1, {5121: "u1", 5123: "<u2", 5125: "<u4"})}
    width, dtypes = types[expected]
    if access.get("type") != expected or access.get("componentType") not in dtypes:
        raise ValueError("位置/索引 accessor 类型不支持")
    if "sparse" in access or access.get("normalized") or access.get("extensions"):
        raise ValueError("暂不支持 sparse/normalized/扩展 accessor")
    view = _item(doc.get("bufferViews", []), access["bufferView"])
    if view.get("buffer", 0) != 0 or view.get("extensions"):
        raise ValueError("暂不支持扩展或外部 bufferView")
    dtype = np.dtype(dtypes[access["componentType"]])
    count = _integer(access["count"], "accessor count")
    if not 0 < count <= 10_000_000:
        raise ValueError("accessor count 超出限制")
    begin = _integer(view.get("byteOffset", 0), "view offset")
    length = _integer(view["byteLength"], "view length")
    offset = _integer(access.get("byteOffset", 0), "accessor offset")
    stride = _integer(view.get("byteStride", width * dtype.itemsize), "stride")
    if stride < width * dtype.itemsize or stride % dtype.itemsize:
        raise ValueError("非法 byteStride")
    end = offset + (count - 1) * stride + width * dtype.itemsize
    if begin + length > len(binary) or end > length or (begin + offset) % dtype.itemsize:
        raise ValueError("accessor 超出缓冲或未对齐")
    return np.ndarray((count, width), dtype=dtype, buffer=binary,
                      offset=begin + offset, strides=(stride, dtype.itemsize)).copy()


def _transform(node):
    if "matrix" in node:
        if any(key in node for key in ("translation", "rotation", "scale")):
            raise ValueError("matrix 与 TRS 不能并存")
        matrix = np.asarray(node["matrix"], dtype=np.float64).reshape(4, 4, order="F")
    else:
        translation = np.asarray(node.get("translation", [0, 0, 0]), dtype=np.float64)
        scale = np.asarray(node.get("scale", [1, 1, 1]), dtype=np.float64)
        rotation = np.asarray(node.get("rotation", [0, 0, 0, 1]), dtype=np.float64)
        if translation.shape != (3,) or scale.shape != (3,) or rotation.shape != (4,):
            raise ValueError("TRS 维度错误")
        norm = np.linalg.norm(rotation)
        if not np.isfinite(norm) or abs(norm - 1) > 1e-4:
            raise ValueError("旋转四元数必须为单位长度")
        x, y, z, w = rotation / norm
        basis = np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)],
                          [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)],
                          [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]])
        matrix = np.eye(4)
        matrix[:3, :3] = basis @ np.diag(scale)
        matrix[:3, 3] = translation
    if not np.isfinite(matrix).all() or not np.allclose(matrix[3], [0, 0, 0, 1]):
        raise ValueError("非法场景变换")
    if abs(np.linalg.det(matrix[:3, :3])) < 1e-20:
        raise ValueError("场景变换不可逆")
    return matrix


def read_glb(path, max_vertices=256, max_faces=512):
    """遍历默认场景；同节点共享 POSITION accessor 的面继续共享顶点。"""
    doc, binary = _parse(Path(path).read_bytes())
    scenes = doc.get("scenes", [])
    if "scene" not in doc and len(scenes) != 1:
        raise ValueError("无法唯一确定默认场景")
    scene = _item(scenes, doc.get("scene", 0))
    vertices, faces, visited = [], [], set()
    vertex_count, face_count = 0, 0
    stack = [(i, np.eye(4)) for i in reversed(scene.get("nodes", []))]
    while stack:
        node_id, parent = stack.pop()
        if node_id in visited:
            raise ValueError("场景节点循环或重复父级")
        visited.add(node_id)
        node = _item(doc.get("nodes", []), node_id)
        if "skin" in node or node.get("weights") or node.get("extensions"):
            raise ValueError("暂不支持节点蒙皮、形变或扩展")
        world = parent @ _transform(node)
        stack.extend((child, world) for child in reversed(node.get("children", [])))
        if "mesh" not in node:
            continue
        mesh = _item(doc.get("meshes", []), node["mesh"])
        if mesh.get("weights") or mesh.get("extensions"):
            raise ValueError("暂不支持网格形变或扩展")
        positions = {}
        for primitive in mesh.get("primitives", []):
            if primitive.get("mode", 4) != 4 or primitive.get("targets") or primitive.get("extensions"):
                raise ValueError("仅支持无扩展、无形变的 TRIANGLES")
            position_id = primitive["attributes"]["POSITION"]
            if position_id not in positions:
                v = _accessor(doc, binary, position_id, "VEC3").astype(np.float64)
                if vertex_count + len(v) > max_vertices:
                    raise ValueError("实际顶点数超出目标容量")
                positions[position_id] = (vertex_count, len(v))
                vertices.append(v @ world[:3, :3].T + world[:3, 3])
                vertex_count += len(v)
            start, count = positions[position_id]
            indices = np.arange(count) if "indices" not in primitive else _accessor(
                doc, binary, primitive["indices"], "SCALAR").ravel().astype(np.int64)
            if len(indices) % 3 or len(indices) == 0 or indices.min() < 0 or indices.max() >= count:
                raise ValueError("非法三角索引")
            face_count += len(indices) // 3
            if face_count > max_faces:
                raise ValueError("实际三角面数超出目标容量")
            f = indices.reshape(-1, 3) + start
            if np.linalg.det(world[:3, :3]) < 0:
                f = f[:, [0, 2, 1]]
            faces.append(f)
    if not faces:
        raise ValueError("默认场景无三角网格")
    return Mesh(np.concatenate(vertices), np.concatenate(faces)).validate()
