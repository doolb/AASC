"""独立网格 VAE 原型：全输入编码、连续连接特征和显式候选面判别。

根据公开的网格变分表示思想自行实现，不加载或复制 MeshFlow 模型。
输入和输出按规范顶点次序对齐；提取仍是离散操作，不伪称完全可微。
"""

from dataclasses import asdict, dataclass
import itertools
import math

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from .mesh import features


@dataclass(frozen=True)
class MeshVAEConfig:
    width: int = 128
    heads: int = 4
    layers: int = 2
    latent_dim: int = 32
    edge_dim: int = 32
    merge_ratio: int = 4
    max_vertices: int = 4096
    candidate_limit: int = 100000
    pair_chunk: int = 8192

    def __post_init__(self):
        for key, value in asdict(self).items():
            if type(value) is not int or value < 1:
                raise ValueError(f"{key} 必须为正整数")
        if self.width < 4 or self.width % self.heads or self.max_vertices < 3:
            raise ValueError("width 至少为 4 且必须整除 heads，max_vertices 至少为 3")


class AttentionBlock(nn.Module):
    """预归一化残差注意力；使用现有 PyTorch SDPA，无外部 CUDA 插件。"""

    def __init__(self, width, heads):
        super().__init__()
        self.heads = heads
        self.q_norm = nn.LayerNorm(width)
        self.kv_norm = nn.LayerNorm(width)
        self.q = nn.Linear(width, width)
        self.kv = nn.Linear(width, width * 2)
        self.out = nn.Linear(width, width)
        self.ff = nn.Sequential(nn.LayerNorm(width), nn.Linear(width, width * 4),
                                nn.GELU(), nn.Linear(width * 4, width))

    def forward(self, query, context=None):
        context = query if context is None else context
        def heads(values):
            return values.reshape(len(values), self.heads, -1).transpose(0, 1)[None]
        q = heads(self.q(self.q_norm(query)))
        k, v = self.kv(self.kv_norm(context)).chunk(2, dim=-1)
        values = F.scaled_dot_product_attention(q, heads(k), heads(v))
        values = values[0].transpose(0, 1).reshape(len(query), -1)
        hidden = query + self.out(values)
        return hidden + self.ff(hidden)


def topology(batch):
    """所有真实边/面均参与特征；不焊接、裁剪或采样输入。"""
    vertices, faces = batch["vertices"], batch["faces"]
    count = len(vertices)
    edges = torch.cat((faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]))
    edges = torch.unique(edges.sort(-1).values, dim=0)
    directed = torch.cat((edges, edges.flip(-1)))
    degree = vertices.new_zeros(count).index_add(0, directed[:, 0], vertices.new_ones(len(directed)))
    neighbors = torch.zeros_like(vertices).index_add(0, directed[:, 0], vertices[directed[:, 1]])
    neighbors = neighbors / degree.clamp_min(1)[:, None] - vertices
    neighbors = neighbors * (degree > 0)[:, None]
    points = vertices[faces]
    cross = torch.linalg.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
    normals = torch.zeros_like(vertices).index_add(0, faces.flatten(), cross.repeat_interleave(3, 0))
    normals = F.normalize(normals, dim=-1)
    face_features, _ = features(batch)
    incident = vertices.new_zeros((count, 19)).index_add(
        0, faces.flatten(), face_features.repeat_interleave(3, 0))
    incident_count = vertices.new_zeros(count).index_add(0, faces.flatten(), vertices.new_ones(faces.numel()))
    incident = incident / incident_count.clamp_min(1)[:, None]
    # 多频位置编码保留小尺度变化；原始 XYZ 仍作为独立特征参与。
    frequencies = vertices.new_tensor([1., 2., 4., 8.]) * math.pi
    phase = (vertices[..., None] * frequencies).flatten(1)
    inputs = torch.cat((vertices, normals, neighbors, degree.log1p()[:, None],
                        incident, phase.sin(), phase.cos()), dim=-1)
    return {"inputs": inputs, "normals": normals, "edges": edges,
            "vertices": vertices, "faces": faces, "coverage": dict(batch["coverage"])}


class MeshVAE(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.config = config
        w, ratio = config.width, config.merge_ratio
        self.input = nn.Sequential(nn.Linear(53, w), nn.GELU(), nn.Linear(w, w))
        # 合并显式携带 padding mask；补位不冒充源顶点，且不进入全输入 cross-attention。
        self.merge = nn.Linear((w + 1) * ratio, w)
        self.gather = AttentionBlock(w, config.heads)
        self.encoder = nn.ModuleList([AttentionBlock(w, config.heads) for _ in range(config.layers)])
        self.posterior = nn.Sequential(nn.LayerNorm(w), nn.Linear(w, config.latent_dim * 2))
        self.from_latent = nn.Linear(config.latent_dim, w)
        self.decoder = nn.ModuleList([AttentionBlock(w, config.heads) for _ in range(config.layers)])
        self.split = nn.Linear(w, w * ratio)
        self.expand = AttentionBlock(w, config.heads)
        self.output_norm = nn.LayerNorm(w)
        self.position = nn.Linear(w, 3)
        self.normal = nn.Linear(w, 3)
        self.valid = nn.Linear(w, 1)
        self.edge = nn.Linear(w, config.edge_dim)
        self.edge_score = nn.Sequential(nn.Linear(config.edge_dim * 2 + 3, w // 2),
                                        nn.GELU(), nn.Linear(w // 2, 1))
        self.face_score = nn.Sequential(nn.Linear(config.edge_dim * 2 + 4, w // 2),
                                        nn.GELU(), nn.Linear(w // 2, 1))

    def encode(self, data, sample=None):
        cfg = self.config
        count = len(data["vertices"])
        if count < 3 or count > cfg.max_vertices:
            raise ValueError(f"顶点数 {count} 超出 3..{cfg.max_vertices}，未截断输入")
        tokens = self.input(data["inputs"])
        mask = tokens.new_ones((count, 1))
        group_input = torch.cat((tokens, mask), dim=-1)
        padding = (-count) % cfg.merge_ratio
        group_input = F.pad(group_input, (0, 0, 0, padding))
        merged = self.merge(group_input.reshape(-1, (cfg.width + 1) * cfg.merge_ratio))
        merged = self.gather(merged, tokens)
        for layer in self.encoder:
            merged = layer(merged)
        mean, logvar = self.posterior(merged).chunk(2, dim=-1)
        logvar = logvar.clamp(-12., 8.)
        sample = self.training if sample is None else sample
        z = mean + torch.randn_like(mean) * (0.5 * logvar).exp() if sample else mean
        kl = 0.5 * (mean.square() + logvar.exp() - 1 - logvar).mean()
        return {"z": z, "mean": mean, "logvar": logvar, "kl": kl,
                "coverage": data["coverage"]}

    def decode(self, z):
        cfg = self.config
        maximum = math.ceil(cfg.max_vertices / cfg.merge_ratio)
        if z.ndim != 2 or z.shape[1] != cfg.latent_dim or not 1 <= len(z) <= maximum:
            raise ValueError("latent 形状超出该 MeshVAE 配置")
        if not torch.isfinite(z).all():
            raise ValueError("latent 含非有限值")
        hidden = self.from_latent(z)
        for layer in self.decoder:
            hidden = layer(hidden)
        slots = self.split(hidden).reshape(-1, cfg.width)
        slots = self.output_norm(self.expand(slots, hidden))
        return {"vertices": self.position(slots), "normals": F.normalize(self.normal(slots), dim=-1),
                "mask_logits": self.valid(slots)[:, 0], "edge_features": self.edge(slots)}

    def edge_logits(self, prediction, pairs):
        embedding = prediction["edge_features"][pairs]
        delta = prediction["vertices"][pairs[:, 0]] - prediction["vertices"][pairs[:, 1]]
        symmetric = torch.cat(((embedding[:, 0] - embedding[:, 1]).abs(),
                               embedding[:, 0] * embedding[:, 1], delta.square()), dim=-1)
        return self.edge_score(symmetric)[:, 0]

    def face_logits(self, prediction, faces):
        embedding = prediction["edge_features"][faces]
        points = prediction["vertices"][faces]
        edges = (points - points.roll(1, dims=1)).square().sum(-1).sort(-1).values
        area = torch.linalg.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]).norm(dim=-1)
        symmetric = torch.cat((embedding.mean(1), embedding.amax(1), edges, area[:, None]), dim=-1)
        return self.face_score(symmetric)[:, 0]


def triangle_candidates(edges, limit):
    """仅枚举三边环，不判定它们都是真实面；资源超限明确失败。"""
    adjacency = {}
    for left, right in edges:
        adjacency.setdefault(int(left), set()).add(int(right))
        adjacency.setdefault(int(right), set()).add(int(left))
    candidates = []
    for left in sorted(adjacency):
        for right in sorted(v for v in adjacency[left] if v > left):
            for third in sorted(v for v in adjacency[left] & adjacency[right] if v > right):
                candidates.append((left, right, third))
                if len(candidates) > limit:
                    raise ValueError(f"三边环候选超过上限 {limit}，未截断为成功结果")
    return np.asarray(candidates, dtype=np.int64).reshape(-1, 3)


def training_labels(data, seed=42):
    """所有正边/面保留；负监督兼顾邻近非边、伪三边环与随机组合。"""
    v, f = data["vertices"], data["faces"]
    count = len(v)
    rng = np.random.default_rng(seed)
    true_edges = {tuple(row) for row in data["edges"].cpu().tolist()}
    true_faces = {tuple(sorted(row)) for row in f.cpu().tolist()}
    if count <= 32:
        pairs = set(itertools.combinations(range(count), 2))
        triples = set(itertools.combinations(range(count), 3))
    else:
        # 只对监督做负采样；编码仍使用全部点、边和面。
        nearest = torch.cdist(v, v).topk(min(17, count), largest=False).indices.cpu().tolist()
        pairs = {tuple(sorted((i, j))) for i, near in enumerate(nearest) for j in near if i != j}
        pairs |= {tuple(sorted(row)) for row in rng.integers(count, size=(len(true_edges) * 3, 2)) if row[0] != row[1]}
        triples = {tuple(row) for row in triangle_candidates(true_edges, max(100000, len(f) * 10))}
        # 沿真实边生成局部非面，避免只有简单远距离负例。
        for i, j in true_edges:
            for k in nearest[i][1:5]:
                if k != j:
                    triples.add(tuple(sorted((i, j, k))))
        triples |= {tuple(sorted(row)) for row in rng.integers(count, size=(len(true_faces) * 3, 3)) if len(set(row)) == 3}
    pairs = sorted(pairs | true_edges)
    triples = sorted(triples | true_faces)
    return {"pairs": torch.tensor(pairs, device=v.device, dtype=torch.long).reshape(-1, 2),
            "edge_labels": v.new_tensor([p in true_edges for p in pairs]),
            "triangles": torch.tensor(triples, device=v.device, dtype=torch.long).reshape(-1, 3),
            "face_labels": v.new_tensor([t in true_faces for t in triples])}


def balanced_bce(logits, labels):
    values = F.binary_cross_entropy_with_logits(logits, labels, reduction="none")
    groups = [values[labels == label].mean() for label in (0, 1) if (labels == label).any()]
    return sum(groups) / len(groups)


def objective(model, data, labels, kl_weight=1e-5):
    encoding = model.encode(data)
    pred = model.decode(encoding["z"])
    count = len(data["vertices"])
    mask = (torch.arange(len(pred["vertices"]), device=data["vertices"].device) < count).float()
    normals_valid = data["normals"].norm(dim=-1) > .5
    normal_loss = pred["normals"].sum() * 0
    if normals_valid.any():
        normal_loss = (1 - (pred["normals"][:count][normals_valid] * data["normals"][normals_valid]).sum(-1)).mean()
    terms = {"coordinates": F.mse_loss(pred["vertices"][:count], data["vertices"]),
             "normals": normal_loss, "mask": balanced_bce(pred["mask_logits"], mask),
             "edges": balanced_bce(model.edge_logits(pred, labels["pairs"]), labels["edge_labels"]),
             "faces": balanced_bce(model.face_logits(pred, labels["triangles"]), labels["face_labels"]),
             "kl": encoding["kl"]}
    total = 20 * terms["coordinates"] + .2 * terms["normals"] + .5 * terms["mask"]
    total = total + terms["edges"] + terms["faces"] + kl_weight * terms["kl"]
    return total, terms


@torch.no_grad()
def extract(model, pred, threshold=.5):
    """自由提取仅使用解码输出；不使用真值索引、数量、邻居或坐标。"""
    if not 0 < threshold < 1:
        raise ValueError("threshold 必须在 0..1 内")
    cfg = model.config
    valid = torch.where(pred["mask_logits"].sigmoid() >= threshold)[0]
    if len(valid) > cfg.max_vertices:
        raise ValueError("有效顶点超过配置容量")
    pairs = torch.triu_indices(len(valid), len(valid), offset=1, device=valid.device).T
    selected = []
    for chunk in pairs.split(cfg.pair_chunk):
        if len(chunk):
            keep = model.edge_logits(pred, valid[chunk]).sigmoid() >= threshold
            selected.extend(chunk[keep].cpu().tolist())
    candidates = triangle_candidates(selected, cfg.candidate_limit)
    accepted = []
    for start in range(0, len(candidates), cfg.pair_chunk):
        chunk = torch.tensor(candidates[start:start + cfg.pair_chunk], device=valid.device)
        keep = model.face_logits(pred, valid[chunk]).sigmoid() >= threshold
        accepted.extend(chunk[keep].cpu().tolist())
    faces = np.asarray(accepted, dtype=np.int64).reshape(-1, 3)
    vertices = pred["vertices"][valid].cpu().numpy()
    normals = pred["normals"][valid].cpu().numpy()
    if len(faces):
        points = vertices[faces]
        cross = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
        reverse = (cross * normals[faces].mean(1)).sum(-1) < 0
        faces[reverse] = faces[reverse][:, [0, 2, 1]]
    return vertices, faces, {"valid_slots": valid.cpu().tolist(), "predicted_edges": len(selected),
                             "candidate_triangles": len(candidates), "selected_triangles": len(faces),
                             "automatic_hole_filling": False}
