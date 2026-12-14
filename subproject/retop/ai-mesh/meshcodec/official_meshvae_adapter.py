"""只读官方 MeshVAE 适配器与独立数值缓存，不修改上游代码或权重。"""

import hashlib
import importlib
import json
from pathlib import Path
import sys
import types

import numpy as np
import torch


def sha256(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def object_id(value):
    data = json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False).encode()
    return hashlib.sha256(data).hexdigest()


def vertex_token_mapping(source, retained, tolerance=1e-5):
    """在同一规范坐标系查对应；超差或多个候选均不强行指定标签。"""
    from scipy.spatial import cKDTree

    source, retained = np.asarray(source), np.asarray(retained)
    if (source.ndim != 2 or retained.ndim != 2 or source.shape[1] != 3 or retained.shape[1] != 3
            or not len(retained) or not np.isfinite(source).all() or not np.isfinite(retained).all()
            or not np.isfinite(tolerance) or tolerance <= 0):
        raise ValueError("顶点映射坐标或容差无效")
    distances, indices = cKDTree(retained).query(source, k=2)
    unique = (distances[:, 0] <= tolerance) & (distances[:, 1] > tolerance)
    return np.where(unique, indices[:, 0], -1).astype(np.int64).tolist()


def obj_vertex_positions(path):
    """标签使用OBJ原始v行顺序，避免UV拆点后的加载顺序冒充原索引。"""
    if Path(path).suffix.lower() != ".obj":
        return None
    points = []
    for line in Path(path).read_text(encoding="utf-8-sig").splitlines():
        columns = line.split()
        if columns and columns[0] == "v":
            if len(columns) < 4:
                raise ValueError("OBJ顶点坐标不足")
            points.append([float(value) for value in columns[1:4]])
    result = np.asarray(points, dtype=np.float64)
    if result.ndim != 2 or result.shape[1] != 3 or not np.isfinite(result).all():
        raise ValueError("OBJ原始顶点无效")
    return result


def save_latent(path, latent, metadata):
    """缓存不包含原顶点/面；校验和绑定数值及预处理身份。"""
    values = latent.detach().float().cpu().numpy()
    if values.ndim != 2 or not len(values) or not np.isfinite(values).all():
        raise ValueError("缓存必须包含非空有限二维 latent")
    info = dict(metadata, format="official-meshvae-latent-v1", shape=list(values.shape))
    info["values_sha256"] = hashlib.sha256(values.tobytes()).hexdigest()
    info["cache_id"] = object_id(info)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        np.savez_compressed(stream, latent=values,
                            metadata=np.array(json.dumps(info, ensure_ascii=False, allow_nan=False)))
    return info


def load_latent(path, codec_id=None, width=64):
    with np.load(path, allow_pickle=False) as data:
        if set(data.files) != {"latent", "metadata"}:
            raise ValueError("缓存字段不匹配")
        values = data["latent"]
        info = json.loads(str(data["metadata"].item()))
    if info.get("format") != "official-meshvae-latent-v1":
        raise ValueError("不是官方 MeshVAE latent 缓存")
    if info.get("cache_id") != object_id({k: v for k, v in info.items() if k != "cache_id"}):
        raise ValueError("缓存元数据指纹不匹配")
    if codec_id is not None and info.get("codec_id") != codec_id:
        raise ValueError("缓存 codec 身份不匹配")
    valid = (values.dtype == np.float32 and values.ndim == 2 and len(values) > 0
             and values.shape[-1] == width and np.isfinite(values).all())
    if not valid or list(values.shape) != info.get("shape"):
        raise ValueError("缓存 latent 维度/类型/有限值错误")
    if hashlib.sha256(values.tobytes()).hexdigest() != info.get("values_sha256"):
        raise ValueError("缓存数值指纹不匹配")
    return torch.from_numpy(values.copy()), info


def save_generation_latent(path, latent, mask, metadata):
    """独立完整缓存保留padding编码，不允许拿识别缓存补零代替。"""
    values = latent.detach().float().cpu().numpy()
    valid = mask.detach().cpu().numpy()
    if (values.ndim != 2 or not len(values) or not np.isfinite(values).all()
            or valid.dtype != np.bool_ or valid.shape != (len(values),) or not valid.any()):
        raise ValueError("完整latent或有效mask无效")
    info = dict(metadata, format="official-meshvae-generation-v2", shape=list(values.shape),
                values_sha256=hashlib.sha256(values.tobytes()).hexdigest(),
                mask_sha256=hashlib.sha256(valid.tobytes()).hexdigest(), latent_space="raw-posterior-mean")
    info["cache_id"] = object_id(info)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        np.savez_compressed(stream, latent=values, valid_mask=valid,
                            metadata=np.array(json.dumps(info, ensure_ascii=False, allow_nan=False)))
    return info


def load_generation_latent(path, codec_id=None, slots=4096, width=64):
    with np.load(path, allow_pickle=False) as data:
        if set(data.files) != {"latent", "valid_mask", "metadata"}:
            raise ValueError("需要完整生成v2缓存，不能使用识别缓存")
        values, mask = data["latent"], data["valid_mask"]
        info = json.loads(str(data["metadata"].item()))
    if (info.get("format") != "official-meshvae-generation-v2"
            or info.get("latent_space") != "raw-posterior-mean"
            or info.get("cache_id") != object_id({k: v for k, v in info.items() if k != "cache_id"})):
        raise ValueError("生成缓存格式/指纹不匹配")
    if codec_id is not None and info.get("codec_id") != codec_id:
        raise ValueError("生成缓存codec身份不匹配")
    if (values.dtype != np.float32 or values.shape != (slots, width) or not np.isfinite(values).all()
            or mask.dtype != np.bool_ or mask.shape != (slots,) or not mask.any()
            or info.get("shape") != [slots, width]):
        raise ValueError("生成缓存完整形状/mask无效")
    if (hashlib.sha256(values.tobytes()).hexdigest() != info.get("values_sha256")
            or hashlib.sha256(mask.tobytes()).hexdigest() != info.get("mask_sha256")):
        raise ValueError("生成缓存数值指纹不匹配")
    return torch.from_numpy(values.copy()), torch.from_numpy(mask.copy()), info


class OfficialMeshVAEAdapter:
    """每进程使用一个显式官方副本，要求已应用获准的输入坐标修正。"""

    def __init__(self, repository, config, weights, device="cpu", seed=42):
        from omegaconf import OmegaConf

        root = Path(repository).resolve()
        mesh_path = root / "meshflow/utils/mesh.py"
        fixed_sha = "5fe99f33fbf7f36d4427e8ddb2473fadb18e7832b496551522e29d705f4b51b1"
        if sha256(mesh_path) != fixed_sha:
            raise ValueError("请提供已验证的输入修正副本；适配器不会改写官方源码")
        for name, module in list(sys.modules.items()):
            if name == "meshflow" or name.startswith("meshflow."):
                origin = getattr(module, "__file__", None)
                if origin and not Path(origin).resolve().is_relative_to(root):
                    raise ValueError("进程已导入不同 MeshFlow 副本，请使用独立进程")
        sys.path.insert(0, str(root))
        try:
            build = importlib.import_module("meshflow.models.meshflow_vae").build_mesh_model
            self.mesh_type = importlib.import_module("meshflow.utils.mesh").Mesh
        finally:
            sys.path.remove(str(root))
        self.config = OmegaConf.load(config)
        self.seed = int(seed)
        self.device = torch.device(device)
        identity = {"representation": "official-meshvae-mean-v1", "weights": sha256(weights),
                    "config": sha256(config), "source": {str(p.relative_to(root)): sha256(p)
                    for p in sorted((root / "meshflow").rglob("*.py"))},
                    "preprocess": "official-build-topology+seeded-padding+obj-mapping-v2", "seed": self.seed,
                    "torch": torch.__version__, "numpy": np.__version__, "precision": "float32"}
        import trimesh
        identity["trimesh"] = trimesh.__version__
        self.identity = identity
        self.codec_id = object_id(identity)
        cfg = OmegaConf.to_container(self.config.system.mesh_model, resolve=True)
        cfg["pretrained_model_name_or_path"] = None
        self.model = build(cfg)
        checkpoint = torch.load(weights, mmap=True, map_location="cpu", weights_only=True)
        state = checkpoint.get("state_dict", checkpoint)
        filtered = {}
        for key, value in state.items():
            prefix = next((p for p in ("mesh_model.vae.", "mesh_model.") if key.startswith(p)), None)
            if prefix:
                filtered[key[len(prefix):]] = value
        self.model.load_state_dict(filtered, strict=True, assign=True)
        self.model.to(self.device).eval().requires_grad_(False)

    @torch.no_grad()
    def encode(self, source, output, full=False):
        if Path(output).exists():
            raise FileExistsError(f"拒绝覆盖缓存：{output}")
        mesh = self.mesh_type.load_mesh(str(source), normalize=False, preprocess=False)
        source_positions = obj_vertex_positions(source)
        raw = {"vertices": len(mesh.verts), "faces": len(mesh.faces)}
        source_count = len(source_positions) if source_positions is not None else raw["vertices"]
        if max(raw["vertices"], source_count) > int(self.config.data.n_verts):
            raise ValueError("源网格超出官方顶点容量，未抽样或截断")
        if not raw["faces"] or not torch.isfinite(mesh.verts).all():
            raise ValueError("源网格必须有面和有限坐标")
        mesh.preprocess()
        if not len(mesh.verts) or not len(mesh.faces):
            raise ValueError("预处理后网格为空")
        center = (mesh.verts.min(0).values + mesh.verts.max(0).values) / 2
        radius = torch.linalg.norm(mesh.verts - center, dim=-1).max()
        if not torch.isfinite(radius) or radius <= 0:
            raise ValueError("网格尺度无效")
        # 使用实例方法替换padding采样，既不修改上游文件，也不修改全局随机状态。
        generator = np.random.default_rng(self.seed)

        def sample(instance, count, return_face_idx=False):
            tm = instance.to_trimesh()
            points, indices = tm.sample(count, return_index=True, seed=generator)
            values = (torch.as_tensor(points, dtype=torch.float32, device=instance.device),
                      torch.as_tensor(tm.face_normals[indices].copy(), dtype=torch.float32,
                                      device=instance.device))
            return values + (torch.as_tensor(indices, device=instance.device),) if return_face_idx else values

        mesh.sample_surface = types.MethodType(sample, mesh)
        topology = mesh.build_topology(list(self.config.data.topology_feats_type),
                                       int(self.config.data.n_verts), int(self.config.data.max_degree))
        topology_hash = object_id({k: hashlib.sha256(v.cpu().numpy().tobytes()).hexdigest()
                                   for k, v in topology.items() if isinstance(v, torch.Tensor)})
        batch = {k: v.unsqueeze(0).to(self.device) if isinstance(v, torch.Tensor) else v
                 for k, v in topology.items()}
        encoded = self.model.encode(self.model.collect_input(batch), batch["padded_verts"],
                                    sample_posterior=False)
        ratio = self.model.encoder.downsample_ratio
        mask = batch["verts_mask"].squeeze(-1).bool().reshape(1, -1, ratio).any(-1)
        latent = encoded["z"][0, mask[0]]
        alignment = {"available": False, "reason": "部位映射需要OBJ原始v顺序及ratio=1"}
        if source_positions is not None and ratio == 1 and len(latent) == len(mesh.verts):
            mapping = vertex_token_mapping((source_positions - center.numpy()) / float(radius),
                                           mesh.verts.cpu().numpy())
            alignment = {"available": True, "source_order": "obj-v-lines", "ratio": 1,
                         "source_vertex_count": len(source_positions), "tolerance": 1e-5,
                         "source_vertex_to_token": mapping,
                         "covered_vertices": sum(index >= 0 for index in mapping)}
        info = {"codec_id": self.codec_id, "codec": self.identity, "source_sha256": sha256(source),
                "raw": raw, "processed": {"vertices": len(mesh.verts), "faces": len(mesh.faces)},
                "normalization": {"center": center.tolist(), "radius": float(radius)},
                "topology_sha256": topology_hash, "seed": self.seed, "alignment": alignment}
        if full:
            return save_generation_latent(output, encoded["z"][0], mask[0], info)
        return save_latent(output, latent, info)
