"""依据 MeshFlow 论文独立实现的 MeshVAE；不是官方权重兼容层。

论文/公开代码差异及所用约定见 docs/design/meshvae-paper-reproduction.md。
连接score方向遵循论文式(4)、附录与官方提取代码，而非正文式(2)。
"""

from dataclasses import asdict, dataclass
import math

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from torch.utils.checkpoint import checkpoint

from .meshvae import triangle_candidates
from .meshvae_paper_data import pair_labels


@dataclass(frozen=True)
class PaperMeshVAEConfig:
    width: int = 1024
    heads: int = 16
    encoder_layers: int = 8
    decoder_layers: int = 8
    latent_dim: int = 64
    edge_dim: int = 32
    merge_ratio: int = 4
    n_samples: int = 256
    max_degree: int = 50
    bands: int = 16
    pair_chunk: int = 128
    candidate_limit: int = 100000
    tau: float = 0.6
    negative_weight: float = 0.01
    kl_weight: float = 0.001
    activation_checkpoint: bool = True
    learnable_position: bool = False
    adjacency_scope: str = "all_slots"

    def __post_init__(self):
        for key in ("width", "heads", "encoder_layers", "decoder_layers", "latent_dim", "edge_dim",
                    "merge_ratio", "n_samples", "max_degree", "bands", "pair_chunk", "candidate_limit"):
            if type(getattr(self, key)) is not int or getattr(self, key) < 1:
                raise ValueError(f"{key}必须为正整数")
        if self.width % self.heads or self.width % self.merge_ratio or self.n_samples % self.merge_ratio:
            raise ValueError("width须整除heads/merge_ratio，n_samples须整除merge_ratio")
        if self.n_samples < 3 or self.edge_dim % 2 or self.bands > 24:
            raise ValueError("容量至少3，edge_dim须为偶数，bands最多24")
        for key in ("tau", "negative_weight", "kl_weight"):
            if not math.isfinite(getattr(self, key)) or getattr(self, key) < 0:
                raise ValueError(f"{key}必须有限且非负")
        if self.adjacency_scope not in ("all_slots", "real_vertices"):
            raise ValueError("未知邻接监督范围")


class StableNorm(nn.LayerNorm):
    def forward(self, value):
        return F.layer_norm(value.float(), self.normalized_shape, self.weight.float(),
                            self.bias.float(), self.eps).to(value.dtype)


class HeadRMS(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.weight = nn.Parameter(torch.ones(dim))

    def forward(self, value):
        normalized = value.float() * (value.float().square().mean(-1, keepdim=True) + 1e-5).rsqrt()
        return (normalized * self.weight.float()).to(value.dtype)


class PaperAttention(nn.Module):
    def __init__(self, width, heads):
        super().__init__()
        self.heads = heads
        self.q = nn.Linear(width, width, bias=False)
        self.k = nn.Linear(width, width, bias=False)
        self.v = nn.Linear(width, width, bias=False)
        self.q_norm, self.k_norm = HeadRMS(width // heads), HeadRMS(width // heads)
        self.out = nn.Linear(width, width)

    def forward(self, query, context):
        def split(value):
            return value.reshape(len(value), self.heads, -1).transpose(0, 1)[None]
        q, k, v = self.q_norm(split(self.q(query))), self.k_norm(split(self.k(context))), split(self.v(context))
        value = F.scaled_dot_product_attention(q, k, v)[0].transpose(0, 1).reshape(len(query), -1)
        return self.out(value)


class PaperBlock(nn.Module):
    def __init__(self, width, heads):
        super().__init__()
        self.norm = StableNorm(width, eps=1e-5)
        self.attention = PaperAttention(width, heads)
        self.ff_norm = nn.LayerNorm(width, eps=1e-5)
        self.ff = nn.Sequential(nn.Linear(width, width * 4), nn.GELU(), nn.Linear(width * 4, width))

    def forward(self, value, context=None):
        query = self.norm(value)
        value = value + self.attention(query, query if context is None else context)
        return value + self.ff(self.ff_norm(value))


def fourier(value, bands):
    # 高频sin/cos必须在FP32中计算，避免FP16频率与相位溢出。
    with torch.autocast(device_type=value.device.type, enabled=False):
        frequencies = 2. ** torch.arange(bands, device=value.device, dtype=torch.float32)
        phase = (value.float()[..., None] * frequencies).flatten(1)
        return torch.cat((value.float(), phase.sin(), phase.cos()), dim=-1)


class PaperMeshVAE(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.config = config
        w, r = config.width, config.merge_ratio
        self.input = nn.Linear(6 * (1 + 2 * config.bands) + 3 * config.max_degree, w)
        self.merge = nn.Linear(w * r, w)
        self.gather = PaperBlock(w, config.heads)
        self.encoder = nn.ModuleList([PaperBlock(w, config.heads) for _ in range(config.encoder_layers)])
        self.enc_norm = StableNorm(w)
        self.posterior = nn.Linear(w, 2 * config.latent_dim)
        self.from_latent = nn.Linear(config.latent_dim, w)
        self.decoder = nn.ModuleList([PaperBlock(w, config.heads) for _ in range(config.decoder_layers)])
        self.split = nn.Linear(w // r, w)
        self.expand = PaperBlock(w, config.heads)
        self.dec_norm = StableNorm(w)
        self.position_embedding = nn.Parameter(torch.zeros(config.n_samples, w)) if config.learnable_position else None
        def head(dim):
            return nn.Sequential(nn.Linear(w, w // 2), nn.LeakyReLU(), nn.Linear(w // 2, dim))
        self.position, self.normal, self.mask, self.edge = head(3), head(3), head(1), head(config.edge_dim)

    def block(self, layer, *args):
        if self.training and self.config.activation_checkpoint and torch.is_grad_enabled():
            return checkpoint(layer, *args, use_reentrant=False)
        return layer(*args)

    def encode(self, data, sample=None):
        cfg = self.config
        if len(data["padded_vertices"]) != cfg.n_samples:
            raise ValueError("输入槽位与配置不一致，未截断")
        inputs = torch.cat((fourier(data["padded_vertices"], cfg.bands),
                            fourier(data["padded_normals"], cfg.bands), data["neighbors"]), -1)
        tokens = self.input(inputs)
        hidden = self.merge(tokens.reshape(-1, cfg.width * cfg.merge_ratio))
        hidden = self.block(self.gather, hidden, tokens)
        for layer in self.encoder:
            hidden = self.block(layer, hidden)
        params = self.posterior(self.enc_norm(hidden)).float()
        mean, logvar = params.chunk(2, -1)
        logvar = logvar.clamp(-30., 20.)
        sample = self.training if sample is None else sample
        z = mean + torch.randn_like(mean) * (logvar * .5).exp() if sample else mean
        return {"z": z, "mean": mean, "logvar": logvar,
                "kl": .5 * (mean.square() + logvar.exp() - 1 - logvar).mean()}

    def decode(self, z):
        cfg = self.config
        expected = (cfg.n_samples // cfg.merge_ratio, cfg.latent_dim)
        if tuple(z.shape) != expected or not torch.isfinite(z).all():
            raise ValueError(f"latent必须为有限{expected}")
        hidden = self.from_latent(z)
        for layer in self.decoder:
            hidden = self.block(layer, hidden)
        # 按通道拆开，再投影；不是先扩展到4W后按顶点reshape。
        query = self.split(hidden.reshape(cfg.n_samples, cfg.width // cfg.merge_ratio))
        if self.position_embedding is not None:
            query = query + self.position_embedding
        output = self.dec_norm(self.block(self.expand, query, hidden))
        return {"vertices": self.position(output).float(), "normals": self.normal(output).float().tanh(),
                "mask_logits": self.mask(output)[:, 0].float(), "edge_features": self.edge(output).float()}


def space_time(left, right):
    """返回空间半部平方距离减时间半部平方距离；不是非负的欧氏距离。"""
    with torch.autocast(device_type=left.device.type, enabled=False):
        left_s, left_t = left.float().chunk(2, -1)
        right_s, right_t = right.float().chunk(2, -1)
        def squared(a, b):
            return (a.square().sum(-1)[:, None] + b.square().sum(-1)[None, :] - 2 * a @ b.T).clamp_min(0)
        return squared(left_s, right_s) - squared(left_t, right_t)


def adjacency_loss(embedding, data, config):
    count = len(embedding) if config.adjacency_scope == "all_slots" else len(data["vertices"])
    columns = torch.arange(count, device=embedding.device)
    positive = data["positive_pairs"] if config.adjacency_scope == "all_slots" else len(data["edges"])
    negative = count * (count - 1) // 2 - positive
    pos_sum, neg_sum = embedding.sum() * 0, embedding.sum() * 0
    for rows in columns.split(config.pair_chunk):
        # checkpoint避免所有分块的点对激活同时常驻；保留完整点对梯度。
        def chunk(values, indices):
            scores = space_time(values[indices], values[:count]) - config.tau
            valid = indices[:, None] < columns[None, :]
            labels = pair_labels(data, indices, columns)
            return F.softplus(-scores)[valid & labels].sum(), F.softplus(scores)[valid & ~labels].sum()
        if embedding.requires_grad and config.activation_checkpoint:
            pos, neg = checkpoint(chunk, embedding, rows, use_reentrant=False)
        else:
            pos, neg = chunk(embedding, rows)
        pos_sum, neg_sum = pos_sum + pos, neg_sum + neg
    pos_mean, neg_mean = pos_sum / max(positive, 1), neg_sum / max(negative, 1)
    factor = negative / max(positive, 1)
    return pos_mean + config.negative_weight * factor * neg_mean, pos_mean, neg_mean


def objective(model, data, sample=None):
    encoded = model.encode(data, sample)
    pred = model.decode(encoded["z"])
    n = len(data["vertices"])
    adj, pos, neg = adjacency_loss(pred["edge_features"], data, model.config)
    terms = {"coordinates": F.mse_loss(pred["vertices"][:n], data["vertices"]),
             "normals": F.mse_loss(pred["normals"][:n], data["normals"]),
             "mask": F.binary_cross_entropy_with_logits(pred["mask_logits"], data["mask"]),
             "adjacency": adj, "positive": pos, "negative": neg, "kl": encoded["kl"]}
    total = terms["coordinates"] + terms["normals"] + terms["mask"] + adj + model.config.kl_weight * encoded["kl"]
    return total, terms


@torch.no_grad()
def predicted_edges(pred, config, slots=None):
    slots = torch.where(pred["mask_logits"] > 0)[0] if slots is None else slots
    embedding = pred["edge_features"][slots]
    columns = torch.arange(len(slots), device=slots.device)
    edges = []
    for rows in columns.split(config.pair_chunk):
        keep = (space_time(embedding[rows], embedding) > config.tau) & (rows[:, None] < columns[None, :])
        i, j = torch.where(keep)
        edges.extend(torch.stack((rows[i], j), -1).cpu().tolist())
    return slots, edges


@torch.no_grad()
def extract(pred, config):
    if any(not torch.isfinite(value).all() for value in pred.values()):
        raise ValueError("解码结果含非有限值")
    slots, edges = predicted_edges(pred, config)
    faces = triangle_candidates(edges, config.candidate_limit)
    if len(faces) == 0:
        raise ValueError(f"没有可提取三角面（有效点{len(slots)}，边{len(edges)}）")
    vertices = pred["vertices"][slots].cpu().numpy()
    normals = pred["normals"][slots].cpu().numpy()
    points = vertices[faces]
    cross = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
    reverse = (cross * normals[faces].mean(1)).sum(-1) < 0
    faces[reverse] = faces[reverse][:, [0, 2, 1]]
    return vertices, faces, {"valid_slots": slots.cpu().tolist(), "predicted_edges": len(edges),
                            "selected_triangles": len(faces), "automatic_hole_filling": False}
