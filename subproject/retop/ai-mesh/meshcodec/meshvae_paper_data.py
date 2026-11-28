"""MeshVAE v2 输入：保留原元素，补点只增加训练槽位，不代替源网格。"""

import torch
from torch.nn import functional as F


def build_data(batch, config, seed=42):
    """按真实坐标找补点的最近原顶点；不把面索引误当作空间坐标。"""
    v, f = batch["vertices"], batch["faces"]
    count, capacity = len(v), config.n_samples
    if not 3 <= count <= capacity:
        raise ValueError(f"原顶点数{count}超出容量{capacity}，未截断输入")
    edges = torch.cat((f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]])).sort(-1).values.unique(dim=0)
    adjacency = torch.zeros((count, count), dtype=torch.bool, device=v.device)
    adjacency[edges[:, 0], edges[:, 1]] = True
    adjacency[edges[:, 1], edges[:, 0]] = True
    degree = adjacency.sum(1)
    if int(degree.max()) > config.max_degree:
        raise ValueError(f"顶点度超过{config.max_degree}，未裁剪邻居")
    tri = v[f]
    cross = torch.linalg.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    normals = torch.zeros_like(v).index_add(0, f.flatten(), cross.repeat_interleave(3, 0))
    normals = F.normalize(normals, dim=-1)
    neighbors = v.new_zeros((count, config.max_degree, 3))
    # 固定按规范顶点编号排列邻居；保留每一个邻居，不平均成单个向量。
    for index in range(count):
        indices = torch.where(adjacency[index])[0]
        neighbors[index, :len(indices)] = v[indices]
    owner = torch.arange(count, device=v.device)
    padded_v, padded_n = v, normals
    extra = capacity - count
    if extra:
        generator = torch.Generator(device=v.device).manual_seed(seed)
        faces = torch.multinomial(cross.norm(dim=-1), extra, replacement=True, generator=generator)
        uv = torch.rand((extra, 2), generator=generator, device=v.device)
        root = uv[:, 0].sqrt()
        bary = torch.stack((1 - root, root * (1 - uv[:, 1]), root * uv[:, 1]), dim=-1)
        points = (tri[faces] * bary[..., None]).sum(1)
        nearest = torch.cat([torch.cdist(part, v).argmin(1) for part in points.split(256)])
        owner = torch.cat((owner, nearest))
        padded_v = torch.cat((v, points))
        padded_n = torch.cat((normals, F.normalize(cross[faces], dim=-1)))
    copies = torch.bincount(owner, minlength=count)
    positive_pairs = int((adjacency * copies[:, None] * copies[None, :]).sum().item() // 2)
    return {"vertices": v, "faces": f, "normals": normals, "edges": edges,
            "padded_vertices": padded_v, "padded_normals": padded_n,
            "neighbors": neighbors[owner].flatten(1), "owner": owner,
            "adjacency": adjacency, "positive_pairs": positive_pairs,
            "mask": (torch.arange(capacity, device=v.device) < count).float(),
            "coverage": dict(batch["coverage"]), "transform": batch["transform"], "padding_seed": seed}


def pair_labels(data, rows, columns):
    """仅通过owner传播原邻接，不用采样后的空间距离创造连接标签。"""
    return data["adjacency"][data["owner"][rows, None], data["owner"][columns][None, :]]
