"""可复现 CLI；默认 CPU，不下载模型，不隐式覆盖输入或输出。"""

import argparse
import json
from pathlib import Path
import sys

import numpy as np
import torch

from .config import CodecConfig
from .mesh import Mesh, prepare, quality, read_mesh, write_obj
from .storage import encoding_metadata, json_text, load_checkpoint, load_encoding, save_encoding
from .train import train


def recognize(model, encoding, batch, manifest):
    trained = manifest["training"]["supervision"]
    probabilities = encoding["category_logits"].softmax(-1)
    confidence, index = probabilities.max(0)
    category = model.config.categories[int(index)] if trained["category"] and float(confidence) >= 0.7 else "unknown"
    return {"category": category, "category_confidence": float(confidence) if trained["category"] else None,
            "supervision_seen": trained, "generalization_validated": False}


def run_train(args):
    config = CodecConfig()
    if args.base_checkpoint:
        config = load_checkpoint(args.base_checkpoint, args.device)[0].config
    if args.config:
        config = CodecConfig.from_dict(json.loads(Path(args.config).read_text()))
    _, manifest = train(config, args.dataset, args.output, args.epochs, args.lr, args.device, args.seed,
                        args.base_checkpoint, args.lora_rank, args.lora_alpha)
    print(json_text({"checkpoint": args.output, "codec_id": manifest["codec_id"], "training": manifest["training"]}))


def run_encode(args):
    model, manifest = load_checkpoint(args.checkpoint, args.device, args.base_checkpoint)
    batch = prepare(read_mesh(args.input), args.device)
    with torch.inference_mode():
        encoding = model.encode(batch, args.global_count)
        recognition = recognize(model, encoding, batch, manifest)
        metadata = save_encoding(args.output, encoding, batch, manifest, recognition)
        if args.face_report:
            output = Path(args.face_report)
            output.parent.mkdir(parents=True, exist_ok=True)
            inverse = np.argsort(batch["face_source_ids"])
            supervised = manifest["training"]["supervision"]
            part_scores = encoding["part_logits"].softmax(-1).cpu().numpy()[inverse]
            detail_scores = encoding["detail_logits"].sigmoid().cpu().numpy()[inverse]
            # 无监督头不输出看似有意义的随机分数；-1 明确表示尚未训练。
            with output.open("xb") as stream:
                np.savez_compressed(stream, part_scores=part_scores if supervised["parts"] else np.full_like(part_scores, -1),
                                    detail_scores=detail_scores if supervised["details"] else np.full_like(detail_scores, -1))
    print(json_text(metadata))


def decode_candidate(model, manifest, latent, metadata, mode, target_faces=None, target_vertices=None):
    if mode not in manifest["training"]["supported_modes"]:
        raise ValueError(f"该 checkpoint 未训练模式 {mode}；支持 {manifest['training']['supported_modes']}")
    if mode == "reconstruct" and target_faces is not None:
        raise ValueError("reconstruct 不覆盖预算；配对训练后使用 retop_candidate")
    if mode == "retop_candidate" and target_faces is None:
        raise ValueError("retop_candidate 必须显式给出 --target-faces")
    count = metadata["predicted_faces"] if target_faces is None else target_faces
    vertices = metadata["predicted_vertices"] if target_vertices is None else target_vertices
    with torch.inference_mode():
        result = model.decode(latent, vertices, count)
    transform = metadata["transform"]
    mesh = Mesh(result["vertices"].cpu().numpy() * transform["scale"] + np.asarray(transform["center"]),
                result["faces"].cpu().numpy())
    requested = metadata["coverage"]["input_triangles"] if mode == "reconstruct" else count
    report = quality(mesh, requested)
    if mode == "reconstruct" and vertices != metadata["coverage"]["input_vertices"]:
        report["errors"].append("重建顶点数与输入不一致")
        report["status"] = "failed_basic_checks"
    report.update({"codec_id": manifest["codec_id"], "mode": mode, "coverage": metadata["coverage"],
                   "global_count": metadata["global_count"], "generalization_validated": False,
                   "counts_source": "learned_prediction" if target_faces is None else "explicit_budget"})
    return mesh, report


def run_decode(args):
    model, manifest = load_checkpoint(args.checkpoint, args.device, args.base_checkpoint)
    latent, metadata = load_encoding(args.input, manifest, args.device)
    mesh, report = decode_candidate(model, manifest, latent, metadata, args.mode, args.target_faces, args.target_vertices)
    return publish_candidate(args.output, mesh, report)


def publish_candidate(output, mesh, report):
    report_path = Path(str(output) + ".quality.json")
    if Path(output).exists() or report_path.exists():
        raise FileExistsError("输出 OBJ 或报告已存在，请选择新路径")
    write_obj(output, mesh)
    report_path.write_text(json_text(report) + "\n", encoding="utf-8")
    print(json_text(report))
    return 0 if report["status"] == "candidate_passed_basic_checks" else 2


def run_infer(args):
    model, manifest = load_checkpoint(args.checkpoint, args.device, args.base_checkpoint)
    batch = prepare(read_mesh(args.input), args.device)
    with torch.inference_mode():
        encoding = model.encode(batch, args.global_count)
        metadata = encoding_metadata(encoding, batch, manifest, recognize(model, encoding, batch, manifest))
        mesh, report = decode_candidate(model, manifest, encoding["mesh_latents"], metadata,
                                        args.mode, args.target_faces, args.target_vertices)
    return publish_candidate(args.output, mesh, report)


def parser():
    root = argparse.ArgumentParser(description="纯 3D mesh codec 原型，无预训练权重")
    root.add_argument("--device", default="cpu")
    root.add_argument("--threads", type=int, default=2)
    commands = root.add_subparsers(dest="command", required=True)
    training = commands.add_parser("train")
    training.add_argument("--dataset", required=True)
    training.add_argument("--config")
    training.add_argument("--output", required=True)
    training.add_argument("--epochs", type=int, default=100)
    training.add_argument("--lr", type=float, default=0.001)
    training.add_argument("--seed", type=int, default=42)
    training.add_argument("--base-checkpoint")
    training.add_argument("--lora-rank", type=int)
    training.add_argument("--lora-alpha", type=float)
    encoding = commands.add_parser("encode")
    encoding.add_argument("--checkpoint", required=True)
    encoding.add_argument("--input", required=True)
    encoding.add_argument("--output", required=True)
    encoding.add_argument("--global-count", type=int)
    encoding.add_argument("--face-report")
    encoding.add_argument("--base-checkpoint")
    decoding = commands.add_parser("decode")
    decoding.add_argument("--checkpoint", required=True)
    decoding.add_argument("--input", required=True)
    decoding.add_argument("--output", required=True)
    decoding.add_argument("--mode", choices=("reconstruct", "retop_candidate", "edit", "generate"), default="reconstruct")
    decoding.add_argument("--target-faces", type=int)
    decoding.add_argument("--target-vertices", type=int)
    decoding.add_argument("--base-checkpoint")
    inference = commands.add_parser("infer")
    inference.add_argument("--checkpoint", required=True)
    inference.add_argument("--input", required=True)
    inference.add_argument("--output", required=True)
    inference.add_argument("--global-count", type=int)
    inference.add_argument("--mode", choices=("reconstruct", "retop_candidate", "edit", "generate"), default="reconstruct")
    inference.add_argument("--target-faces", type=int)
    inference.add_argument("--target-vertices", type=int)
    inference.add_argument("--base-checkpoint")
    return root


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        if args.threads < 1:
            raise ValueError("threads 必须为正整数")
        torch.set_num_threads(args.threads)
        handlers = {"train": run_train, "encode": run_encode, "decode": run_decode, "infer": run_infer}
        return handlers[args.command](args) or 0
    except (ValueError, OSError, RuntimeError, KeyError, TypeError, FloatingPointError) as exc:
        print(f"失败：{exc}", file=sys.stderr)
        return 1
