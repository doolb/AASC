"""CPU离线修复入口：只消费解码张量，参考网格在修复落盘后才用于评估。"""

import argparse
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import resource
import sys
import time
import traceback

import numpy as np
import torch

from meshcodec.mesh import read_mesh
from meshcodec.meshflow_repair import RepairOptions, repair_prediction


def sha(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def save_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def _options(args, config):
    # 可学习tau不能凭配置初值还原，必须提供实际阈值。
    cfg = {}
    if config:
        try:
            import yaml
        except ImportError as exc:
            raise RuntimeError("读取官方配置需要可选依赖PyYAML，请使用已有兼容环境") from exc
        cfg = yaml.safe_load(config.read_text())["system"]["mesh_model"]
    if cfg.get("use_learnable_tau", False) and args.tau is None:
        raise ValueError("配置使用可学习tau，请显式提供权重中的实际--tau")
    return RepairOptions(topology_mode=args.topology, tau=args.tau if args.tau is not None else cfg.get("init_tau", .6),
                         adjacency_rescale=args.adjacency_rescale if args.adjacency_rescale is not None else cfg.get("adjacency_emb_rescale", 1.0),
                         candidate_margin=args.candidate_margin, candidate_limit=args.candidate_limit,
                         edge_limit=args.edge_limit, time_limit=args.time_limit)


def _export(vertices, faces, folder, stem):
    try:
        import trimesh
    except ImportError as exc:
        raise RuntimeError("OBJ/GLB导出需要可选依赖trimesh，请使用已有兼容环境") from exc
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.export(folder / (stem + ".obj"))
    mesh.export(folder / (stem + ".glb"))


def _preview(meshes, path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection
    points = np.concatenate([m[0] for m in meshes])
    center = (points.min(0) + points.max(0)) / 2
    radius = max(float(np.ptp(points, axis=0).max()) * .55, 1e-10)
    views = [(0, -90, "Front"), (0, 0, "Side"), (90, -90, "Top"), (0, 90, "Back"), (25, -55, "Oblique")]
    fig = plt.figure(figsize=(15, 18))
    for row, (elev, azim, view) in enumerate(views):
        for col, (vertices, faces, label) in enumerate(meshes):
            axis = fig.add_subplot(5, 3, row * 3 + col + 1, projection="3d")
            axis.add_collection3d(Poly3DCollection(vertices[faces], facecolor=["#7bc3df", "#eab672", "#8ccb89"][col],
                                                 edgecolor="#333333", linewidth=.13))
            axis.set(xlim=(center[0] - radius, center[0] + radius), ylim=(center[1] - radius, center[1] + radius),
                     zlim=(center[2] - radius, center[2] + radius))
            axis.set_box_aspect((1, 1, 1))
            axis.view_init(elev, azim)
            axis.set_axis_off()
            axis.set_title(f"{view}: {label}\n{len(vertices)}v / {len(faces)}f", fontsize=9)
    fig.suptitle("MeshVAE decoded output | Original source / Baseline / Structured extraction | Fixed coordinates")
    fig.tight_layout(rect=(0, 0, 1, .98))
    fig.savefig(path, dpi=110)
    plt.close(fig)


def _face_set(faces):
    return {tuple(sorted(map(int, face))) for face in faces}


def _evaluate(source_path, baseline_path, result, folder, preview):
    """评估器与修复器分离；源码面仅在输出生成以后读取。"""
    from meshcodec.meshvae_run import surface_metrics
    source = read_mesh(source_path)
    original_baseline = read_mesh(baseline_path)
    target = dict(vertices=torch.tensor(source.vertices, dtype=torch.float32), faces=torch.tensor(source.faces, dtype=torch.long))
    vertices, faces = result["vertices"], result["faces"]
    before_faces = result["baseline_faces"]
    report = dict(source_sha256=sha(source_path), reference_used_for_repair=False,
                  baseline_face_set_matches_archive=_face_set(before_faces) == _face_set(original_baseline.faces),
                  baseline_coordinates_match_archive=bool(np.allclose(vertices, original_baseline.vertices, atol=1e-7)),
                  coordinates_unchanged=True)
    if not report["baseline_face_set_matches_archive"] or not report["baseline_coordinates_match_archive"]:
        raise ValueError("CPU复算基线与归档不一致，不可比较修复效果")
    expected, actual = _face_set(source.faces), _face_set(faces)
    report.update(extra_reference_faces=len(actual - expected), missing_reference_faces=len(expected - actual))
    report["before_surface"] = surface_metrics(vertices, before_faces, target)
    report["after_surface"] = surface_metrics(vertices, faces, target)
    if preview:
        _preview([(source.vertices, source.faces, "Source (preprocessed)"),
                  (vertices, before_faces, "VAE baseline"), (vertices, faces, "Structured candidate")], folder / "five-views.png")
    return report


def _run(decoded, folder, options, archived=None, preview=True):
    folder.mkdir(parents=True, exist_ok=False)
    start = time.monotonic()
    pred = torch.load(decoded, map_location="cpu", weights_only=True)
    result = repair_prediction(pred, options)
    row = {key: value for key, value in result.items() if not isinstance(value, np.ndarray)}
    row.update(decoded_sha256=sha(decoded), repair_seconds=time.monotonic() - start)
    # 先保存独立修复结果，再读取任何原始参考网格，避免监督信息泄漏。
    if len(result["faces"]):
        stem = "repaired-normalized" if result["status"] in ("repaired", "unchanged") else "failed-candidate-normalized"
        _export(result["vertices"], result["faces"], folder, stem)
    save_json(folder / "repair.json", row)
    if archived is None or "before" not in result:
        return row
    for key in ("triangles", "nonmanifold_edges", "boundary_edges", "winding_conflict_edges"):
        if row["before"][key] != archived["output"][key]:
            raise ValueError(f"CPU原版提取复算与归档报告不一致：{key}")
    if not len(result["faces"]):
        return row
    normalization = archived["normalization"]
    center, radius = np.asarray(normalization["center"]), normalization["radius"]
    mapped = result["vertices"] * radius + center
    stem = "repaired-original-scale" if result["status"] in ("repaired", "unchanged") else "failed-candidate-original-scale"
    _export(mapped, result["faces"], folder, stem)
    source = decoded.parent.parent / "source-preprocessed-normalized.obj"
    row["evaluation"] = _evaluate(source, decoded.parent / "reconstructed-normalized.obj", result, folder, preview)
    save_json(folder / "report.json", row)
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="单个decoded.pt或既有诊断result目录")
    parser.add_argument("--output", type=Path, required=True, help="新的输出目录，不覆盖已有产物")
    parser.add_argument("--topology", choices=["closed", "open"], required=True)
    parser.add_argument("--config", type=Path)
    parser.add_argument("--tau", type=float)
    parser.add_argument("--adjacency-rescale", type=float)
    parser.add_argument("--candidate-margin", type=float, default=.2)
    parser.add_argument("--candidate-limit", type=int, default=50000)
    parser.add_argument("--edge-limit", type=int, default=50000)
    parser.add_argument("--time-limit", type=float, default=60)
    parser.add_argument("--no-preview", action="store_true")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("输出目录已存在，请使用新目录以保留历史结果")
    torch.set_num_threads(2)
    batch = args.input.is_dir()
    config = args.config or (args.input / "config.yaml" if batch else None)
    options = _options(args, config)
    manifest = json.loads((args.input / "report.json").read_text()) if batch else None
    records = manifest["samples"] if batch else [None]
    args.output.mkdir(parents=True)
    report = dict(options=asdict(options), training=False, device="cpu", reference_used_for_repair=False,
                  source_config_sha256=sha(config) if config else None, samples=[],
                  source_hashes={str(p): sha(p) for p in (Path(__file__), Path(__file__).parent / "meshcodec/meshflow_repair.py")})
    start = time.monotonic()
    for sample in records:
        name, mode = (sample["id"], sample["mode"]) if sample else ("single", "decoded")
        decoded = args.input / name / mode / "decoded.pt" if batch else args.input
        folder = args.output / name / mode
        try:
            row = _run(decoded, folder, options, sample, preview=not args.no_preview and mode == "fp16-mean")
        except Exception:
            row = dict(status="error", exception=traceback.format_exc())
            folder.mkdir(parents=True, exist_ok=True)
            save_json(folder / "error.json", row)
        row.update(id=name, mode=mode)
        report["samples"].append(row)
        report["seconds"] = time.monotonic() - start
        report["peak_rss_mib"] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
        save_json(args.output / "report.json", report)
        print(json.dumps({key: row[key] for key in ("id", "mode", "status", "before", "after", "solver") if key in row}, ensure_ascii=False), flush=True)
    files = sorted(p for p in args.output.rglob("*") if p.is_file())
    save_json(args.output / "SHA256SUMS.json", {str(p.relative_to(args.output)): sha(p) for p in files})
    return int(any(row["status"] not in ("repaired", "unchanged") for row in report["samples"]))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, RuntimeError, FileNotFoundError) as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(2)
