"""几何覆盖与范围约束；不把点集距离称为表面或拓扑验收。"""

import torch
from torch.nn import functional as F


def geometry_terms(predicted, target):
    """双向最近点距离不依赖编号；上下界约束避免整体收缩或平移。"""
    for points in (predicted, target):
        if points.ndim != 2 or points.shape[1] != 3 or len(points) < 1:
            raise ValueError("几何损失需要非空 [N,3] 点集")
        if not torch.isfinite(points).all():
            raise ValueError("几何损失输入含非有限坐标")
    # 小容量目标直接精确比较；明确使用平方距离，不随机抽掉顶点。
    distances = torch.cdist(predicted, target, compute_mode="donot_use_mm_for_euclid_dist").square()
    coverage = distances.min(0).values.mean() + distances.min(1).values.mean()
    bounds = F.mse_loss(predicted.amin(0), target.amin(0)) + F.mse_loss(predicted.amax(0), target.amax(0))
    return {"point_coverage": coverage, "bounds": bounds}


def reconstruction_objective(model, encoding, target, labels=None, coverage_weight=10.0, bounds_weight=2.0):
    """保留原坐标/连接/数量监督，附加几何约束；旧损失单独记录供对照。"""
    original, terms, prediction = model.loss(encoding, target, labels, return_prediction=True)
    geometry = geometry_terms(prediction["vertices"], target["vertices"])
    total = original + coverage_weight * geometry["point_coverage"] + bounds_weight * geometry["bounds"]
    return total, {"original_objective": original, **terms, **geometry}
