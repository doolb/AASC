"""共享三角骨干、感知输出和独立重建 latent；固定容量连接解码原型。"""

import math

import torch
from torch import nn
from torch.nn import functional as F

from .attention import CrossAttention, GeometryBlock
from .mesh import features, neighbor_mean


class MeshCodec(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.config = config
        width = config.width
        self.face_input = nn.Sequential(nn.Linear(19, width), nn.GELU(), nn.Linear(width, width))
        self.point_input = nn.Sequential(nn.Linear(3, width), nn.GELU(), nn.Linear(width, width))
        self.local = nn.Linear(width, width)
        self.norm = nn.LayerNorm(width)
        self.global_queries = nn.Parameter(torch.randn(config.global_capacity, width) / math.sqrt(width))
        self.mesh_queries = nn.Parameter(torch.randn(config.mesh_latent_count, width) / math.sqrt(width))
        self.gather = CrossAttention(width, config.heads)
        self.feedback = CrossAttention(width, config.heads)
        self.pool = CrossAttention(width, config.heads)
        self.exact = CrossAttention(width, config.heads)
        self.category_head = nn.Linear(width, len(config.categories))
        self.part_head = nn.Linear(width, len(config.parts))
        self.detail_head = nn.Linear(width, 1)
        self.vertex_queries = nn.Parameter(torch.randn(config.max_vertices, width) / math.sqrt(width))
        self.face_queries = nn.Parameter(torch.randn(config.max_faces, width) / math.sqrt(width))
        self.budget_input = nn.Linear(2, width)
        self.vertex_decoder = CrossAttention(width, config.heads)
        self.face_decoder = CrossAttention(width, config.heads)
        self.vertex_head = nn.Sequential(nn.Linear(width, width), nn.GELU(), nn.Linear(width, 3))
        self.corner_heads = nn.ModuleList([nn.Linear(width, width) for _ in range(3)])
        self.vertex_count_head = nn.Linear(width, config.max_vertices - 2)
        self.face_count_head = nn.Linear(width, config.max_faces)
        # 默认层数为零，旧配置与权重保持原计算图；大模型显式开启额外深度。
        self.encoder_blocks = nn.ModuleList([GeometryBlock(width, config.heads, config.ffn_ratio)
                                            for _ in range(config.encoder_layers)])
        self.vertex_blocks = nn.ModuleList([GeometryBlock(width, config.heads, config.ffn_ratio)
                                           for _ in range(config.decoder_layers)])
        self.face_blocks = nn.ModuleList([GeometryBlock(width, config.heads, config.ffn_ratio)
                                         for _ in range(config.decoder_layers)])

    def encode(self, batch, global_count=None):
        cfg = self.config
        count = cfg.resolve_count(global_count)
        geometry, area = features(batch)
        tokens = self.face_input(geometry)
        tokens = self.norm(tokens + self.local(neighbor_mean(tokens, batch["faces"])))
        isolated = self.point_input(batch["vertices"][batch["isolated"]])
        tokens = torch.cat((tokens, isolated), dim=0)
        if len(tokens) != len(batch["faces"]) + len(batch["isolated"]):
            raise RuntimeError("token 覆盖计数不一致，拒绝继续")
        # 孤立点没有面积，以平均面面积赋权，仍确实参与注意力与重建梯度。
        weights = torch.cat((area, area.mean().expand(len(isolated)))).clamp_min(1e-20).log()
        if cfg.attention_mode == "exact_global":
            if len(tokens) > cfg.exact_token_limit:
                raise ValueError(f"精确全局 token={len(tokens)} 超过限制 {cfg.exact_token_limit}；未降档")
            context = self.norm(tokens + self.exact(tokens, tokens, cfg.block_size, weights))
            for block in self.encoder_blocks:
                context = block(context, cfg.block_size)
            perception = (context * weights.softmax(0)[:, None]).sum(0, keepdim=True)
        else:
            perception = self.norm(self.global_queries[:count] + self.gather(self.global_queries[:count], tokens, cfg.block_size, weights))
            for layer in self.encoder_blocks:
                perception = layer(perception, cfg.block_size)
            pieces = []
            for block in tokens.split(cfg.block_size):
                pieces.append(self.norm(block + self.feedback(block, perception, cfg.block_size)))
            context = torch.cat(pieces)
        latent = self.norm(self.mesh_queries + self.pool(self.mesh_queries, context, cfg.block_size, weights))
        if len(context) != len(tokens):
            raise RuntimeError("上下文回传未覆盖全部输入 token")
        faces = context[:len(batch["faces"])]
        return {"mesh_latents": latent, "perception": perception,
                "category_logits": self.category_head(perception.mean(0)), "part_logits": self.part_head(faces),
                "detail_logits": self.detail_head(faces)[:, 0],
                "vertex_count_logits": self.vertex_count_head(latent.mean(0)),
                "face_count_logits": self.face_count_head(latent.mean(0)),
                "effective_global_count": count, "coverage": batch["coverage"]}

    def decode(self, latent, vertex_count, face_count):
        cfg = self.config
        if latent.shape != (cfg.mesh_latent_count, cfg.width) or not torch.isfinite(latent).all():
            raise ValueError("mesh latent 形状或数值无效")
        if type(vertex_count) is not int or not 3 <= vertex_count <= cfg.max_vertices:
            raise ValueError(f"目标顶点数必须在 3..{cfg.max_vertices}")
        if type(face_count) is not int or not 1 <= face_count <= cfg.max_faces:
            raise ValueError(f"目标三角面数必须在 1..{cfg.max_faces}")
        condition = self.budget_input(latent.new_tensor([vertex_count / cfg.max_vertices, face_count / cfg.max_faces]))
        vq = self.vertex_queries[:vertex_count] + condition
        fq = self.face_queries[:face_count] + condition
        vertices_hidden = vq + self.vertex_decoder(vq, latent, cfg.block_size)
        faces_hidden = fq + self.face_decoder(fq, latent, cfg.block_size)
        for layer in self.vertex_blocks:
            vertices_hidden = layer(vertices_hidden, cfg.block_size, latent)
        for layer in self.face_blocks:
            faces_hidden = layer(faces_hidden, cfg.block_size, latent)
        logits = torch.stack([head(faces_hidden) @ vertices_hidden.T / math.sqrt(cfg.width)
                              for head in self.corner_heads], dim=1)
        # 每个角点选择共享顶点索引；只屏蔽本面已选顶点，不隐瞒重复面等失败。
        chosen, blocked = [], torch.zeros_like(logits[:, 0], dtype=torch.bool)
        for corner in range(3):
            index = logits[:, corner].masked_fill(blocked, -torch.inf).argmax(-1)
            chosen.append(index)
            blocked = blocked.scatter(1, index[:, None], True)
        return {"vertices": self.vertex_head(vertices_hidden), "faces": torch.stack(chosen, dim=-1), "face_logits": logits}

    def loss(self, encoding, target, labels=None, return_prediction=False):
        vertices, faces = target["vertices"], target["faces"]
        prediction = self.decode(encoding["mesh_latents"], len(vertices), len(faces))
        losses = {
            "coordinates": F.mse_loss(prediction["vertices"], vertices),
            "connectivity": F.cross_entropy(prediction["face_logits"].flatten(0, 1), faces.flatten()),
            "vertex_count": F.cross_entropy(encoding["vertex_count_logits"][None], faces.new_tensor([len(vertices) - 3])),
            "face_count": F.cross_entropy(encoding["face_count_logits"][None], faces.new_tensor([len(faces) - 1])),
        }
        labels = labels or {}
        if "category" in labels:
            losses["category"] = F.cross_entropy(encoding["category_logits"][None], faces.new_tensor([labels["category"]]))
        if "parts" in labels:
            values = faces.new_tensor(labels["parts"])
            valid = values >= 0
            if valid.any():
                losses["parts"] = F.cross_entropy(encoding["part_logits"][valid], values[valid])
        if "details" in labels:
            values = vertices.new_tensor(labels["details"])
            valid = values >= 0
            if valid.any():
                losses["details"] = F.binary_cross_entropy_with_logits(encoding["detail_logits"][valid], values[valid])
        total = 10 * losses["coordinates"] + losses["connectivity"] + 0.1 * (losses["vertex_count"] + losses["face_count"])
        total = total + sum(losses.get(name, 0) for name in ("category", "parts", "details"))
        if return_prediction:
            return total, losses, prediction
        return total, losses
