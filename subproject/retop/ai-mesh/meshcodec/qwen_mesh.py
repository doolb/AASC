"""MeshVAE → Qwen 的纯三维语言输入、训练与独立增量存储。"""

from dataclasses import asdict, dataclass, field
import json
import math
from pathlib import Path
import shutil
import tempfile

import torch
from torch import nn
from safetensors.torch import load_file, save_file

from .bridge import GeometryInputBridge
from .lora import LoRALinear
from .official_meshvae_adapter import object_id, sha256


@dataclass(frozen=True)
class QwenMeshConfig:
    geometry_width: int = 64
    max_sequence_length: int = 4096
    lora_rank: int = 0
    lora_alpha: float = 16.0
    lora_targets: tuple[str, ...] = field(default_factory=lambda: ("q_proj", "v_proj"))

    def __post_init__(self):
        for name in ("geometry_width", "max_sequence_length"):
            if type(getattr(self, name)) is not int or getattr(self, name) < 1:
                raise ValueError(f"{name} 必须为正整数")
        if type(self.lora_rank) is not int or self.lora_rank < 0:
            raise ValueError("lora_rank 必须为非负整数")
        if not math.isfinite(self.lora_alpha) or self.lora_alpha <= 0:
            raise ValueError("lora_alpha 必须为正有限数")
        if not self.lora_targets or any(not isinstance(x, str) or not x for x in self.lora_targets):
            raise ValueError("LoRA 必须声明目标层后缀")


def local_model_identity(directory):
    """以文件内容绑定本地模型，移动目录不改变身份；不接受远程模型名。"""
    directory = Path(directory)
    if not (directory / "config.json").is_file():
        raise ValueError("需要本地完整 Hugging Face 模型目录，不会自动下载")
    files = sorted(p for p in directory.iterdir() if p.is_file() and
                   p.suffix in {".json", ".safetensors", ".model", ".txt", ".jinja"})
    if not any(p.suffix == ".safetensors" for p in files):
        raise ValueError("模型目录缺少 safetensors 权重")
    return {"format": "local-qwen3.5-v1", "files": {p.name: sha256(p) for p in files}}


def load_local_qwen(directory, device="cpu", dtype="float32"):
    """直接加载语言骨干，视觉/MTP权重可忽略，语言参数缺失必须失败。"""
    from transformers import AutoConfig, AutoTokenizer, Qwen3_5ForCausalLM

    identity = local_model_identity(directory)
    config = AutoConfig.from_pretrained(directory, local_files_only=True, trust_remote_code=False)
    text_config = config.get_text_config()
    if text_config.model_type != "qwen3_5_text":
        raise ValueError("第一阶段只支持 Qwen3.5 dense 语言骨干")
    dtype_map = {"float32": torch.float32, "bfloat16": torch.bfloat16, "float16": torch.float16}
    if dtype not in dtype_map:
        raise ValueError("未知精度")
    model, loading = Qwen3_5ForCausalLM.from_pretrained(
        directory, config=text_config, local_files_only=True, trust_remote_code=False,
        dtype=dtype_map[dtype], attn_implementation="eager", output_loading_info=True)
    unexpected = [key for key in loading.get("unexpected_keys", [])
                  if not key.startswith(("model.visual.", "visual.", "mtp.", "model.mtp."))]
    if loading.get("missing_keys") or loading.get("mismatched_keys") or unexpected:
        raise ValueError(f"Qwen语言权重未完整匹配：{loading}")
    tokenizer = AutoTokenizer.from_pretrained(directory, local_files_only=True, trust_remote_code=False)
    if not tokenizer.chat_template or tokenizer.eos_token_id is None:
        raise ValueError("需要带 chat_template 和 eos_token 的 tokenizer")
    return model.to(device), tokenizer, identity


class QwenMeshModel(nn.Module):
    """单资产序列；不截断输入，不把未对齐的桥伪装成可用预训练模型。"""

    def __init__(self, language_model, tokenizer, identity, codec_id, config=None):
        super().__init__()
        self.config = config or QwenMeshConfig()
        if not isinstance(codec_id, str) or not codec_id:
            raise ValueError("必须绑定 codec_id")
        self.identity = identity
        self.codec_id = codec_id
        self.tokenizer = tokenizer
        self.language_model = language_model.eval().requires_grad_(False)
        self.lora_names = []
        if self.config.lora_rank:
            targets = [(name, module) for name, module in language_model.named_modules()
                       if isinstance(module, nn.Linear) and name.rsplit(".", 1)[-1] in self.config.lora_targets]
            if not targets:
                raise ValueError("没有找到声明的 LoRA 线性目标层")
            for name, module in targets:
                parent, _, leaf = name.rpartition(".")
                setattr(language_model.get_submodule(parent), leaf,
                        LoRALinear(module, self.config.lora_rank, self.config.lora_alpha))
                self.lora_names.append(name)
        embedding = language_model.get_input_embeddings().weight
        self.bridge = GeometryInputBridge(self.config.geometry_width, embedding.shape[1])
        self.bridge.to(device=embedding.device, dtype=embedding.dtype)
        self.max_length = min(self.config.max_sequence_length,
                              getattr(language_model.config, "max_position_embeddings", self.config.max_sequence_length))

    def train(self, mode=True):
        super().train(mode)
        # 底模保持确定性的eval前向，参数冻结不等于关闭自动微分。
        self.language_model.eval()
        return self

    def _text_parts(self, prompt):
        marker = "<<<MESH_SOFT_EMBEDDINGS_7D39>>>"
        if not isinstance(prompt, str) or not prompt.strip() or marker in prompt:
            raise ValueError("提示词必须非空且不含内部占位符")
        content = "以下是三维网格的几何表示：\n" + marker + "\n" + prompt
        rendered = self.tokenizer.apply_chat_template(
            [{"role": "user", "content": content}], tokenize=False,
            add_generation_prompt=True, enable_thinking=False)
        if rendered.count(marker) != 1:
            raise ValueError("chat template 未保留唯一几何占位符")
        before, after = rendered.split(marker)
        return (self.tokenizer.encode(before, add_special_tokens=False),
                self.tokenizer.encode(after, add_special_tokens=False))

    def prepare(self, latent, prompt, answer=None, mask=None, omit_geometry=False):
        prefix, suffix = self._text_parts(prompt)
        embedding = self.language_model.get_input_embeddings()
        device = embedding.weight.device

        def embed(ids):
            return embedding(torch.tensor(ids, dtype=torch.long, device=device))

        geometry = self.bridge(latent, mask)
        if omit_geometry:
            # 评估时保留文本，移除整个三维段，不能仅清零后声称没有输入。
            geometry = geometry[:0]
        parts = [embed(prefix), geometry, embed(suffix)]
        ignored = sum(len(part) for part in parts)
        answer_ids = []
        if answer is not None:
            if not isinstance(answer, str) or not answer.strip():
                raise ValueError("训练答案不能为空")
            answer_ids = self.tokenizer.encode(answer, add_special_tokens=False)
            answer_ids.append(self.tokenizer.eos_token_id)
            parts.append(embed(answer_ids))
        inputs = torch.cat(parts)[None]
        if inputs.shape[1] > self.max_length:
            raise ValueError(f"序列长 {inputs.shape[1]} 超过 {self.max_length}，未截断几何或答案")
        labels = torch.full(inputs.shape[:2], -100, dtype=torch.long, device=device)
        if answer_ids:
            labels[0, ignored:] = torch.tensor(answer_ids, device=device)
        return {"inputs_embeds": inputs, "attention_mask": torch.ones_like(labels),
                "position_ids": torch.arange(inputs.shape[1], device=device)[None],
                "labels": labels}

    def forward(self, latent, prompt, answer, mask=None, omit_geometry=False):
        prepared = self.prepare(latent, prompt, answer, mask, omit_geometry)
        return self.language_model(**prepared, use_cache=False)

    @torch.no_grad()
    def answer(self, latent, prompt, max_new_tokens=64):
        if type(max_new_tokens) is not int or max_new_tokens < 1:
            raise ValueError("max_new_tokens 必须为正整数")
        self.eval()
        prepared = self.prepare(latent, prompt)
        inputs = prepared["inputs_embeds"]
        if inputs.shape[1] + max_new_tokens > self.max_length:
            raise ValueError("上下文没有足够的生成空间，请显式减少输出上限或输入长度")
        generated = []
        # 首版禁用cache，以完整前向验证软token；长回复推理成本较高。
        for _ in range(max_new_tokens):
            size = inputs.shape[1]
            output = self.language_model(inputs_embeds=inputs,
                                         attention_mask=torch.ones((1, size), dtype=torch.long, device=inputs.device),
                                         position_ids=torch.arange(size, device=inputs.device)[None], use_cache=False)
            token = int(output.logits[0, -1].argmax())
            if token == self.tokenizer.eos_token_id:
                break
            generated.append(token)
            next_embedding = self.language_model.get_input_embeddings()(
                torch.tensor([[token]], device=inputs.device))
            inputs = torch.cat((inputs, next_embedding), dim=1)
        return {"text": self.tokenizer.decode(generated, skip_special_tokens=True), "token_ids": generated}

    def binding(self):
        return {"format": "meshvae-qwen-input-v1", "language_model": self.identity,
                "codec_id": self.codec_id, "config": asdict(self.config),
                "hidden_size": self.bridge.boundaries.shape[1], "lora_layers": sorted(self.lora_names),
                "prompt_format": "chat-geometry-user-v1"}

    def adaptation_state(self):
        return {name: param.detach().cpu().contiguous() for name, param in self.named_parameters()
                if param.requires_grad}

    def save_adapter(self, output, training):
        output = Path(output)
        if output.exists():
            raise FileExistsError(f"拒绝覆盖增量目录：{output}")
        output.parent.mkdir(parents=True, exist_ok=True)
        temporary = Path(tempfile.mkdtemp(prefix=".qwen-mesh-", dir=output.parent))
        try:
            save_file(self.adaptation_state(), str(temporary / "adapter.safetensors"))
            manifest = dict(self.binding(), training=training,
                            weights_sha256=sha256(temporary / "adapter.safetensors"))
            manifest["adapter_id"] = object_id(manifest)
            (temporary / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2,
                                                               allow_nan=False) + "\n")
            temporary.rename(output)
        except Exception:
            shutil.rmtree(temporary)
            raise
        return manifest

    def load_adapter(self, source):
        source = Path(source)
        manifest = json.loads((source / "manifest.json").read_text())
        if manifest.get("adapter_id") != object_id({k: v for k, v in manifest.items() if k != "adapter_id"}):
            raise ValueError("增量清单指纹不匹配")
        binding = {k: manifest.get(k) for k in self.binding()}
        if object_id(binding) != object_id(self.binding()):
            raise ValueError("Qwen/codec/桥配置身份不匹配")
        if sha256(source / "adapter.safetensors") != manifest.get("weights_sha256"):
            raise ValueError("增量权重指纹不匹配")
        state = load_file(str(source / "adapter.safetensors"))
        expected = dict(self.named_parameters())
        if set(state) != set(self.adaptation_state()):
            raise ValueError("增量参数集合不匹配")
        for key, value in state.items():
            if value.shape != expected[key].shape or not torch.isfinite(value).all():
                raise ValueError("增量参数形状/有限值错误")
        with torch.no_grad():
            for key, value in state.items():
                expected[key].copy_(value)
        return manifest
