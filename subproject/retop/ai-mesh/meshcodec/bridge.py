"""LLM 双向桥的可训练接口；调用方负责实际模型、位置编码和对齐数据。"""

from dataclasses import asdict, dataclass

import torch
from torch import nn

from .attention import CrossAttention


@dataclass(frozen=True)
class BridgeConfig:
    model_id: str
    revision: str
    tokenizer_id: str
    codec_id: str
    llm_hidden_size: int
    geometry_width: int
    mesh_latent_count: int
    heads: int = 4

    def __post_init__(self):
        for name in ("model_id", "revision", "tokenizer_id", "codec_id"):
            if not isinstance(getattr(self, name), str) or not getattr(self, name):
                raise ValueError(f"必须提供 {name} 的固定身份")
        for name in ("llm_hidden_size", "geometry_width", "mesh_latent_count", "heads"):
            if type(getattr(self, name)) is not int or getattr(self, name) < 1:
                raise ValueError(f"{name} 必须为正整数")
        if self.geometry_width % self.heads:
            raise ValueError("geometry_width 必须整除 heads")


class LLMBridge(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.config = config
        self.input_projector = nn.Sequential(nn.LayerNorm(config.geometry_width),
                                             nn.Linear(config.geometry_width, config.llm_hidden_size))
        self.boundaries = nn.Parameter(torch.randn(2, config.llm_hidden_size) * 0.01)
        self.output_projector = nn.Linear(config.llm_hidden_size, config.geometry_width)
        self.queries = nn.Parameter(torch.randn(config.mesh_latent_count, config.geometry_width) * 0.01)
        self.output_attention = CrossAttention(config.geometry_width, config.heads)
        self.output_norm = nn.LayerNorm(config.geometry_width)

    def validate_binding(self, **identity):
        expected = asdict(self.config)
        if identity != expected:
            raise ValueError("LLM/codec/桥配置不匹配，拒绝隐式复用")

    def encode_for_llm(self, perception):
        if perception.ndim != 2 or perception.shape[-1] != self.config.geometry_width:
            raise ValueError("感知向量维度不匹配")
        # 模态边界也是可训练的软向量，不向文本词表硬塞未知 token ID。
        projected = self.input_projector(perception)
        inputs = torch.cat((self.boundaries[:1], projected, self.boundaries[1:]))[None]
        return {"inputs_embeds": inputs, "attention_mask": torch.ones(inputs.shape[:2], device=inputs.device, dtype=torch.long)}

    def decode_from_llm(self, hidden_states, attention_mask=None):
        if hidden_states.ndim != 2 or hidden_states.shape[-1] != self.config.llm_hidden_size:
            raise ValueError("传入单样本 [tokens, hidden_size] 的 LLM 隐藏状态")
        if attention_mask is not None:
            if attention_mask.shape != hidden_states.shape[:1]:
                raise ValueError("输出桥 attention_mask 长度错误")
            hidden_states = hidden_states[attention_mask.bool()]
        if not len(hidden_states):
            raise ValueError("LLM 隐藏状态不能为空")
        context = self.output_projector(hidden_states)
        return self.output_norm(self.queries + self.output_attention(self.queries, context, 1024))

    def get_extra_state(self):
        # torch state_dict 的附加状态让标准保存/加载也必须校验底模身份。
        return asdict(self.config)

    def set_extra_state(self, state):
        self.validate_binding(**state)
