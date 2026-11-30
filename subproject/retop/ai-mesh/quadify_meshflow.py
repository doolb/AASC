"""MeshFlow末端OBJ合面入口；不需要模型权重或GPU。"""

import argparse
from dataclasses import asdict
import json
from pathlib import Path
import shutil
import sys
import tempfile
import time

from meshcodec.quad_postprocess import (ObjMesh, QuadOptions, combine_triangles, load_protection,
                                        read_obj, sha256, write_obj)


def preview(mesh, faces, reference, output):
    """原高模仅在生成完成后用于展示，三列使用相同范围与相机。"""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection

    source = read_obj(reference)
    all_points = source.vertices + mesh.vertices
    bounds = [(min(p[k] for p in all_points), max(p[k] for p in all_points)) for k in range(3)]
    center = [(low+high)/2 for low, high in bounds]
    radius = max(high-low for low, high in bounds)*0.55
    panels = [(source, source.faces, "Original source", "#83bcd3"),
              (mesh, mesh.faces, "Input candidate", "#e4bc7a"),
              (mesh, faces, "Mixed quad candidate", "#90c595")]
    views = [(0, -90, "Front"), (0, 0, "Side"), (90, -90, "Top"), (0, 90, "Back"), (25, -55, "Oblique")]
    figure = plt.figure(figsize=(15, 20))
    try:
        for row, (elev, azim, title) in enumerate(views):
            for column, (item, polygons, label, color) in enumerate(panels):
                axis = figure.add_subplot(5, 3, row*3+column+1, projection="3d")
                points = [[item.vertices[v] for v in face.vertices] for face in polygons]
                axis.add_collection3d(Poly3DCollection(points, facecolor=color, edgecolor="#333333", linewidth=.18))
                axis.set(xlim=(center[0]-radius, center[0]+radius), ylim=(center[1]-radius, center[1]+radius),
                         zlim=(center[2]-radius, center[2]+radius))
                axis.set_box_aspect((1, 1, 1))
                axis.view_init(elev, azim)
                axis.set_axis_off()
                axis.set_title(f"{title}: {label}\n{len(item.vertices)}v / {len(polygons)} polygons", fontsize=9)
        figure.tight_layout()
        figure.savefig(output, dpi=110)
    finally:
        plt.close(figure)


def run(args):
    destination = Path(args.output)
    if destination.exists():
        raise FileExistsError("输出目录已存在，拒绝覆盖")
    if args.preview and not args.reference:
        raise ValueError("五视图需要--reference原高模路径，仅用于展示")
    options = QuadOptions(**{name: getattr(args, name) for name in QuadOptions.__dataclass_fields__})
    started = time.monotonic()
    source_sha = sha256(args.input)
    mesh = read_obj(args.input)
    protected, parts = load_protection(mesh, args.protected_edges, args.parts)
    faces, report = combine_triangles(mesh, options, protected, parts)
    report.update(input=str(Path(args.input).resolve()), source_sha256=source_sha, options=asdict(options),
                  processing_seconds=time.monotonic()-started,
                  protection={"edges_sha256": sha256(args.protected_edges) if args.protected_edges else None,
                              "parts_sha256": sha256(args.parts) if args.parts else None})
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = Path(tempfile.mkdtemp(prefix=".quadify-", dir=destination.parent))
    try:
        output = temporary / "mixed.obj"
        write_obj(mesh, faces, output)
        restored = read_obj(output)
        # 实际导出回读，不只验证内存结构；声明数量及角点属性同样不能丢。
        if (restored.vertices != mesh.vertices or restored.texcoords != mesh.texcoords or restored.normals != mesh.normals
                or [(f.corners, f.state) for f in restored.faces] != [(f.corners, f.state) for f in faces]):
            raise ValueError("OBJ回读的坐标/角点属性/状态不一致")
        if sha256(args.input) != source_sha:
            raise ValueError("处理期间输入文件改变，未发布输出")
        report.update(output_sha256=sha256(output), export_readback_passed=True,
                      material_resources="mtllib重定位到源资源绝对路径，未打包贴图")
        if args.preview:
            preview(mesh, faces, args.reference, temporary / "five-views.png")
            report["preview_reference_sha256"] = sha256(args.reference)
            report["reference_used_by_merge"] = False
        report["total_seconds"] = time.monotonic()-started
        (temporary / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)+"\n",
                                               encoding="utf-8")
        temporary.rename(destination)
    except Exception:
        shutil.rmtree(temporary)
        raise
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True, help="新的输出目录")
    parser.add_argument("--protected-edges", help="绑定源SHA的JSON，edges使用原OBJ零基顶点索引")
    parser.add_argument("--parts", help="同源Qwen识别结果JSON或segmentation对象")
    parser.add_argument("--reference", help="原高模，只用于五视图")
    parser.add_argument("--preview", action="store_true")
    for name, default in asdict(QuadOptions()).items():
        parser.add_argument("--"+name.replace("_", "-"), type=float, default=default)
    args = parser.parse_args(argv)
    try:
        report = run(args)
        print(json.dumps({key: value for key, value in report.items() if key != "pairs"}, ensure_ascii=False, indent=2))
    except (ValueError, OSError, RuntimeError, ImportError, KeyError, TypeError) as error:
        print(f"错误：{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
