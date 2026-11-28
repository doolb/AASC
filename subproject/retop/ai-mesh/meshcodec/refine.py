"""完整 codec 的几何再训练；周期权重 warm start，不冒充优化器精确恢复。"""

import argparse
from collections import Counter
import json
from pathlib import Path
import random
import time

import numpy as np
import torch

from .geometry_loss import geometry_terms, reconstruction_objective
from .config import CodecConfig
from .mesh import Mesh, quality, write_obj
from .model import MeshCodec
from .storage import digest, json_text, load_checkpoint, save_checkpoint
from .train import read_dataset


def average(rows):
    return {key: sum(row[key] for row in rows) / len(rows) for key in rows[0]}


def evaluate(model, samples, coverage_weight=10.0, bounds_weight=2.0, global_count=None, export=None):
    """真实数量条件损失与自由数量解码分别报告，失败候选不修补、不筛除。"""
    previous_training = model.training
    model.eval()
    rows = []
    try:
        with torch.inference_mode():
            for index, (source, target, labels) in enumerate(samples):
                encoding = model.encode(source, global_count)
                loss, terms = reconstruction_objective(model, encoding, target, labels, coverage_weight, bounds_weight)
                vertices = int(encoding["vertex_count_logits"].argmax()) + 3
                faces = int(encoding["face_count_logits"].argmax()) + 1
                predicted = model.decode(encoding["mesh_latents"], vertices, faces)
                free_geometry = geometry_terms(predicted["vertices"], target["vertices"])
                normalized = Mesh(predicted["vertices"].cpu().numpy(), predicted["faces"].cpu().numpy())
                report = quality(normalized, len(target["faces"]))
                if vertices != len(target["vertices"]):
                    report["errors"].append("重建顶点数与目标不一致")
                    report["status"] = "failed_basic_checks"
                path = Path(samples.entries[index][0])
                row = {"source": path.name, "source_sha256": digest(path),
                       "metrics": {"objective": float(loss), **{k: float(v) for k, v in terms.items()},
                                   "free_point_coverage": float(free_geometry["point_coverage"]),
                                   "free_bounds": float(free_geometry["bounds"]),
                                   "vertex_count_error": abs(vertices - len(target["vertices"])),
                                   "face_count_error": abs(faces - len(target["faces"]))},
                       "target_vertices": len(target["vertices"]), "target_faces": len(target["faces"]),
                       "predicted_vertices": vertices, "predicted_faces": faces, "quality": report}
                rows.append(row)
                if export is not None:
                    destination = Path(export) / f"{index:04d}-{path.stem}.obj"
                    transform = source["transform"]
                    world = Mesh(normalized.vertices * transform["scale"] + np.asarray(transform["center"]), normalized.faces)
                    write_obj(destination, world)
                    Path(str(destination) + ".quality.json").write_text(json_text(report), encoding="utf-8")
    finally:
        model.train(previous_training)
    return {"mean": average([row["metrics"] for row in rows]), "samples": rows,
            "basic_checks": dict(Counter(row["quality"]["status"] for row in rows)),
            "sample_count": len(rows), "global_count": model.config.resolve_count(global_count),
            "generalization_validated": False}


def write_json(path, document):
    Path(path).write_text(json_text(document) + "\n", encoding="utf-8")


def refine(checkpoint, dataset, validation, output, epochs=100, learning_rate=0.0003,
           coverage_weight=10.0, bounds_weight=2.0, interval=10, device="cpu", seed=42, on_snapshot=None, config=None):
    """每个快照可用旧 CLI 推理，也可作为新优化器的全量训练起点。"""
    if type(epochs) is not int or epochs < 1 or type(interval) is not int or interval < 1:
        raise ValueError("epochs/interval 必须为正整数")
    values = (learning_rate, coverage_weight, bounds_weight)
    if not all(np.isfinite(v) for v in values) or learning_rate <= 0 or min(coverage_weight, bounds_weight) < 0:
        raise ValueError("学习率必须为正，损失权重必须非负且有限")
    output = Path(output)
    if output.exists():
        raise FileExistsError("拒绝覆盖已有再训练实验")
    torch.manual_seed(seed)
    rng = random.Random(seed)
    if (checkpoint is None) == (config is None):
        raise ValueError("checkpoint 与 config 必须且只能提供一个")
    base = {"codec_id": None, "training": {"global_counts_seen": []}}
    if checkpoint is not None:
        model, base = load_checkpoint(checkpoint, device)
    else:
        model = MeshCodec(config).to(device)
        count_count = len(config.global_counts) if config.attention_mode == "latent_global" else 1
        if min(epochs, interval) < count_count:
            raise ValueError("从零训练的总轮数和首快照间隔必须覆盖全部全局 token 档位")
    if "adapter" in base:
        raise ValueError("本入口只支持完整 codec，不接受 LoRA adapter")
    samples, provenance, supervision, modes = read_dataset(dataset, model.config, device)
    heldout, val_provenance, _, _ = read_dataset(validation, model.config, device)
    training_hashes = {row[key] for row in provenance for key in ("source_sha256", "target_sha256")}
    validation_hashes = {row[key] for row in val_provenance for key in ("source_sha256", "target_sha256")}
    if training_hashes & validation_hashes:
        raise ValueError("训练与验证资产内容重叠，拒绝训练")
    output.mkdir(parents=True)
    settings = {"base_codec_id": base["codec_id"], "epochs": epochs, "learning_rate": learning_rate,
                "coverage_weight": coverage_weight, "bounds_weight": bounds_weight, "interval": interval,
                "seed": seed, "device": device, "dataset_sha256": digest(dataset),
                "validation_sha256": digest(validation),
                "resume_kind": "full_weights_new_optimizer" if checkpoint is not None else "random_initialization",
                "parameters": sum(p.numel() for p in model.parameters()), "config": model.config.to_dict()}
    write_json(output / "settings.json", settings)
    initial = evaluate(model, heldout, coverage_weight, bounds_weight)
    write_json(output / "baseline-validation.json", initial)
    print(json_text({"baseline_validation": initial["mean"], "basic_checks": initial["basic_checks"]}), flush=True)
    optimizer = torch.optim.AdamW(model.parameters(), lr=learning_rate, weight_decay=0.001)
    counts = model.config.global_counts if model.config.attention_mode == "latent_global" else (None,)
    seen = set(base["training"]["global_counts_seen"])
    trained_now = set()
    cuda = torch.device(device).type == "cuda"
    if cuda:
        torch.cuda.reset_peak_memory_stats(device)
    started = time.monotonic()
    history, snapshots = [], []
    best_score, best_path = float("inf"), None
    for epoch in range(1, epochs + 1):
        model.train()
        count = counts[(epoch - 1) % len(counts)]
        if count is not None:
            seen.add(count)
            trained_now.add(count)
        order = list(range(len(samples)))
        rng.shuffle(order)
        metrics = []
        for index in order:
            source, target, labels = samples[index]
            optimizer.zero_grad(set_to_none=True)
            encoding = model.encode(source, count)
            loss, terms = reconstruction_objective(model, encoding, target, labels, coverage_weight, bounds_weight)
            if not torch.isfinite(loss):
                raise FloatingPointError("损失非有限，保留之前的周期快照并中止")
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0, error_if_nonfinite=True)
            optimizer.step()
            metrics.append({"objective": float(loss.detach()), **{k: float(v.detach()) for k, v in terms.items()}})
        record = {"epoch": epoch, "global_count": count, **average(metrics)}
        history.append(record)
        if epoch == 1 or epoch % interval == 0 or epoch == epochs:
            print(json.dumps(record), flush=True)
        if epoch % interval != 0 and epoch != epochs:
            continue
        result = evaluate(model, heldout, coverage_weight, bounds_weight)
        score = result["mean"]["objective"]
        current = output / f"epoch-{epoch:04d}"
        metadata = {"epochs": epoch, "steps": epoch * len(samples), "seed": seed, "learning_rate": learning_rate,
                    "global_counts_seen": sorted(seen), "global_counts_refined": sorted(trained_now),
                    "supervision": supervision, "supported_modes": modes, "samples": provenance,
                    "elapsed_seconds": time.monotonic() - started, "initial_loss": history[0]["objective"],
                    "final_loss": record["objective"], "generalization_validated": False,
                    "device": device, "torch_version": torch.__version__, "refinement": settings,
                    "peak_cuda_allocated_bytes": torch.cuda.max_memory_allocated(device) if cuda else None,
                    "peak_cuda_reserved_bytes": torch.cuda.max_memory_reserved(device) if cuda else None}
        saved = save_checkpoint(current, model.eval(), metadata)
        write_json(current / "history.json", history)
        write_json(current / "validation.json", result)
        snapshots.append({"epoch": epoch, "path": current.name, "codec_id": saved["codec_id"], "validation_objective": score})
        if score < best_score:
            best_score, best_path = score, current.name
        state = {"settings": settings, "snapshots": snapshots, "best_checkpoint": best_path,
                 "selection": "minimum_validation_objective", "last_epoch": epoch, "complete": epoch == epochs,
                 "baseline_validation_objective": initial["mean"]["objective"],
                 "improves_on_initial_validation": best_score < initial["mean"]["objective"],
                 "elapsed_seconds": time.monotonic() - started, "optimizer_state_saved": False}
        write_json(output / "history.json", history)
        write_json(output / "run.json", state)
        print(json.dumps({"snapshot": current.name, "validation": result["mean"], "basic_checks": result["basic_checks"],
                          "best_checkpoint": best_path}), flush=True)
        if on_snapshot is not None:
            on_snapshot(current, state)
    return state


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    initialization = parser.add_mutually_exclusive_group(required=True)
    initialization.add_argument("--checkpoint")
    initialization.add_argument("--config")
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--validation", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--epochs", type=int, default=100)
    parser.add_argument("--interval", type=int, default=10)
    parser.add_argument("--lr", type=float, default=0.0003)
    parser.add_argument("--coverage-weight", type=float, default=10.0)
    parser.add_argument("--bounds-weight", type=float, default=2.0)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    try:
        torch.set_num_threads(2)
        config = CodecConfig.from_dict(json.loads(Path(args.config).read_text())) if args.config else None
        result = refine(args.checkpoint, args.dataset, args.validation, args.output, args.epochs, args.lr,
                        args.coverage_weight, args.bounds_weight, args.interval, args.device, args.seed, config=config)
        print(json_text(result))
    except (ValueError, OSError, RuntimeError) as exc:
        parser.exit(1, str(exc) + "\n")


if __name__ == "__main__":
    main()
