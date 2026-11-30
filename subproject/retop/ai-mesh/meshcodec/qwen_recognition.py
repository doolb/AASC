"""纯3D类别与顶点部位识别；标签显式提供，推理不读取标签或原几何。"""

import argparse
from collections import Counter
import json
import math
from pathlib import Path
import random
import shutil
import sys
import tempfile
import time

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import load_file, save_file

from .official_meshvae_adapter import load_latent, object_id, sha256
from .qwen_mesh import QwenMeshConfig, QwenMeshModel, load_local_qwen
from .qwen_mesh_run import write_json


def validate_labels(labels):
    if not isinstance(labels, dict) or set(labels) != {"classes", "parts"}:
        raise ValueError("标签表必须且只能包含classes和parts")
    for key in ("classes", "parts"):
        names = labels[key]
        if (not isinstance(names, list) or any(not isinstance(n, str) or not n.strip() or n != n.strip()
                                              or '\n' in n for n in names)
                or len(names) != len(set(names))):
            raise ValueError("标签必须为不重复的非空单行名称")
    if len(labels["classes"]) < 2:
        raise ValueError("类别识别至少需要两个类别")
    return labels


def source_mapping(metadata, token_count):
    alignment = metadata.get("alignment", {})
    if (not alignment.get("available") or alignment.get("source_order") != "obj-v-lines"
            or alignment.get("ratio") != 1):
        raise ValueError("部位识别需要OBJ原始顶点映射；请重新缓存，不能猜测旧latent索引")
    values = alignment.get("source_vertex_to_token")
    if (not isinstance(values, list) or not values or len(values) != alignment.get("source_vertex_count")
            or any(type(v) is not int or v < -1 or v >= token_count for v in values)):
        raise ValueError("原顶点到token映射无效")
    return np.asarray(values, dtype=np.int64)


def part_targets(annotation, metadata, token_count, names):
    mapping = source_mapping(metadata, token_count)
    if not isinstance(annotation, dict):
        raise ValueError("部位标注必须是JSON对象")
    if annotation.get("source_sha256") != metadata.get("source_sha256"):
        raise ValueError("部位标注源SHA不匹配")
    labels = annotation.get("labels")
    if not isinstance(labels, list) or len(labels) != len(mapping):
        raise ValueError("部位标签数量必须等于OBJ原始v行数量")
    lookup = {name: i for i, name in enumerate(names)}
    target = torch.full((token_count,), -100, dtype=torch.long)
    source_target = np.full(len(mapping), -100, dtype=np.int64)
    for vertex, name in enumerate(labels):
        if name is None:
            continue
        if not isinstance(name, str) or name not in lookup:
            raise ValueError(f"未知部位标签：{name!r}")
        source_target[vertex] = lookup[name]
        token = mapping[vertex]
        if token < 0:
            continue
        if int(target[token]) not in (-100, lookup[name]):
            raise ValueError("焊接到同一token的部位标签冲突，请修正标注或源网格")
        target[token] = lookup[name]
    return target, source_target


def read_recognition_dataset(path, labels, width=64):
    path = Path(path)
    rows = json.loads(path.read_text())
    if not isinstance(rows, list) or not rows:
        raise ValueError("识别清单必须是非空数组")
    samples, assets, sources = [], set(), {}
    codec = None
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("清单每行必须是JSON对象")
        for key in ("asset_id", "split", "latent", "category"):
            if not isinstance(row.get(key), str) or not row[key].strip():
                raise ValueError(f"清单缺少{key}")
        if row["asset_id"] in assets:
            raise ValueError("首版每个基础asset_id只允许一条记录，不能跨组或重复加权")
        assets.add(row["asset_id"])
        if row["split"] not in {"train", "val", "test"} or row["category"] not in labels["classes"]:
            raise ValueError("未知split或类别标签")
        provenance = row.get("label_source", {})
        if (not isinstance(provenance, dict) or provenance.get("kind") not in {"human", "dataset"}
                or not isinstance(provenance.get("reference"), str) or not provenance["reference"].strip()):
            raise ValueError("必须显式提供人工或数据集标签来源；抽样桶不是标签")
        latent, metadata = load_latent(path.parent / row["latent"], codec, width)
        codec = metadata["codec_id"]
        source = metadata.get("source_sha256")
        if not isinstance(source, str) or len(source) != 64:
            raise ValueError("缓存缺少源SHA")
        if source in sources:
            raise ValueError("相同源文件不能重复或跨划分，请合并标注")
        sources[source] = row["split"]
        sample = dict(row, tensor=latent, metadata=metadata, source_sha256=source,
                      part_target=None, source_target=None, annotation_sha256=None)
        if row.get("parts") is not None:
            if not labels["parts"] or not isinstance(row["parts"], str):
                raise ValueError("提供部位标注时必须声明parts标签表和文件路径")
            annotation_path = path.parent / row["parts"]
            annotation = json.loads(annotation_path.read_text())
            target, source_target = part_targets(annotation, metadata, len(latent), labels["parts"])
            sample.update(part_target=target, source_target=source_target,
                          annotation_sha256=sha256(annotation_path))
        samples.append(sample)
    return samples, codec


def dataset_summary(samples, labels, require_train=False):
    counts = {split: dict(Counter(r["category"] for r in samples if r["split"] == split))
              for split in ("train", "val", "test")}
    train = [r for r in samples if r["split"] == "train"]
    part_counts = Counter()
    for row in train:
        if row["part_target"] is not None:
            part_counts.update(int(i) for i in row["part_target"] if int(i) >= 0)
    if require_train:
        if set(counts["train"]) != set(labels["classes"]):
            raise ValueError("每个声明类别都必须有训练资产")
        if labels["parts"] and set(part_counts) != set(range(len(labels["parts"]))):
            raise ValueError("每个声明部位都必须有可映射训练标注，不能发布未训练部位头")
    return {"classes_by_split": counts, "train_parts_by_token":
            {labels["parts"][i]: count for i, count in sorted(part_counts.items())},
            "validation_available": any(r["split"] == "val" for r in samples), "assets": len(samples)}


def confusion_metrics(truth, predictions, labels):
    matrix = np.zeros((len(labels), len(labels)), dtype=np.int64)
    truth, predictions = list(truth), list(predictions)
    if len(truth) != len(predictions):
        raise ValueError("真值和预测数量不同")
    for true, pred in zip(truth, predictions):
        if not 0 <= true < len(labels) or not 0 <= pred < len(labels):
            raise ValueError("指标输入标签越界")
        matrix[true, pred] += 1
    support, predicted = matrix.sum(1), matrix.sum(0)
    tp = matrix.diagonal()
    f1 = np.divide(2 * tp, support + predicted, out=np.zeros(len(labels)), where=(support + predicted) > 0)
    union = support + predicted - tp
    iou = np.divide(tp, union, out=np.zeros(len(labels)), where=union > 0)
    return {"labels": labels, "confusion": matrix.tolist(), "count": int(matrix.sum()),
            "accuracy": float(tp.sum() / matrix.sum()) if matrix.sum() else None,
            "macro_f1": float(f1.mean()) if matrix.sum() else None,
            "mean_iou": float(iou[union > 0].mean()) if np.any(union > 0) else None,
            "recall": {name: float(tp[i] / support[i]) if support[i] else None for i, name in enumerate(labels)},
            "support": dict(zip(labels, support.tolist()))}


class QwenRecognizer(nn.Module):
    """共享语言骨干，部位头只读取位于答案之前的几何位置隐藏向量。"""

    def __init__(self, qwen, labels):
        super().__init__()
        self.qwen = qwen
        self.labels = validate_labels(labels)
        self.prompt = "识别这个三维模型的类别。只能回答以下一个类别，不要解释：" + "、".join(labels["classes"])
        parameter = qwen.bridge.boundaries
        self.part_head = (nn.Linear(parameter.shape[1], len(labels["parts"])).to(parameter)
                          if labels["parts"] else None)

    def features(self, latent, answer=None, omit_geometry=False):
        batch = self.qwen.prepare(latent, self.prompt, answer, omit_geometry=omit_geometry)
        targets = batch.pop("labels")
        hidden = self.qwen.language_model.model(**batch, use_cache=False).last_hidden_state
        # 只对答案位置计算词表logits，避免对全部几何token分配大词表张量。
        supervised = targets[:, 1:] != -100
        category_loss = None
        if supervised.any():
            logits = self.qwen.language_model.get_output_embeddings()(hidden[:, :-1][supervised])
            category_loss = F.cross_entropy(logits.float(), targets[:, 1:][supervised])
        part_logits = None
        if self.part_head is not None and not omit_geometry:
            start = len(self.qwen._text_parts(self.prompt)[0]) + 1
            part_logits = self.part_head(hidden[0, start:start + len(latent)])
        return category_loss, part_logits

    def losses(self, row, part_weight=1.0):
        category_loss, logits = self.features(row["tensor"], row["category"])
        part_loss = category_loss.new_zeros(())
        targets = row.get("part_target")
        if targets is not None and (targets != -100).any():
            if logits is None:
                raise ValueError("没有部位头，不能监督部位")
            part_loss = F.cross_entropy(logits.float(), targets.to(logits.device), ignore_index=-100)
        return category_loss + part_weight * part_loss, category_loss, part_loss

    @torch.no_grad()
    def classify(self, latent, omit_geometry=False):
        self.eval()
        scores = [float(self.features(latent, name, omit_geometry)[0]) for name in self.labels["classes"]]
        if not all(math.isfinite(v) for v in scores):
            raise ValueError("类别分数非有限值")
        index = int(np.argmin(scores))
        return {"category": self.labels["classes"][index], "index": index,
                "mean_answer_nll": dict(zip(self.labels["classes"], scores))}

    @torch.no_grad()
    def segment(self, latent, metadata, zero_geometry=False):
        if self.part_head is None:
            raise ValueError("识别包未训练部位头")
        mapping = source_mapping(metadata, len(latent))
        self.eval()
        _, logits = self.features(torch.zeros_like(latent) if zero_geometry else latent)
        if not torch.isfinite(logits).all():
            raise ValueError("部位logits非有限值")
        token_ids = logits.argmax(-1).cpu().tolist()
        vertices = [token_ids[i] if i >= 0 else None for i in mapping]
        return {"source_order": "obj-v-lines", "source_sha256": metadata["source_sha256"],
                "vertex_part_ids": vertices,
                "vertex_parts": [self.labels["parts"][i] if i is not None else None for i in vertices],
                "covered_vertices": int((mapping >= 0).sum()), "source_vertices": len(mapping)}

    def save(self, path, training):
        path = Path(path)
        if path.exists():
            raise FileExistsError("拒绝覆盖识别包")
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = Path(tempfile.mkdtemp(prefix=".recognition-", dir=path.parent))
        try:
            adapter = self.qwen.save_adapter(temporary / "qwen", training)
            part_sha = None
            if self.part_head is not None:
                save_file({k: v.detach().cpu().contiguous() for k, v in self.part_head.state_dict().items()},
                          str(temporary / "parts.safetensors"))
                part_sha = sha256(temporary / "parts.safetensors")
            manifest = {"format": "qwen-mesh-recognition-v1", "labels": self.labels,
                        "adapter_id": adapter["adapter_id"], "adapter_manifest_sha256": sha256(temporary / "qwen/manifest.json"),
                        "parts_sha256": part_sha, "training": training, "score": "mean-answer-nll-including-eos"}
            manifest["recognizer_id"] = object_id(manifest)
            write_json(temporary / "manifest.json", manifest)
            temporary.rename(path)
        except Exception:
            shutil.rmtree(temporary)
            raise
        return manifest

    def load(self, path):
        path = Path(path)
        manifest = verified_manifest(path)
        if manifest["labels"] != self.labels:
            raise ValueError("识别标签表不匹配")
        adapter = self.qwen.load_adapter(path / "qwen")
        if adapter["adapter_id"] != manifest["adapter_id"]:
            raise ValueError("桥接增量身份不匹配")
        if self.part_head is not None:
            state = load_file(str(path / "parts.safetensors"))
            if any(not torch.isfinite(t).all() for t in state.values()):
                raise ValueError("部位头含非有限参数")
            self.part_head.load_state_dict(state, strict=True)
        return manifest


def verified_manifest(path):
    path = Path(path)
    manifest = json.loads((path / "manifest.json").read_text())
    if (manifest.get("format") != "qwen-mesh-recognition-v1" or
            manifest.get("recognizer_id") != object_id({k: v for k, v in manifest.items() if k != "recognizer_id"})):
        raise ValueError("识别包格式/指纹不匹配")
    validate_labels(manifest["labels"])
    if sha256(path / "qwen/manifest.json") != manifest["adapter_manifest_sha256"]:
        raise ValueError("桥清单哈希不匹配")
    if manifest["labels"]["parts"] and sha256(path / "parts.safetensors") != manifest["parts_sha256"]:
        raise ValueError("部位头权重哈希不匹配")
    return manifest


def create_recognizer(args, codec, labels, config):
    lm, tokenizer, identity = load_local_qwen(args.qwen, args.device, args.dtype)
    return QwenRecognizer(QwenMeshModel(lm, tokenizer, identity, codec, config), labels)


def load_recognizer(args):
    manifest = verified_manifest(args.checkpoint)
    adapter = json.loads((Path(args.checkpoint) / "qwen/manifest.json").read_text())
    model = create_recognizer(args, adapter["codec_id"], manifest["labels"], QwenMeshConfig(**adapter["config"]))
    model.load(args.checkpoint)
    return model, manifest


def evaluate_recognizer(model, samples):
    truth, predicted, no_geometry = [], [], []
    part_true, part_pred, part_zero = [], [], []
    labelled, covered, records = 0, 0, []
    for row in samples:
        original = model.classify(row["tensor"])
        absent = model.classify(row["tensor"], omit_geometry=True)
        truth.append(model.labels["classes"].index(row["category"]))
        predicted.append(original["index"])
        no_geometry.append(absent["index"])
        record = {"asset_id": row["asset_id"], "truth": row["category"], "prediction": original,
                  "no_geometry": absent}
        if row["source_target"] is not None:
            segmentation = model.segment(row["tensor"], row["metadata"])
            zeroed = model.segment(row["tensor"], row["metadata"], zero_geometry=True)
            annotated = row["source_target"] >= 0
            mapped = np.asarray([v is not None for v in segmentation["vertex_part_ids"]])
            valid = annotated & mapped
            labelled += int(annotated.sum())
            covered += int(valid.sum())
            for i in np.flatnonzero(valid):
                part_true.append(int(row["source_target"][i]))
                part_pred.append(segmentation["vertex_part_ids"][i])
                part_zero.append(zeroed["vertex_part_ids"][i])
            record["part_labelled_vertices"] = int(annotated.sum())
            record["part_scored_vertices"] = int(valid.sum())
        records.append(record)
    return {"classification": confusion_metrics(truth, predicted, model.labels["classes"]),
            "classification_no_geometry": confusion_metrics(truth, no_geometry, model.labels["classes"]),
            "parts": confusion_metrics(part_true, part_pred, model.labels["parts"]),
            "parts_zero_geometry": confusion_metrics(part_true, part_zero, model.labels["parts"]),
            "labelled_vertices": labelled, "scored_vertices": covered,
            "part_label_coverage": covered / labelled if labelled else None, "records": records,
            "limitations": "闭集类别；部位在标注且可映射顶点计分；置零保留token数量，不是严格几何消融"}


def check_command(args):
    labels = validate_labels(json.loads(Path(args.labels).read_text()))
    rows, codec = read_recognition_dataset(args.dataset, labels)
    return dict(dataset_summary(rows, labels, require_train=True), codec_id=codec, labels=labels)


def train_command(args):
    if Path(args.output).exists():
        raise FileExistsError("拒绝覆盖训练输出")
    if (args.epochs < 1 or not math.isfinite(args.lr) or args.lr <= 0
            or not math.isfinite(args.part_weight) or args.part_weight <= 0):
        raise ValueError("epochs/lr/part_weight必须为正")
    if args.dtype == "float16":
        raise ValueError("训练只支持FP32/BF16，FP16混合精度尚未实现")
    labels = validate_labels(json.loads(Path(args.labels).read_text()))
    config = QwenMeshConfig(**json.loads(Path(args.config).read_text())) if args.config else QwenMeshConfig()
    samples, codec = read_recognition_dataset(args.dataset, labels, config.geometry_width)
    summary = dataset_summary(samples, labels, require_train=True)
    torch.manual_seed(args.seed)
    model = create_recognizer(args, codec, labels, config)
    training = [r for r in samples if r["split"] == "train"]
    validation = [r for r in samples if r["split"] == "val"]
    parameters = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(parameters, lr=args.lr)
    rng = random.Random(args.seed)
    started, history = time.monotonic(), []
    for epoch in range(args.epochs):
        order = training.copy()
        rng.shuffle(order)
        model.train()
        totals = np.zeros(3)
        for row in order:
            optimizer.zero_grad(set_to_none=True)
            losses = model.losses(row, args.part_weight)
            if not all(torch.isfinite(loss) for loss in losses):
                raise ValueError("训练损失非有限值，未发布识别包")
            losses[0].backward()
            torch.nn.utils.clip_grad_norm_(parameters, 1.0, error_if_nonfinite=True)
            optimizer.step()
            totals += [float(loss.detach()) for loss in losses]
        entry = dict(zip(("total", "category", "parts"), (totals / len(order)).tolist()), epoch=epoch + 1)
        history.append(entry)
        print(json.dumps(entry), flush=True)
    report = evaluate_recognizer(model, validation) if validation else None
    training_info = {"dataset_sha256": sha256(args.dataset), "labels_sha256": sha256(args.labels),
                     "data": [{"asset_id": r["asset_id"], "split": r["split"],
                               "source_sha256": r["source_sha256"], "cache_id": r["metadata"]["cache_id"],
                               "annotation_sha256": r["annotation_sha256"]} for r in samples],
                     "summary": summary, "history": history, "validation": report,
                     "epochs": args.epochs, "lr": args.lr, "part_weight": args.part_weight, "seed": args.seed,
                     "device": args.device, "dtype": args.dtype, "seconds": time.monotonic() - started,
                     "trainable_parameters": sum(p.numel() for p in parameters), "optimizer_state_saved": False}
    return model.save(args.output, training_info)


def predict_command(args):
    if Path(args.output).exists():
        raise FileExistsError("拒绝覆盖预测")
    model, manifest = load_recognizer(args)
    latent, metadata = load_latent(args.latent, model.qwen.codec_id, model.qwen.config.geometry_width)
    result = {"recognizer_id": manifest["recognizer_id"], "cache_id": metadata["cache_id"],
              "classification": model.classify(latent)}
    if model.part_head is not None:
        result["segmentation"] = model.segment(latent, metadata)
    write_json(args.output, result)
    return result


def evaluate_command(args):
    if Path(args.output).exists():
        raise FileExistsError("拒绝覆盖评估")
    model, manifest = load_recognizer(args)
    rows, codec = read_recognition_dataset(args.dataset, model.labels, model.qwen.config.geometry_width)
    if codec != model.qwen.codec_id:
        raise ValueError("评估codec不匹配")
    selected = [r for r in rows if r["split"] == args.split]
    if not selected:
        raise ValueError("所选划分没有资产")
    trained = [r for r in manifest["training"]["data"] if r["split"] == "train"]
    trained_ids = {r["asset_id"] for r in trained}
    trained_sources = {r["source_sha256"] for r in trained}
    if args.split != "train" and any(r["asset_id"] in trained_ids or r["source_sha256"] in trained_sources for r in selected):
        raise ValueError("留出评估包含已参与训练的资产或源文件")
    result = dict(evaluate_recognizer(model, selected), split=args.split, recognizer_id=manifest["recognizer_id"])
    write_json(args.output, result)
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--dtype", choices=["float32", "bfloat16", "float16"], default="float32")
    parser.add_argument("--threads", type=int, default=2)
    sub = parser.add_subparsers(dest="command", required=True)
    check = sub.add_parser("check")
    for name in ("dataset", "labels"):
        check.add_argument("--" + name, required=True)
    train = sub.add_parser("train")
    for name in ("dataset", "labels", "qwen", "output"):
        train.add_argument("--" + name, required=True)
    train.add_argument("--config")
    train.add_argument("--epochs", type=int, default=1)
    train.add_argument("--lr", type=float, default=0.0001)
    train.add_argument("--part-weight", type=float, default=1.0)
    train.add_argument("--seed", type=int, default=42)
    predict = sub.add_parser("predict")
    for name in ("qwen", "checkpoint", "latent", "output"):
        predict.add_argument("--" + name, required=True)
    evaluate = sub.add_parser("evaluate")
    for name in ("qwen", "checkpoint", "dataset", "output"):
        evaluate.add_argument("--" + name, required=True)
    evaluate.add_argument("--split", choices=["train", "val", "test"], default="val")
    args = parser.parse_args(argv)
    commands = {"check": check_command, "train": train_command,
                "predict": predict_command, "evaluate": evaluate_command}
    try:
        if args.threads < 1:
            raise ValueError("threads必须为正整数")
        torch.set_num_threads(args.threads)
        print(json.dumps(commands[args.command](args), ensure_ascii=False, indent=2, allow_nan=False))
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        print(f"错误：{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
