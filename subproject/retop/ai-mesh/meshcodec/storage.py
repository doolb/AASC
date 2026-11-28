"""数值编码包和带指纹的权重目录；不加载 pickle，不覆盖现有产物。"""

import hashlib
import json
from pathlib import Path
import shutil
import tempfile

import numpy as np
import torch
from safetensors.torch import load_file, save_file

from .config import CodecConfig
from .model import MeshCodec
from .lora import adapter_state, inject_lora


def json_text(value):
    return json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False)


def digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def manifest_id(manifest):
    payload = json.dumps({key: value for key, value in manifest.items() if key != "codec_id"}, sort_keys=True, allow_nan=False)
    return hashlib.sha256(payload.encode()).hexdigest()


def save_checkpoint(path, model, training, adapter=None):
    path = Path(path)
    if path.exists():
        raise FileExistsError(f"拒绝覆盖 checkpoint: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = Path(tempfile.mkdtemp(prefix=".codec-", dir=path.parent))
    try:
        state = model.state_dict() if adapter is None else adapter_state(model)
        save_file({name: value.detach().cpu().contiguous() for name, value in state.items()}, str(temporary / "model.safetensors"))
        manifest = {"format": 1, "representation": "triangle-pointer-v1", "config": model.config.to_dict(),
                    "weights_sha256": digest(temporary / "model.safetensors"), "required_context": [], "training": training}
        if adapter is not None:
            manifest["adapter"] = adapter
        manifest["codec_id"] = manifest_id(manifest)
        (temporary / "manifest.json").write_text(json_text(manifest) + "\n", encoding="utf-8")
        temporary.rename(path)
    except Exception:
        shutil.rmtree(temporary)
        raise
    return manifest


def load_checkpoint(path, device="cpu", base_checkpoint=None):
    path = Path(path)
    manifest = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("format") != 1 or manifest.get("representation") != "triangle-pointer-v1":
        raise ValueError("不支持的 codec 格式")
    if manifest.get("codec_id") != manifest_id(manifest) or digest(path / "model.safetensors") != manifest["weights_sha256"]:
        raise ValueError("checkpoint 指纹不匹配")
    config = CodecConfig.from_dict(manifest["config"])
    trained_counts = set(manifest["training"]["global_counts_seen"])
    if config.attention_mode == "latent_global" and not set(config.global_counts) <= trained_counts:
        raise ValueError("checkpoint 声明了没有参加训练的全局 token 档位")
    weights = load_file(str(path / "model.safetensors"), device=str(device))
    if "adapter" in manifest:
        if base_checkpoint is None:
            raise ValueError("加载 LoRA 必须显式提供 --base-checkpoint")
        adapter = manifest["adapter"]
        model, base_manifest = load_checkpoint(base_checkpoint, device)
        if base_manifest["codec_id"] != adapter["base_codec_id"] or model.config != config:
            raise ValueError("LoRA 基础 codec 指纹或结构不匹配")
        inject_lora(model, adapter["rank"], adapter["alpha"], adapter["targets"])
        if set(weights) != set(adapter_state(model)):
            raise ValueError("LoRA 增量键不完整或含基础权重")
        model.load_state_dict(weights, strict=False)
    else:
        if base_checkpoint is not None:
            raise ValueError("完整 checkpoint 不需要 --base-checkpoint")
        model = MeshCodec(config).to(device)
        model.load_state_dict(weights, strict=True)
    return model.eval(), manifest


def encoding_metadata(encoding, batch, manifest, recognition):
    return {"format": 1, "codec_id": manifest["codec_id"], "transform": batch["transform"],
                "coverage": batch["coverage"], "global_count": encoding["effective_global_count"],
                "predicted_vertices": int(encoding["vertex_count_logits"].argmax()) + 3,
                "predicted_faces": int(encoding["face_count_logits"].argmax()) + 1,
                "recognition": recognition}


def save_encoding(path, encoding, batch, manifest, recognition):
    metadata = encoding_metadata(encoding, batch, manifest, recognition)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        np.savez_compressed(stream, mesh_latents=encoding["mesh_latents"].detach().cpu().numpy(),
                            perception=encoding["perception"].detach().cpu().numpy(), metadata=np.array(json_text(metadata)))
    return metadata


def load_encoding(path, manifest, device="cpu"):
    with np.load(path, allow_pickle=False) as archive:
        if set(archive.files) != {"mesh_latents", "perception", "metadata"}:
            raise ValueError("编码包字段不匹配；禁止用原网格代替 latent")
        metadata = json.loads(str(archive["metadata"].item()))
        latent = torch.tensor(archive["mesh_latents"], dtype=torch.float32, device=device)
    if metadata.get("format") != 1 or metadata.get("codec_id") != manifest["codec_id"]:
        raise ValueError("编码包和 codec 权重身份不匹配")
    center = np.asarray(metadata["transform"]["center"])
    scale = metadata["transform"]["scale"]
    if center.shape != (3,) or not np.isfinite(center).all() or not np.isfinite(scale) or scale <= 0:
        raise ValueError("编码包逆变换不合法")
    return latent, metadata
