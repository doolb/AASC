"""几何、属性与文件契约回归，不依赖预训练模型或GPU。"""

from dataclasses import replace
import json
from pathlib import Path
import subprocess
import sys

import pytest

from meshcodec.quad_postprocess import (QuadOptions, combine_triangles, load_protection, read_obj, sha256, write_obj)


def obj(tmp_path, points=None, extra="", faces=None):
    points = points or [(0, 0, 0), (2, 0, 0), (2, 1, 0), (0, 1, 0)]
    path = tmp_path / "input.obj"
    path.write_text("\n".join("v "+" ".join(map(str, p)) for p in points)+"\n"+extra+"\n"+
                    (faces or "f 1 2 3\nf 1 3 4")+"\n")
    return read_obj(path)


def test_rectangle_and_negative_indices_roundtrip(tmp_path):
    mesh = obj(tmp_path, extra="vt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nvn 0 0 1\nusemtl material",
               faces="f -4/1/1 -3/2/1 -2/3/1\nf -4/1/1 -2/3/1 -1/4/1")
    source = mesh.path.read_bytes()
    faces, report = combine_triangles(mesh)
    assert len(faces) == 1 and len(faces[0].corners) == 4
    assert report["before"]["triangle_equivalents"] == report["after"]["triangle_equivalents"] == 2
    output = tmp_path / "result.obj"
    write_obj(mesh, faces, output)
    restored = read_obj(output)
    assert restored.vertices == mesh.vertices and restored.texcoords == mesh.texcoords
    assert restored.faces[0].corners == faces[0].corners
    assert mesh.path.read_bytes() == source


@pytest.mark.parametrize("points", [
    [(0, 0, 0), (2, 0, 0), (2, 1, .5), (0, 1, 0)],
    [(0, 0, 0), (2, 0, 0), (.3, .3, 0), (0, 1, 0)],
    [(0, 0, 0), (2, 0, 0), (3, 1, 0), (1, 1, 0)],
    [(0, 0, 0), (10, 0, 0), (10, 1, 0), (0, 1, 0)],
])
def test_nonrectangular_or_folded_rejected(tmp_path, points):
    _, report = combine_triangles(obj(tmp_path, points))
    assert report["merged_pairs"] == 0


@pytest.mark.parametrize("state", ["usemtl other", "g other", "o other", "s 2"])
def test_face_state_boundaries(tmp_path, state):
    _, report = combine_triangles(obj(tmp_path, faces="f 1 2 3\n"+state+"\nf 1 3 4"))
    assert report["merged_pairs"] == 0


def test_uv_seam_and_internal_interpolation(tmp_path):
    mesh = obj(tmp_path, extra="vt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nvt .1 0",
               faces="f 1/1 2/2 3/3\nf 1/5 3/3 4/4")
    assert combine_triangles(mesh)[1]["rejected"]["uv_seam"] == 1
    mesh = obj(tmp_path, extra="vt 0 0\nvt 1 0\nvt .8 1\nvt 0 1",
               faces="f 1/1 2/2 3/3\nf 1/1 3/3 4/4")
    assert combine_triangles(mesh)[1]["rejected"]["uv_interpolation"] == 1


def test_normal_seam_and_explicit_hard_edge(tmp_path):
    mesh = obj(tmp_path, extra="vn 0 0 1\nvn 0 .1 .99", faces="f 1//1 2//1 3//1\nf 1//2 3//2 4//2")
    assert combine_triangles(mesh)[1]["rejected"]["normal_seam"] == 1
    mesh = obj(tmp_path, points=[(0, 0, 0), (2, 0, 0), (2, 1, .001), (0, 1, 0)], extra="s off")
    assert combine_triangles(mesh)[1]["rejected"]["explicit_flat_edge"] == 1
    assert combine_triangles(obj(tmp_path, extra="s off"))[1]["merged_pairs"] == 1


def test_nonmanifold_and_winding_region_protected(tmp_path):
    mesh = obj(tmp_path, points=[(0, 0, 0), (2, 0, 0), (2, 1, 0), (0, 1, 0), (1, .5, 1)],
               faces="f 1 2 3\nf 1 3 4\nf 1 3 5")
    faces, report = combine_triangles(mesh)
    assert report["input_has_topology_errors"] and len(faces) == 3
    assert report["before"]["nonmanifold"] == report["after"]["nonmanifold"]
    mesh = obj(tmp_path, faces="f 1 2 3\nf 1 4 3")
    assert combine_triangles(mesh)[1]["merged_pairs"] == 0


def test_protection_and_parts_are_source_bound(tmp_path):
    mesh = obj(tmp_path)
    edges = tmp_path / "edges.json"
    edges.write_text(json.dumps({"source_sha256": sha256(mesh.path), "edges": [[0, 2]]}))
    protected, _ = load_protection(mesh, edges)
    assert combine_triangles(mesh, protected_edges=protected)[1]["merged_pairs"] == 0
    assert combine_triangles(mesh, parts=["body"]*4)[1]["merged_pairs"] == 1
    assert combine_triangles(mesh, parts=["body", "body", "body", None])[1]["merged_pairs"] == 0
    parts = tmp_path / "parts.json"
    parts.write_text(json.dumps({"segmentation": {"source_sha256": "bad", "source_order": "obj-v-lines",
                                                  "vertex_parts": ["body"]*4}}))
    with pytest.raises(ValueError, match="SHA"):
        load_protection(mesh, parts_path=parts)


def test_grid_pairs_are_disjoint_and_deterministic(tmp_path):
    points = [(x, y, 0) for y in range(3) for x in range(3)]
    faces = []
    for y in range(2):
        for x in range(2):
            a = y*3+x+1
            faces += [f"f {a} {a+1} {a+4}", f"f {a} {a+4} {a+3}"]
    mesh = obj(tmp_path, points, faces="\n".join(faces))
    result, report = combine_triangles(mesh)
    assert report["merged_pairs"] == 4 and report == combine_triangles(mesh)[1]
    used = [v for pair in report["pairs"] for v in pair["source_faces"]]
    assert len(used) == len(set(used)) and all(len(f.corners) == 4 for f in result)


def test_invalid_input_and_configuration_fail(tmp_path):
    with pytest.raises(ValueError, match="重复面"):
        obj(tmp_path, faces="f 1 2 3\nf 3 2 1")
    with pytest.raises(ValueError, match="退化"):
        obj(tmp_path, points=[(0, 0, 0), (1, 0, 0), (2, 0, 0)], faces="f 1 2 3")
    with pytest.raises(ValueError, match="非负"):
        combine_triangles(obj(tmp_path), replace(QuadOptions(), max_planarity=float("nan")))


def test_cli_without_models_and_refuses_overwrite(tmp_path):
    mesh = obj(tmp_path, extra="mtllib material.mtl")
    output = tmp_path / "result"
    # -S禁用site-packages，证明合面入口没有暗中依赖numpy/torch/Blender。
    command = [sys.executable, "-S", str(Path(__file__).resolve().parents[1]/"quadify_meshflow.py"),
               "--input", str(mesh.path), "--output", str(output)]
    result = subprocess.run(command, capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stderr
    report = json.loads((output/"report.json").read_text())
    assert report["merged_pairs"] == 1 and report["export_readback_passed"]
    assert str(tmp_path/"material.mtl") in (output/"mixed.obj").read_text()
    previous = (output/"mixed.obj").read_bytes()
    assert subprocess.run(command, capture_output=True, timeout=30).returncode == 1
    assert (output/"mixed.obj").read_bytes() == previous
