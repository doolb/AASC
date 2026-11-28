"""数据转换、下载完整性及划分测试，不访问外网。"""

import hashlib
import json
import struct

import numpy as np
import pytest

from meshcodec.glb import read_glb
from meshcodec.mesh import Mesh
from meshcodec.objaverse import DownloadCache, geometry_fingerprint, split_assets


def fixture_glb(path, mutation=None):
    # 位置使用交错缓冲，第四分量为哨兵，确保 byteStride 被正确解释。
    positions = np.array([[0, 0, 0, 99], [1, 0, 0, 99], [0, 1, 0, 99]], dtype="<f4")
    indices = np.array([0, 1, 2], dtype="<u2")
    binary = positions.tobytes() + indices.tobytes()
    doc = {"asset": {"version": "2.0"}, "buffers": [{"byteLength": len(binary)}],
           "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 48, "byteStride": 16},
                           {"buffer": 0, "byteOffset": 48, "byteLength": 6}],
           "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"},
                         {"bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"}],
           "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
           "nodes": [{"translation": [3, 2, 1], "children": [1]}, {"mesh": 0, "scale": [-2, 1, 1]}],
           "scenes": [{"nodes": [0]}], "scene": 0}
    if mutation:
        mutation(doc)
    header = json.dumps(doc).encode()
    header += b" " * (-len(header) % 4)
    binary += b"\0" * (-len(binary) % 4)
    raw = (struct.pack("<4sII", b"glTF", 2, 28 + len(header) + len(binary))
           + struct.pack("<II", len(header), 0x4E4F534A) + header
           + struct.pack("<II", len(binary), 0x004E4942) + binary)
    path.write_bytes(raw)
    return path


def test_scene_stride_mirror_and_shared_vertices(tmp_path):
    path = fixture_glb(tmp_path / "mesh.glb", lambda d: d["meshes"][0]["primitives"].append(
        {"attributes": {"POSITION": 0}, "indices": 1}))
    mesh = read_glb(path)
    np.testing.assert_allclose(mesh.vertices, [[3, 2, 1], [1, 2, 1], [3, 3, 1]])
    np.testing.assert_array_equal(mesh.faces, [[0, 2, 1], [0, 2, 1]])
    assert len(mesh.vertices) == 3  # 同一个位置 accessor 没有因材质分组重复展开。
    with pytest.raises(ValueError, match="容量"):
        read_glb(path, max_faces=1)


@pytest.mark.parametrize("mutate", [
    lambda d: d.update(animations=[{}]),
    lambda d: d.update(extensionsRequired=["KHR_draco_mesh_compression"]),
    lambda d: d["accessors"][0].update(sparse={}),
    lambda d: d["accessors"][1].update(count=6),
    lambda d: d["nodes"][1].update(children=[0]),
    lambda d: d["meshes"][0]["primitives"][0].update(mode=5),
    lambda d: d["nodes"][1].update(skin=0),
])
def test_unsupported_or_invalid_glb_rejected(tmp_path, mutate):
    with pytest.raises(ValueError):
        read_glb(fixture_glb(tmp_path / "mesh.glb", mutate))


def test_fingerprint_ignores_numbering_scale_and_split_groups():
    v = np.array([[0., 0, 0], [1, 0, 0], [0, 1, 0]])
    a = Mesh(v, np.array([[0, 1, 2]]))
    b = Mesh(v[[2, 0, 1]] * 4 + 7, np.array([[1, 2, 0]]))
    assert geometry_fingerprint(a) == geometry_fingerprint(b)
    records = [{"uid": str(i), "geometry_sha256": str(i // 2)} for i in range(20)]
    splits = split_assets(records)
    assert splits == split_assets(records)
    keys = [{r["geometry_sha256"] for r in rows} for rows in splits.values()]
    assert all(not keys[i] & keys[j] for i in range(3) for j in range(i))
    assert sum(map(len, splits.values())) == len(records)


def test_download_cache_corruption_and_limits(tmp_path):
    origin = tmp_path / "origin.bin"
    origin.write_bytes(b"original payload")
    cache = DownloadCache(tmp_path / "cache", 100)
    result = cache.fetch(origin.as_uri(), "asset.bin", 100)
    assert result.read_bytes() == origin.read_bytes()
    used = cache.used
    assert cache.fetch(origin.as_uri(), "asset.bin", 100) == result
    assert cache.used == used
    result.write_bytes(b"corruption")
    with pytest.raises(ValueError, match="SHA256"):
        cache.fetch(origin.as_uri(), "asset.bin", 100)
    with pytest.raises(ValueError, match="单文件"):
        cache.fetch(origin.as_uri(), "large.bin", 2)
    assert not (cache.root / "large.bin").exists()
    with pytest.raises(RuntimeError, match="总字节"):
        DownloadCache(tmp_path / "limited", 2).fetch(origin.as_uri(), "x.bin", 100)
    with pytest.raises(ValueError, match="越界"):
        cache.fetch(origin.as_uri(), "../outside", 100)
