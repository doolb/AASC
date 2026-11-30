"""官方 MeshVAE 缓存、Qwen输入桥训练、问答与几何依赖评估。"""

import argparse
from dataclasses import asdict
import json
import math
from pathlib import Path
import random
import sys
import time

import torch

from .official_meshvae_adapter import OfficialMeshVAEAdapter, load_latent, sha256
from .qwen_mesh import QwenMeshConfig, QwenMeshModel, load_local_qwen


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf-8") as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")


def read_dataset(path, width=64):
    """按资产和源内容同时检查划分，重复问答允许留在同一划分。"""
    path = Path(path)
    rows = json.loads(path.read_text())
    if not isinstance(rows, list) or not rows:
        raise ValueError("训练清单必须为非空JSON数组")
    samples, groups, sources = [], {}, {}
    codec = None
    for row in rows:
        for key in ("asset_id", "split", "latent", "prompt", "answer"):
            if not isinstance(row.get(key), str) or not row[key].strip():
                raise ValueError(f"清单缺少有效 {key}")
        split = row["split"]
        if split not in {"train", "val", "test"}:
            raise ValueError("split只接受train/val/test")
        latent_path = path.parent / row["latent"]
        latent, metadata = load_latent(latent_path, codec, width)
        codec = metadata["codec_id"]
        source = metadata.get("source_sha256")
        if not isinstance(source, str) or len(source) != 64:
            raise ValueError("缓存缺少源文件SHA256，无法检查跨组泄漏")
        for mapping, key in ((groups, row["asset_id"]), (sources, source)):
            previous = mapping.setdefault(key, split)
            if previous != split:
                raise ValueError("同一资产或源文件不能跨train/val/test")
        samples.append(dict(row, tensor=latent, cache_id=metadata["cache_id"]))
    return samples, codec


def create_model(args, codec_id, config):
    lm, tokenizer, identity = load_local_qwen(args.qwen, args.device, args.dtype)
    return QwenMeshModel(lm, tokenizer, identity, codec_id, config)


@torch.no_grad()
def evaluate_samples(model, samples, replacement):
    """只报告答案NLL及几何对照；它们不是语义正确率。"""
    model.eval()
    records = []
    for row in samples:
        variants = {"geometry": (row["tensor"], False), "no_geometry": (row["tensor"], True)}
        other = next((r for r in replacement if r["asset_id"] != row["asset_id"]), None)
        if other is not None:
            variants["swapped_geometry"] = (other["tensor"], False)
        record = {"asset_id": row["asset_id"], "split": row["split"],
                  "replacement_asset_id": other["asset_id"] if other else None}
        for name, (latent, omit) in variants.items():
            loss = model(latent, row["prompt"], row["answer"], omit_geometry=omit).loss
            if not torch.isfinite(loss):
                raise ValueError("评估损失非有限值")
            record[name + "_nll"] = float(loss)
        records.append(record)
    return records


def cache_command(args):
    adapter = OfficialMeshVAEAdapter(args.repository, args.config, args.weights, args.device, args.seed)
    return adapter.encode(args.input, args.output)


def train_command(args):
    if args.epochs < 1 or not math.isfinite(args.lr) or args.lr <= 0:
        raise ValueError("epochs/lr 必须为正")
    if args.dtype == "float16":
        raise ValueError("首版训练支持float32/bfloat16；FP16尚未实现混合精度缩放")
    output = Path(args.output)
    if output.exists():
        raise FileExistsError(f"拒绝覆盖训练目录：{output}")
    config = QwenMeshConfig(**json.loads(Path(args.config).read_text())) if args.config else QwenMeshConfig()
    samples, codec = read_dataset(args.dataset, config.geometry_width)
    training = [row for row in samples if row["split"] == "train"]
    validation = [row for row in samples if row["split"] == "val"]
    if not training:
        raise ValueError("没有训练资产")
    torch.manual_seed(args.seed)
    generator = random.Random(args.seed)
    model = create_model(args, codec, config)
    parameters = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(parameters, lr=args.lr)
    started = time.monotonic()
    losses = []
    if args.device.startswith("cuda"):
        torch.cuda.reset_peak_memory_stats()
    for epoch in range(args.epochs):
        order = training.copy()
        generator.shuffle(order)
        model.train()
        total = 0.0
        for row in order:
            optimizer.zero_grad(set_to_none=True)
            loss = model(row["tensor"], row["prompt"], row["answer"]).loss
            if not torch.isfinite(loss):
                raise ValueError("训练loss非有限值，未发布增量")
            loss.backward()
            torch.nn.utils.clip_grad_norm_(parameters, 1.0, error_if_nonfinite=True)
            optimizer.step()
            total += float(loss.detach())
        losses.append(total / len(order))
        print(json.dumps({"epoch": epoch + 1, "train_answer_nll": losses[-1]}), flush=True)
    validation_report = evaluate_samples(model, validation, samples)
    training_info = {"dataset_sha256": sha256(args.dataset), "cache_ids": [r["cache_id"] for r in samples],
                     "epochs": args.epochs, "lr": args.lr, "seed": args.seed,
                     "train_assets": sorted({r["asset_id"] for r in training}),
                     "val_assets": sorted({r["asset_id"] for r in validation}),
                     "train_answer_nll": losses, "validation": validation_report,
                     "validation_available": bool(validation), "trainable_parameters": sum(p.numel() for p in parameters),
                     "seconds": time.monotonic() - started, "device": args.device, "dtype": args.dtype,
                     "torch": torch.__version__, "optimizer_state_saved": False,
                     "semantic_quality_verified": False}
    if args.device.startswith("cuda"):
        training_info["peak_cuda_bytes"] = torch.cuda.max_memory_allocated()
    return model.save_adapter(output, training_info)


def model_from_adapter(args):
    manifest = json.loads((Path(args.adapter) / "manifest.json").read_text())
    config = QwenMeshConfig(**manifest["config"])
    model = create_model(args, manifest["codec_id"], config)
    model.load_adapter(args.adapter)
    return model


def ask_command(args):
    if Path(args.output).exists():
        raise FileExistsError(f"拒绝覆盖问答结果：{args.output}")
    model = model_from_adapter(args)
    latent, info = load_latent(args.latent, model.codec_id, model.config.geometry_width)
    started = time.monotonic()
    result = model.answer(latent, args.prompt, args.max_new_tokens)
    result.update(cache_id=info["cache_id"], seconds=time.monotonic() - started,
                  semantic_quality_verified=False)
    write_json(args.output, result)
    return result


def evaluate_command(args):
    if Path(args.output).exists():
        raise FileExistsError(f"拒绝覆盖评估：{args.output}")
    model = model_from_adapter(args)
    samples, codec = read_dataset(args.dataset, model.config.geometry_width)
    if codec != model.codec_id:
        raise ValueError("评估缓存与增量codec身份不匹配")
    selected = [row for row in samples if row["split"] == args.split]
    if not selected:
        raise ValueError("所选划分没有样本")
    result = {"split": args.split, "records": evaluate_samples(model, selected, samples),
              "semantic_quality_verified": False}
    write_json(args.output, result)
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--dtype", choices=["float32", "bfloat16", "float16"], default="float32")
    parser.add_argument("--threads", type=int, default=2)
    sub = parser.add_subparsers(dest="command", required=True)
    cache = sub.add_parser("cache", help="官方MeshVAE编码为可独立训练的NPZ")
    for name in ("repository", "config", "weights", "input", "output"):
        cache.add_argument("--" + name, required=True)
    cache.add_argument("--seed", type=int, default=42)
    train = sub.add_parser("train", help="冻结Qwen，训练输入桥/可选LoRA")
    train.add_argument("--qwen", required=True)
    train.add_argument("--dataset", required=True)
    train.add_argument("--config")
    train.add_argument("--output", required=True)
    train.add_argument("--epochs", type=int, default=1)
    train.add_argument("--lr", type=float, default=0.0001)
    train.add_argument("--seed", type=int, default=42)
    ask = sub.add_parser("ask")
    for name in ("qwen", "adapter", "latent", "prompt", "output"):
        ask.add_argument("--" + name, required=True)
    ask.add_argument("--max-new-tokens", type=int, default=64)
    evaluate = sub.add_parser("evaluate")
    for name in ("qwen", "adapter", "dataset", "output"):
        evaluate.add_argument("--" + name, required=True)
    evaluate.add_argument("--split", choices=["train", "val", "test"], default="val")
    args = parser.parse_args(argv)
    commands = {"cache": cache_command, "train": train_command, "ask": ask_command, "evaluate": evaluate_command}
    try:
        if args.threads < 1:
            raise ValueError("threads必须为正整数")
        torch.set_num_threads(args.threads)
        result = commands[args.command](args)
        print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        print(f"错误：{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
