"""在线 softmax：分块改变中间分配，不改变对所有 key 的归一化。"""

import math

import torch
from torch import nn


def streaming_attention(q, k, v, block_size, log_weights=None):
    if block_size < 1 or len(k) == 0 or len(k) != len(v):
        raise ValueError("attention 分块或 key/value 长度无效")
    maximum = q.new_full((len(q), 1), -torch.inf)
    total = q.new_zeros((len(q), 1))
    weighted = q.new_zeros((len(q), v.shape[-1]))
    for start in range(0, len(k), block_size):
        scores = q @ k[start:start + block_size].T / math.sqrt(q.shape[-1])
        if log_weights is not None:
            scores = scores + log_weights[start:start + block_size][None]
        next_maximum = torch.maximum(maximum, scores.amax(-1, keepdim=True))
        correction = (maximum - next_maximum).exp()
        probability = (scores - next_maximum).exp()
        weighted = weighted * correction + probability @ v[start:start + block_size]
        total = total * correction + probability.sum(-1, keepdim=True)
        maximum = next_maximum
    return weighted / total


class CrossAttention(nn.Module):
    def __init__(self, width, heads):
        super().__init__()
        self.heads = heads
        self.q = nn.Linear(width, width)
        self.k = nn.Linear(width, width)
        self.v = nn.Linear(width, width)
        self.out = nn.Linear(width, width)

    def forward(self, query, context, block_size, log_weights=None):
        q = self.q(query).chunk(self.heads, dim=-1)
        k = self.k(context).chunk(self.heads, dim=-1)
        v = self.v(context).chunk(self.heads, dim=-1)
        return self.out(torch.cat([streaming_attention(a, b, c, block_size, log_weights)
                                   for a, b, c in zip(q, k, v)], dim=-1))


class GeometryBlock(nn.Module):
    """预归一化注意力和前馈残差块；显式区分全局自注意力与 latent 交叉注意力。"""

    def __init__(self, width, heads, ffn_ratio):
        super().__init__()
        self.query_norm = nn.LayerNorm(width)
        self.context_norm = nn.LayerNorm(width)
        self.attention = CrossAttention(width, heads)
        self.ffn_norm = nn.LayerNorm(width)
        self.ffn = nn.Sequential(nn.Linear(width, width * ffn_ratio), nn.GELU(),
                                 nn.Linear(width * ffn_ratio, width))

    def forward(self, query, block_size, context=None):
        context = query if context is None else context
        updated = query + self.attention(self.query_norm(query), self.context_norm(context), block_size)
        return updated + self.ffn(self.ffn_norm(updated))
