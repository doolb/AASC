"""有界下载 Objaverse 小样本；可把输出目录直接设为 Colab 挂载的 Drive。"""

import argparse
from collections import Counter, defaultdict, deque
import gzip
import hashlib
import json
from pathlib import Path
import random
import re
import urllib.request
import zipfile

import numpy as np

from .glb import read_glb


REVISION = "556637099bf4fa79ea7b239d0d9c328b8a2e9ac8"
BASE = "https://huggingface.co/datasets/allenai/objaverse/resolve/"


def sha(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_json(path, value):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


class DownloadCache:
    """有校验侧车的缓存；先完成临时文件再发布，不把断线半包当成功。"""

    def __init__(self, root, budget_bytes):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.budget = budget_bytes
        self.used = 0

    def fetch(self, url, relative, max_bytes):
        path = self.root / relative
        if not path.resolve().is_relative_to(self.root.resolve()):
            raise ValueError("缓存路径越界")
        sidecar = path.with_suffix(path.suffix + ".download.json")
        if path.exists() and sidecar.exists():
            saved = json.loads(sidecar.read_text(encoding="utf-8"))
            if saved["url"] != url or saved["sha256"] != sha(path) or path.stat().st_size > max_bytes:
                raise ValueError("缓存身份或 SHA256 不匹配，请人工检查")
            return path
        if self.used >= self.budget:
            raise RuntimeError("本次下载达到总字节上限")
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(path.suffix + ".partial")
        size = 0
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "ai-mesh-dataset/1"})
            with urllib.request.urlopen(request, timeout=45) as response, temporary.open("wb") as stream:
                length = int(response.headers.get("Content-Length", "0"))
                if length > max_bytes:
                    raise ValueError("文件超过单文件下载上限")
                while block := response.read(128 * 1024):
                    size += len(block)
                    self.used += len(block)
                    if self.used > self.budget:
                        raise RuntimeError("本次下载达到总字节上限")
                    if size > max_bytes:
                        raise ValueError("文件超过单文件下载上限")
                    stream.write(block)
            temporary.replace(path)
            write_json(sidecar, {"url": url, "sha256": sha(path), "bytes": size})
        except Exception:
            temporary.unlink(missing_ok=True)
            raise
        return path


def geometry_fingerprint(mesh):
    """归一化后按几何三角坐标去重；忽略绕序和 UV 拆点，不改变训练网格。"""
    v = mesh.vertices.astype(np.float64)
    v = (v - (v.max(0) + v.min(0)) / 2) / np.ptp(v, axis=0).max()
    points = np.round(v, decimals=6)
    triangles = [tuple(sorted(tuple(p) for p in points[face])) for face in mesh.faces]
    # 孤立顶点也进入身份；此指纹不声称能识别旋转或语义近似副本。
    payload = json.dumps([sorted(triangles), sorted(set(map(tuple, points)))], separators=(",", ":"))
    return hashlib.sha256(payload.encode()).hexdigest()


def split_assets(records, seed=42):
    groups = defaultdict(list)
    for record in records:
        groups[record["geometry_sha256"]].append(record)
    keys = sorted(groups)
    random.Random(seed).shuffle(keys)
    if len(keys) < 3:
        raise ValueError("至少需要三个不同几何资产才可划分数据")
    held = max(1, len(keys) // 10)
    result = {"test": [], "val": [], "train": []}
    for name, subset in (("test", keys[:held]), ("val", keys[held:2*held]), ("train", keys[2*held:])):
        result[name] = [row for key in subset for row in groups[key]]
    return result


def sampling_bucket(annotation):
    names = {entry.get("name", "") for entry in annotation.get("categories", [])}
    taxonomy = {
        "character": {"characters-creatures", "people"},
        "animal": {"animals-pets"},
        "vehicle": {"cars-vehicles"},
        "equipment": {"weapons-military", "sports-fitness"},
        "furniture": {"furniture-home"},
        "machine": {"electronics-gadgets", "science-technology"},
        "environment": {"architecture", "nature-plants"},
        "object": {"food-drink", "fashion-style", "art-abstract", "music"},
    }
    return next((key for key, values in taxonomy.items() if names & values), "unclassified")


def candidates(cache, revision, shards, max_vertices, max_faces, seed):
    buckets = defaultdict(list)
    for index in range(shards):
        shard = f"000-{index:03d}"
        relative = f"metadata/{shard}.json.gz"
        path = cache.fetch(f"{BASE}{revision}/{relative}", relative, 24 * 1024**2)
        with gzip.open(path, "rb") as stream:
            # 分片解压上限避免损坏输入导致不受控分配。
            payload = stream.read(160 * 1024**2 + 1)
        if len(payload) > 160 * 1024**2:
            raise ValueError("元数据分片解压超过限制")
        annotations = json.loads(payload)
        for uid, row in annotations.items():
            eligible = (re.fullmatch(r"[a-f0-9]{32}", uid)
                        and row.get("license") in {"by", "cc0"}
                        and row.get("animationCount", 0) == 0
                        and 3 <= row.get("vertexCount", 0) <= max_vertices
                        and 1 <= row.get("faceCount", 0) <= max_faces)
            if eligible:
                buckets[sampling_bucket(row)].append((uid, shard, row))
        print(f"metadata {shard}: {len(annotations)} 件，累计候选 {sum(map(len, buckets.values()))}", flush=True)
    rng = random.Random(seed)
    queues = {}
    for key in sorted(buckets):
        rows = sorted(buckets[key], key=lambda item: item[0])
        rng.shuffle(rows)
        queues[key] = deque(rows)
    # 按元数据粗类别轮流尝试，不把这些标签写进监督清单。
    while any(queues.values()):
        for key in queues:
            if queues[key]:
                yield key, queues[key].popleft()


def prepare_dataset(root, limit=150, shards=4, max_vertices=256, max_faces=512,
                    max_download_mib=1024, max_asset_mib=8, seed=42, revision=REVISION):
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise ValueError("revision 必须固定为完整 commit SHA")
    if not 3 <= limit <= 300 or not 1 <= shards <= 160 or min(max_vertices, max_faces, max_download_mib, max_asset_mib) < 1:
        raise ValueError("数据规模/容量参数无效")
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    config = dict(limit=limit, shards=shards, max_vertices=max_vertices, max_faces=max_faces,
                  max_download_mib=max_download_mib, max_asset_mib=max_asset_mib, seed=seed, revision=revision)
    settings = root / "request.json"
    if settings.exists() and json.loads(settings.read_text()) != config:
        raise ValueError("输出目录配置不同，请使用新目录")
    if (root / "summary.json").exists():
        raise FileExistsError("数据集已经发布；请使用归档，或用新目录准备新版本")
    write_json(settings, config)
    cache = DownloadCache(root / "cache", max_download_mib * 1024**2)
    (root / "meshes").mkdir(exist_ok=True)
    records, rejects, identities = [], [], set()
    for bucket, (uid, shard, annotation) in candidates(cache, revision, shards, max_vertices, max_faces, seed):
        relative = f"glbs/{shard}/{uid}.glb"
        url = f"{BASE}{revision}/{relative}"
        try:
            path = cache.fetch(url, relative, max_asset_mib * 1024**2)
            mesh = read_glb(path, max_vertices, max_faces)
            identity = geometry_fingerprint(mesh)
            if identity in identities:
                raise ValueError("重复几何指纹")
            target = root / "meshes" / f"{uid}.npz"
            np.savez_compressed(target, vertices=mesh.vertices, faces=mesh.faces)
            identities.add(identity)
            user = annotation.get("user", {})
            records.append({"uid": uid, "source": f"meshes/{uid}.npz", "name": annotation.get("name"),
                            "author": user.get("displayName") or user.get("username"), "author_url": user.get("profileUrl"),
                            "license": annotation["license"], "license_version": "not specified in snapshot",
                            "viewer_url": annotation.get("viewerUrl"), "download_url": url,
                            "sampling_bucket": bucket, "categories": annotation.get("categories", []),
                            "vertices": len(mesh.vertices), "faces": len(mesh.faces), "raw_sha256": sha(path),
                            "mesh_sha256": sha(target), "geometry_sha256": identity})
            print(f"accepted {len(records)}/{limit}: {bucket}, V={len(mesh.vertices)} F={len(mesh.faces)}", flush=True)
        except RuntimeError:
            write_json(root / "interrupted.json", {"accepted": len(records), "rejects": rejects, "reason": "download budget"})
            raise
        except (ValueError, KeyError, IndexError, TypeError, OSError) as error:
            rejects.append({"uid": uid, "reason": str(error)[:500]})
            print(f"rejected {uid}: {str(error)[:120]}", flush=True)
        if len(records) >= limit:
            break
    partitions = split_assets(records, seed)
    for name, rows in partitions.items():
        write_json(root / f"{name}.json", {"samples": [{"source": row["source"]} for row in rows]})
        for row in rows:
            row["split"] = name
    write_json(root / "provenance.json", {"revision": revision, "assets": records})
    write_json(root / "rejected.json", rejects)
    summary = {"requested": limit, "accepted": len(records), "rejected": len(rejects), "complete": len(records) == limit,
               "splits": {name: len(rows) for name, rows in partitions.items()},
               "sampling_buckets": dict(Counter(row["sampling_bucket"] for row in records)),
               "downloaded_bytes_this_run": cache.used, "max_vertices": max_vertices, "max_faces": max_faces,
               "limitations": ["静态自重建数据，无高低模配对/骨架/部位监督", "粗类别仅用于抽样，不是人工确认标签",
                               "保留 glTF 顶点拆分，不自动焊接；几何去重不识别全部旋转/语义近似副本",
                               "许可 by/cc0 按上游快照记录，版本未给出，不改写或统一资产许可"]}
    # 训练归档仅包含经过验证的数值网格和追溯文件；原 GLB/元数据留在 Drive 缓存。
    write_json(root / "summary.json.tmp", summary)
    files = [root / f"{name}.json" for name in ("train", "val", "test", "request", "provenance", "rejected")]
    files += [root / row["source"] for row in records]
    checksums = {str(path.relative_to(root)): sha(path) for path in files}
    write_json(root / "SHA256SUMS.json", checksums)
    archive = root / "dataset.zip"
    with zipfile.ZipFile(archive.with_suffix(".partial"), "w", compression=zipfile.ZIP_DEFLATED) as bundle:
        for path in files + [root / "SHA256SUMS.json"]:
            bundle.write(path, path.relative_to(root))
        bundle.writestr("summary.json", json.dumps(summary, ensure_ascii=False, indent=2))
    archive.with_suffix(".partial").replace(archive)
    write_json(root / "archive.json", {"file": archive.name, "sha256": sha(archive), "bytes": archive.stat().st_size})
    (root / "summary.json.tmp").replace(root / "summary.json")
    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True)
    for name, default in (("limit", 150), ("shards", 4), ("max-vertices", 256), ("max-faces", 512),
                          ("max-download-mib", 1024), ("max-asset-mib", 8), ("seed", 42)):
        parser.add_argument("--" + name, type=int, default=default)
    parser.add_argument("--revision", default=REVISION)
    args = vars(parser.parse_args())
    root = args.pop("output")
    try:
        result = prepare_dataset(root, **args)
    except Exception as error:
        parser.exit(1, f"数据准备失败：{error}\n")
    if not result["complete"]:
        parser.exit(2, "已保存可用子集，但尚未达到请求数量；见 summary.json\n")


if __name__ == "__main__":
    main()
