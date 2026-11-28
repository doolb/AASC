"""单资产逐次更新，支持自重建、已配准高低模配对及可选识别标签。"""

import json
from pathlib import Path
import time

import numpy as np
import torch

from .mesh import prepare, read_mesh
from .model import MeshCodec
from .storage import digest, load_checkpoint, save_checkpoint
from .lora import inject_lora


class MeshSamples:
    """只保留文件引用和标签；每次更新才将一对模型放入计算设备。"""

    def __init__(self, entries, device):
        self.entries = entries
        self.device = device

    def __len__(self):
        return len(self.entries)

    def __getitem__(self, index):
        source_path, target_path, labels = self.entries[index]
        source = prepare(read_mesh(source_path), self.device)
        target = prepare(read_mesh(target_path), self.device, source["transform"])
        return source, target, labels


def read_dataset(path, config, device):
    path = Path(path).resolve()
    document = json.loads(path.read_text(encoding="utf-8"))
    rows = document.get("samples", [])
    if not rows:
        raise ValueError("训练清单必须含非空 samples")
    samples, provenance = [], []
    supervision = {"category": False, "parts": False, "details": False}
    modes = set()
    for row in rows:
        source_path = path.parent / row["source"]
        target_path = path.parent / row.get("target", row["source"])
        source = prepare(read_mesh(source_path), "cpu")
        target = prepare(read_mesh(target_path), "cpu", source["transform"])
        if len(target["vertices"]) > config.max_vertices or len(target["faces"]) > config.max_faces:
            raise ValueError(f"目标超出解码容量: {target_path}；未裁剪输入或目标")
        labels = {}
        if "category" in row:
            if row["category"] not in config.categories:
                raise ValueError("category 不在配置的名称表中")
            labels["category"] = config.categories.index(row["category"])
            supervision["category"] = True
        for key, limit in (("parts", len(config.parts) - 1), ("details", 1)):
            if key not in row:
                continue
            values = np.asarray(row[key])
            if values.shape != (len(source["faces"]),) or not np.isfinite(values).all():
                raise ValueError(f"{key} 必须按源面顺序提供有限的一维标签")
            valid = values >= 0
            if np.any(values[~valid] != -1) or np.any(values[valid] > limit):
                raise ValueError(f"{key} 标签超出范围，缺失值使用 -1")
            if key == "parts" and np.any(values != values.astype(np.int64)):
                raise ValueError("parts 必须为整数类别索引")
            labels[key] = values[source["face_source_ids"]].tolist()
            supervision[key] = supervision[key] or bool(valid.any())
        mode = "retop_candidate" if "target" in row else "reconstruct"
        modes.add(mode)
        samples.append((source_path, target_path, labels))
        provenance.append({"source": str(source_path), "source_sha256": digest(source_path),
                           "target": str(target_path), "target_sha256": digest(target_path), "mode": mode})
    return MeshSamples(samples, device), provenance, supervision, sorted(modes)


def train(config, dataset_path, output, epochs=100, learning_rate=0.001, device="cpu", seed=42,
          base_checkpoint=None, lora_rank=None, lora_alpha=None):
    if type(epochs) is not int or epochs < 1 or not np.isfinite(learning_rate) or learning_rate <= 0:
        raise ValueError("epochs 和 learning_rate 必须为有效正值")
    if Path(output).exists():
        raise FileExistsError(f"拒绝覆盖训练产物: {output}")
    counts = config.global_counts if config.attention_mode == "latent_global" else (None,)
    if epochs < len(counts):
        raise ValueError("epochs 至少覆盖一次全部 global_counts，避免发布未训练档位")
    torch.manual_seed(seed)
    samples, provenance, supervision, modes = read_dataset(dataset_path, config, device)
    if (base_checkpoint is None) != (lora_rank is None):
        raise ValueError("LoRA 训练必须同时提供 base_checkpoint 和 lora_rank")
    if lora_alpha is not None and lora_rank is None:
        raise ValueError("lora_alpha 必须与 lora_rank 一起使用")
    adapter = None
    if base_checkpoint is not None:
        model, base_manifest = load_checkpoint(base_checkpoint, device)
        if model.config != config:
            raise ValueError("LoRA 训练配置必须与底模一致")
        adapter = inject_lora(model, lora_rank, float(lora_rank if lora_alpha is None else lora_alpha))
        adapter["base_codec_id"] = base_manifest["codec_id"]
    else:
        model = MeshCodec(config).to(device)
    model.train()
    optimizer = torch.optim.AdamW((parameter for parameter in model.parameters() if parameter.requires_grad),
                                  lr=learning_rate, weight_decay=0.001)
    cuda_device = torch.device(device).type == "cuda"
    if cuda_device:
        torch.cuda.reset_peak_memory_stats(device)
    started = time.monotonic()
    history, seen = [], set()
    for epoch in range(epochs):
        count = counts[epoch % len(counts)]
        if count is not None:
            seen.add(count)
        losses = []
        for source, target, labels in samples:
            optimizer.zero_grad(set_to_none=True)
            encoding = model.encode(source, count)
            loss, terms = model.loss(encoding, target, labels)
            if not torch.isfinite(loss):
                raise FloatingPointError("训练损失非有限值，未发布 checkpoint")
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0, error_if_nonfinite=True)
            optimizer.step()
            losses.append(float(loss.detach()))
        record = {"epoch": epoch + 1, "global_count": count, "loss": sum(losses) / len(losses)}
        history.append(record)
        if epoch == 0 or (epoch + 1) % max(1, epochs // 10) == 0:
            print(json.dumps(record), flush=True)
    metadata = {"epochs": epochs, "steps": epochs * len(samples), "seed": seed,
                "learning_rate": learning_rate, "global_counts_seen": sorted(seen), "supervision": supervision,
                "supported_modes": modes, "samples": provenance, "elapsed_seconds": time.monotonic() - started,
                "initial_loss": history[0]["loss"], "final_loss": history[-1]["loss"],
                "generalization_validated": False, "device": str(device), "torch_version": torch.__version__,
                "peak_cuda_allocated_bytes": torch.cuda.max_memory_allocated(device) if cuda_device else None,
                "peak_cuda_reserved_bytes": torch.cuda.max_memory_reserved(device) if cuda_device else None}
    manifest = save_checkpoint(output, model.eval(), metadata, adapter)
    (Path(output) / "history.json").write_text(json.dumps(history, indent=2) + "\n", encoding="utf-8")
    return model, manifest
