"""新 codec 的低秩适配；底模保持冻结，独立增量不能与 SQuadGen 互换。"""

import math

import torch
from torch import nn
from torch.nn import functional as F


class LoRALinear(nn.Module):
    def __init__(self, base, rank, alpha):
        super().__init__()
        self.base = base.requires_grad_(False)
        self.lora_a = nn.Parameter(base.weight.new_empty(rank, base.in_features))
        self.lora_b = nn.Parameter(base.weight.new_zeros(base.out_features, rank))
        nn.init.kaiming_uniform_(self.lora_a, a=math.sqrt(5))
        self.scale = alpha / rank

    def forward(self, value):
        return self.base(value) + F.linear(F.linear(value, self.lora_a), self.lora_b) * self.scale


def inject_lora(model, rank, alpha, expected_targets=None):
    if type(rank) is not int or rank < 1 or not math.isfinite(alpha) or alpha <= 0:
        raise ValueError("LoRA rank/alpha 必须为有效正值")
    if any(isinstance(module, LoRALinear) for module in model.modules()):
        raise ValueError("不支持叠加 LoRA，请使用未适配底模")
    targets = {name: module for name, module in model.named_modules() if isinstance(module, nn.Linear)}
    if expected_targets is not None and sorted(targets) != sorted(expected_targets):
        raise ValueError("LoRA 目标层与基础模型不匹配")
    model.requires_grad_(False)
    for name, module in targets.items():
        parent, _, leaf = name.rpartition(".")
        setattr(model.get_submodule(parent), leaf, LoRALinear(module, rank, alpha))
    return {"rank": rank, "alpha": alpha, "targets": sorted(targets)}


def adapter_state(model):
    return {key: value for key, value in model.state_dict().items() if key.endswith((".lora_a", ".lora_b"))}
