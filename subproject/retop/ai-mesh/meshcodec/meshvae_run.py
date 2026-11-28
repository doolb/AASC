"""独立 MeshVAE 训练、编码、无原件解码和诚实的自由重建评估。"""

import argparse
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import random
import time

import numpy as np
from safetensors.torch import load_file, save_file
import torch

from .mesh import Mesh, prepare, quality, read_mesh, write_obj
from .meshvae import MeshVAE, MeshVAEConfig, extract, objective, topology, training_labels


FORMAT = "independent-meshvae-v1"


def write_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def identity(config, weight_hash):
    return hashlib.sha256((json.dumps(config, sort_keys=True) + weight_hash).encode()).hexdigest()


def save_model(path, model, training):
    path = Path(path)
    path.mkdir(parents=True, exist_ok=False)
    weights = path / "model.safetensors"
    save_file({k: v.detach().cpu().contiguous() for k, v in model.state_dict().items()}, str(weights))
    config = asdict(model.config)
    checksum = digest(weights)
    manifest = {"format": FORMAT, "config": config, "weights_sha256": checksum,
                "codec_id": identity(config, checksum), "training": training}
    write_json(path / "manifest.json", manifest)
    return manifest


def load_model(path, device="cpu"):
    path = Path(path)
    manifest = json.loads((path / "manifest.json").read_text())
    checksum = digest(path / "model.safetensors")
    if manifest["format"] != FORMAT or checksum != manifest["weights_sha256"]:
        raise ValueError("MeshVAE checkpoint 格式或权重哈希不匹配")
    if identity(manifest["config"], checksum) != manifest["codec_id"]:
        raise ValueError("MeshVAE 配置与身份不匹配")
    model = MeshVAE(MeshVAEConfig(**manifest["config"])).to(device)
    model.load_state_dict(load_file(str(path / "model.safetensors"), device=str(device)), strict=True)
    return model.eval(), manifest


def save_latent(path, model, manifest, batch):
    with torch.inference_mode():
        encoding = model.encode(topology(batch), sample=False)
    metadata = {"format": FORMAT, "codec_id": manifest["codec_id"], "transform": batch["transform"],
                "coverage": batch["coverage"], "posterior": "mean"}
    with Path(path).open("xb") as stream:
        np.savez_compressed(stream, z=encoding["z"].cpu().numpy(), metadata=np.array(json.dumps(metadata)))
    return metadata


def load_latent(path, manifest, device="cpu"):
    with np.load(path, allow_pickle=False) as archive:
        if set(archive.files) != {"z", "metadata"}:
            raise ValueError("latent 仅允许 z/metadata，禁止嵌入源网格")
        metadata = json.loads(str(archive["metadata"]))
        z = torch.tensor(archive["z"], dtype=torch.float32, device=device)
    if metadata.get("format") != FORMAT or metadata.get("codec_id") != manifest["codec_id"]:
        raise ValueError("latent 与模型身份不匹配")
    transform = metadata["transform"]
    center = np.asarray(transform["center"])
    scale = transform["scale"]
    if center.shape != (3,) or not np.isfinite(center).all() or not np.isfinite(scale) or scale <= 0:
        raise ValueError("latent 坐标变换无效")
    return z, metadata


def surface_points(vertices, faces, samples=1024):
    """面积采样只用于评估表面，不替代编码输入，也不声称精确 Hausdorff。"""
    if len(faces) == 0:
        return None
    points = vertices[faces]
    area = torch.linalg.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]).norm(dim=-1)
    if not torch.isfinite(area).all() or float(area.sum()) <= 1e-12:
        return None
    generator = torch.Generator(device=vertices.device).manual_seed(42)
    chosen = torch.multinomial(area, samples, replacement=True, generator=generator)
    uv = torch.rand((samples, 2), generator=generator, device=vertices.device)
    root = uv[:, 0].sqrt()
    weights = torch.stack((1 - root, root * (1 - uv[:, 1]), root * uv[:, 1]), dim=-1)
    return (points[chosen] * weights[..., None]).sum(1)


def surface_metrics(pred_vertices, pred_faces, target):
    v = torch.tensor(pred_vertices, dtype=torch.float32)
    f = torch.tensor(pred_faces, dtype=torch.long)
    predicted = surface_points(v, f)
    truth = surface_points(target["vertices"].cpu(), target["faces"].cpu())
    if predicted is None or truth is None:
        return {"surface_sample_count": 1024, "surface_distance": None}
    forward = point_surface_distance(predicted, target["vertices"].cpu(), target["faces"].cpu())
    backward = point_surface_distance(truth, v, f)
    diagonal = torch.linalg.vector_norm(target["vertices"].amax(0) - target["vertices"].amin(0)).cpu()
    return {"surface_sample_count": 1024, "surface_distance": "area_samples_to_triangle_surface_not_exact_Hausdorff",
            "surface_mean_over_diagonal": float((forward.mean() + backward.mean()) / (2 * diagonal)),
            "surface_p95_over_diagonal": float(torch.maximum(forward.quantile(.95), backward.quantile(.95)) / diagonal)}


def point_surface_distance(points, vertices, faces):
    """分块求采样点到完整三角表面的距离，避免点云采样密度形成误差底噪。"""
    if not len(faces):
        raise ValueError("点到表面距离需要非空三角面")
    triangles = vertices[faces]
    results = []
    for query in points.split(64):
        best = query.new_full((len(query),), torch.inf)
        for tri in triangles.split(512):
            a, b, c = tri.unbind(1)
            ab, ac = b - a, c - a
            ap = query[:, None] - a[None]
            d00, d01, d11 = ab.square().sum(-1), (ab * ac).sum(-1), ac.square().sum(-1)
            d20, d21 = (ap * ab).sum(-1), (ap * ac).sum(-1)
            denominator = d00 * d11 - d01.square()
            safe = denominator.clamp_min(1e-20)
            beta = (d11 * d20 - d01 * d21) / safe
            gamma = (d00 * d21 - d01 * d20) / safe
            inside = (beta >= 0) & (gamma >= 0) & (beta + gamma <= 1) & (denominator > 1e-20)
            normal = torch.linalg.cross(ab, ac)
            plane = (ap * normal).sum(-1).square() / normal.square().sum(-1).clamp_min(1e-20)
            edge_min = torch.full_like(plane, torch.inf)
            for start, end in ((a, b), (b, c), (c, a)):
                direction = end - start
                delta = query[:, None] - start[None]
                t = ((delta * direction).sum(-1) / direction.square().sum(-1).clamp_min(1e-20)).clamp(0, 1)
                squared = (delta - t[..., None] * direction).square().sum(-1)
                edge_min = torch.minimum(edge_min, squared)
            distance = torch.where(inside, plane, edge_min).amin(1)
            best = torch.minimum(best, distance)
        results.append(best.clamp_min(0).sqrt())
    return torch.cat(results)


def compare_faces(faces, valid_slots, target_faces):
    slots = np.asarray(valid_slots, dtype=np.int64)
    predicted = {tuple(sorted(row)) for row in slots[faces].tolist()}
    expected = {tuple(sorted(row)) for row in target_faces.cpu().tolist()}
    overlap = len(predicted & expected)
    return {"canonical_face_precision": overlap / max(len(predicted), 1),
            "canonical_face_recall": overlap / max(len(expected), 1),
            "face_metric_note": "按规范顶点槽位比较，仅适用于当前自重建索引对齐"}


@torch.no_grad()
def evaluate(model, batch, output=None):
    model.eval()
    data = topology(batch)
    encoding = model.encode(data, sample=False)
    pred = model.decode(encoding["z"])
    report = {"coordinate_mse": float((pred["vertices"][:len(data["vertices"])] - data["vertices"]).square().mean()),
              "latent_shape": list(encoding["z"].shape), "coverage": encoding["coverage"],
              "generalization_validated": False}
    try:
        vertices, faces, extraction = extract(model, pred)
    except ValueError as exc:
        report.update({"status": "extraction_failed", "error": str(exc)})
        return report
    report.update(extraction)
    report["quality"] = quality(Mesh(vertices, faces), len(data["faces"]))
    report["used_vertices"] = len(np.unique(faces))
    report["unused_vertices"] = len(vertices) - report["used_vertices"]
    report.update(compare_faces(faces, extraction["valid_slots"], data["faces"]))
    report.update(surface_metrics(vertices, faces, data))
    if report["surface_distance"] is not None:
        report["quality"]["untested"] = ["exact_surface_distance" if name == "surface_distance" else name
                                           for name in report["quality"]["untested"]]
    if output is not None:
        transform = batch["transform"]
        world = Mesh(vertices * transform["scale"] + np.asarray(transform["center"]), faces)
        write_obj(output, world)
    return report


def train(config, inputs, output, epochs=200, lr=0.001, device="cpu", seed=42, interval=100,
          kl_weight=1e-5, warmup=50):
    if epochs < 1 or interval < 1 or warmup < 0 or not math_finite_positive(lr):
        raise ValueError("epochs/interval/lr 必须为正，warmup 非负")
    if not np.isfinite(kl_weight) or kl_weight < 0:
        raise ValueError("KL 权重必须有限且非负")
    output = Path(output)
    if output.exists():
        raise FileExistsError("拒绝覆盖已有 MeshVAE 实验")
    torch.manual_seed(seed)
    rng = random.Random(seed)
    model = MeshVAE(config).to(device)
    batches = [prepare(read_mesh(p), device) for p in inputs]
    if not batches:
        raise ValueError("至少需要一件训练资产")
    if any(len(b["vertices"]) > config.max_vertices for b in batches):
        raise ValueError("输入超出容量，未截断或减面")
    data = [topology(batch) for batch in batches]
    labels = [training_labels(row, seed) for row in data]
    output.mkdir(parents=True)
    provenance = [{"name": Path(p).name, "sha256": digest(p)} for p in inputs]
    settings = {"format": FORMAT, "config": asdict(config), "parameters": sum(p.numel() for p in model.parameters()),
                "epochs": epochs, "lr": lr, "seed": seed, "device": device, "kl_weight": kl_weight,
                "kl_warmup_epochs": warmup, "samples": provenance, "purpose": "training_set_reconstruction_only",
                "generalization_validated": False, "torch_version": str(torch.__version__)}
    write_json(output / "settings.json", settings)
    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=.001)
    history = []
    started = time.monotonic()
    if torch.device(device).type == "cuda":
        torch.cuda.reset_peak_memory_stats(device)
    for epoch in range(1, epochs + 1):
        model.train()
        order = list(range(len(data)))
        rng.shuffle(order)
        metrics = []
        beta = kl_weight * min(1., epoch / max(warmup, 1))
        for index in order:
            optimizer.zero_grad(set_to_none=True)
            loss, terms = objective(model, data[index], labels[index], beta)
            if not torch.isfinite(loss):
                raise FloatingPointError("MeshVAE 损失非有限")
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1., error_if_nonfinite=True)
            optimizer.step()
            metrics.append({"loss": float(loss.detach()), **{k: float(v.detach()) for k, v in terms.items()}})
        record = {"epoch": epoch, "beta": beta, "seconds": time.monotonic() - started,
                  **{k: sum(r[k] for r in metrics) / len(metrics) for k in metrics[0]}}
        history.append(record)
        if epoch == 1 or epoch % 10 == 0 or epoch == epochs:
            print(json.dumps(record), flush=True)
        if epoch % interval != 0 and epoch != epochs:
            continue
        current = output / f"epoch-{epoch:04d}"
        manifest = save_model(current, model, {**settings, "completed_epochs": epoch, "optimizer_state_saved": False})
        results = []
        for index, batch in enumerate(batches):
            path = current / f"{index:04d}-{Path(inputs[index]).stem}"
            result = evaluate(model, batch, path.with_suffix(".obj"))
            save_latent(path.with_suffix(".npz"), model, manifest, batch)
            result["source"] = provenance[index]
            results.append(result)
        write_json(current / "evaluation.json", results)
        write_json(output / "history.json", history)
        print(json.dumps({"checkpoint": current.name, "evaluation": results}), flush=True)
    cuda = torch.device(device).type == "cuda"
    state = {"complete": True, "epochs": epochs, "elapsed_seconds": time.monotonic() - started,
             "last_checkpoint": current.name, "parameters": settings["parameters"],
             "initial_loss": history[0]["loss"], "final_loss": history[-1]["loss"],
             "peak_allocated_bytes": torch.cuda.max_memory_allocated(device) if cuda else None,
             "peak_reserved_bytes": torch.cuda.max_memory_reserved(device) if cuda else None,
             "generalization_validated": False}
    write_json(output / "run.json", state)
    return state


def math_finite_positive(value):
    return np.isfinite(value) and value > 0


def run_train(args):
    config = MeshVAEConfig(**json.loads(Path(args.config).read_text()))
    return train(config, args.input, args.output, args.epochs, args.lr, args.device, args.seed,
                 args.interval, args.kl_weight, args.warmup)


def run_encode(args):
    model, manifest = load_model(args.checkpoint, args.device)
    batch = prepare(read_mesh(args.input), args.device)
    return save_latent(args.output, model, manifest, batch)


def run_decode(args):
    model, manifest = load_model(args.checkpoint, args.device)
    z, metadata = load_latent(args.input, manifest, args.device)
    with torch.inference_mode():
        vertices, faces, extraction = extract(model, model.decode(z))
    transform = metadata["transform"]
    mesh = Mesh(vertices * transform["scale"] + np.asarray(transform["center"]), faces)
    report = {"extraction": extraction, "quality": quality(mesh, metadata["coverage"]["input_triangles"]),
              "codec_id": manifest["codec_id"], "source_required": False, "generalization_validated": False}
    report_path = Path(str(args.output) + ".json")
    if Path(args.output).exists() or report_path.exists():
        raise FileExistsError("拒绝覆盖已有解码结果")
    write_obj(args.output, mesh)
    write_json(report_path, report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--threads", type=int, default=2)
    commands = parser.add_subparsers(dest="command", required=True)
    training = commands.add_parser("train")
    training.add_argument("--config", required=True)
    training.add_argument("--input", nargs="+", required=True)
    training.add_argument("--output", required=True)
    training.add_argument("--epochs", type=int, default=200)
    training.add_argument("--lr", type=float, default=.001)
    training.add_argument("--interval", type=int, default=100)
    training.add_argument("--seed", type=int, default=42)
    training.add_argument("--kl-weight", type=float, default=1e-5)
    training.add_argument("--warmup", type=int, default=50)
    for name in ("encode", "decode"):
        command = commands.add_parser(name)
        command.add_argument("--checkpoint", required=True)
        command.add_argument("--input", required=True)
        command.add_argument("--output", required=True)
    args = parser.parse_args()
    try:
        torch.set_num_threads(args.threads)
        handlers = {"train": run_train, "encode": run_encode, "decode": run_decode}
        print(json.dumps(handlers[args.command](args), ensure_ascii=False), flush=True)
    except (ValueError, OSError, RuntimeError, KeyError) as exc:
        parser.exit(1, str(exc) + "\n")


if __name__ == "__main__":
    main()
