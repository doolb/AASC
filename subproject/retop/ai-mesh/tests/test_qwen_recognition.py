"""识别数据对齐、真实小配置Qwen联合梯度与完整命令流程回归。"""

import json

import numpy as np
import pytest
import torch

from meshcodec.official_meshvae_adapter import obj_vertex_positions, save_latent, vertex_token_mapping
from meshcodec.qwen_mesh import QwenMeshConfig, QwenMeshModel
from meshcodec.qwen_recognition import (QwenRecognizer, confusion_metrics, dataset_summary, main,
                                        part_targets, read_recognition_dataset, source_mapping,
                                        validate_labels, verified_manifest)
from test_qwen_mesh import TestTokenizer, save_local_tiny_qwen, tiny_qwen


LABELS = {"classes": ["cube", "person"], "parts": ["body", "support"]}


def metadata(source="a" * 64):
    return {"codec_id": "test", "source_sha256": source, "alignment": {
        "available": True, "ratio": 1, "source_order": "obj-v-lines", "source_vertex_count": 5,
        "source_vertex_to_token": [2, 0, 1, 2, -1]}}


def recognizer():
    torch.set_num_threads(2)
    torch.manual_seed(71)
    return QwenRecognizer(QwenMeshModel(tiny_qwen(), TestTokenizer(), {"id": "tiny-test"}, "test",
                          QwenMeshConfig(geometry_width=64, max_sequence_length=512)), LABELS)


def write_json(path, value):
    path.write_text(json.dumps(value), encoding="utf-8")


def dataset(path):
    rows = []
    for i, (category, split) in enumerate([("cube", "train"), ("person", "train"), ("person", "val")]):
        info = metadata(str(i) * 64)
        save_latent(path / f"{i}.npz", torch.randn(3, 64), info)
        write_json(path / f"{i}.json", {"source_sha256": info["source_sha256"],
                   "labels": ["body", "support", None, "body", "support"]})
        rows.append({"asset_id": str(i), "category": category, "split": split, "latent": f"{i}.npz",
                     "parts": f"{i}.json", "label_source": {"kind": "human", "reference": "synthetic-test"}})
    write_json(path / "dataset.json", rows)
    write_json(path / "labels.json", LABELS)
    return rows


def test_obj_mapping_reorder_weld_removed_and_ambiguity(tmp_path):
    obj = tmp_path / "mesh.obj"
    obj.write_text("v 1 0 0\nvt 0 1\nv 0 0 0\nv 1 0 0\nv 5 5 5\n")
    raw = obj_vertex_positions(obj)
    assert vertex_token_mapping(raw, [[0, 0, 0], [1, 0, 0]]) == [1, 0, 1, -1]
    assert vertex_token_mapping([[0, 0, 0]], [[0, 0, 0], [0.000001, 0, 0]]) == [-1]
    assert vertex_token_mapping([[0, 0, 0]], [[0, 0, 0]]) == [0]
    assert obj_vertex_positions(tmp_path / "mesh.ply") is None
    np.testing.assert_array_equal(raw[2], [1, 0, 0])


def test_part_targets_missing_conflicts_and_source_binding():
    info = metadata()
    annotation = {"source_sha256": info["source_sha256"], "labels": ["body", "support", None, "body", "body"]}
    target, raw = part_targets(annotation, info, 3, LABELS["parts"])
    assert target.tolist() == [1, -100, 0] and raw.tolist() == [0, 1, -100, 0, 0]
    for invalid, message in [({"source_sha256": "bad"}, "SHA"), ({"labels": ["body"]}, "数量"),
                             ({"labels": ["body", None, None, "support", None]}, "冲突"),
                             ({"labels": ["unknown", None, None, None, None]}, "未知")]:
        with pytest.raises(ValueError, match=message):
            part_targets(dict(annotation, **invalid), info, 3, LABELS["parts"])
    with pytest.raises(ValueError, match="重新缓存"):
        source_mapping({"codec_id": "old"}, 3)


def test_dataset_validation_and_no_untrained_parts(tmp_path):
    rows = dataset(tmp_path)
    samples, codec = read_recognition_dataset(tmp_path / "dataset.json", LABELS)
    assert codec == "test" and dataset_summary(samples, LABELS, True)["assets"] == 3
    with pytest.raises(ValueError, match="部位"):
        dataset_summary(samples, dict(LABELS, parts=["body", "support", "head"]), True)
    for key, value, message in [("asset_id", "0", "asset_id"), ("latent", "0.npz", "源文件"),
                                ("label_source", {"kind": "sampling_bucket"}, "标签来源")]:
        bad = [dict(row) for row in rows]
        bad[2][key] = value
        write_json(tmp_path / "bad.json", bad)
        with pytest.raises(ValueError, match=message):
            read_recognition_dataset(tmp_path / "bad.json", LABELS)
    with pytest.raises(ValueError):
        validate_labels({"classes": ["cube", "cube"], "parts": []})


def test_confusion_metrics_known_counts():
    result = confusion_metrics([0, 0, 1, 1], [0, 1, 1, 1], ["a", "b"])
    assert result["confusion"] == [[1, 1], [0, 2]] and result["accuracy"] == 0.75
    assert result["mean_iou"] == pytest.approx((0.5 + 2 / 3) / 2)
    assert confusion_metrics([], [], ["a"])["accuracy"] is None


def test_joint_gradients_equivalent_ce_and_no_answer_leak():
    model = recognizer()
    z = torch.randn(3, 64)
    category, parts = model.features(z, "cube")
    standard = model.qwen(z, model.prompt, "cube").loss
    torch.testing.assert_close(category, standard)
    torch.testing.assert_close(parts, model.features(z, "person")[1], atol=1e-6, rtol=1e-5)
    torch.testing.assert_close(parts, model.features(z)[1], atol=1e-6, rtol=1e-5)
    losses = model.losses({"tensor": z, "category": "cube", "part_target": torch.tensor([0, 1, -100])})
    losses[0].backward()
    assert model.part_head.weight.grad.abs().sum() > 0
    assert model.qwen.bridge.input_projector[1].weight.grad.abs().sum() > 0
    assert all(p.grad is None for p in model.qwen.language_model.parameters())


def test_package_roundtrip_identity_and_unmapped_vertex(tmp_path):
    model = recognizer()
    z = torch.randn(3, 64)
    expected = model.segment(z, metadata())
    assert expected["vertex_part_ids"][-1] is None
    model.save(tmp_path / "package", {"test_only": True})
    clone = recognizer()
    clone.load(tmp_path / "package")
    assert clone.segment(z, metadata()) == expected
    assert clone.classify(z) == model.classify(z)
    clone.labels = dict(LABELS, parts=["support", "body"])
    with pytest.raises(ValueError, match="标签表"):
        clone.load(tmp_path / "package")
    weights = tmp_path / "package/parts.safetensors"
    weights.write_bytes(weights.read_bytes() + b"tampered")
    with pytest.raises(ValueError, match="哈希"):
        verified_manifest(tmp_path / "package")


def test_cli_check_train_predict_evaluate_and_holdout_leak(tmp_path):
    torch.set_num_threads(2)
    rows = dataset(tmp_path)
    save_local_tiny_qwen(tmp_path / "qwen")
    data_args = ["--dataset", str(tmp_path / "dataset.json"), "--labels", str(tmp_path / "labels.json")]
    assert main(["check", *data_args]) == 0
    assert main(["train", *data_args, "--qwen", str(tmp_path / "qwen"), "--output", str(tmp_path / "package")]) == 0
    shared = ["--qwen", str(tmp_path / "qwen"), "--checkpoint", str(tmp_path / "package")]
    assert main(["predict", *shared, "--latent", str(tmp_path / "2.npz"), "--output", str(tmp_path / "prediction.json")]) == 0
    pred = json.loads((tmp_path / "prediction.json").read_text())
    assert len(pred["segmentation"]["vertex_parts"]) == 5
    assert main(["evaluate", *shared, "--dataset", str(tmp_path / "dataset.json"), "--output", str(tmp_path / "eval.json")]) == 0
    report = json.loads((tmp_path / "eval.json").read_text())
    assert report["classification"]["count"] == 1
    assert report["parts"]["count"] == 3 and report["part_label_coverage"] == 0.75
    write_json(tmp_path / "leak.json", [dict(rows[0], asset_id="renamed", split="test")])
    assert main(["evaluate", *shared, "--dataset", str(tmp_path / "leak.json"), "--split", "test",
                 "--output", str(tmp_path / "leak-report.json")]) == 1
    assert not (tmp_path / "leak-report.json").exists()


def test_old_cache_classification_only(tmp_path):
    save_latent(tmp_path / "old.npz", torch.randn(3, 64), {"codec_id": "old", "source_sha256": "b" * 64})
    write_json(tmp_path / "data.json", [{"asset_id": "old", "split": "train", "latent": "old.npz",
                "category": "cube", "label_source": {"kind": "dataset", "reference": "fixture"}}])
    samples, _ = read_recognition_dataset(tmp_path / "data.json", dict(LABELS, parts=[]))
    assert samples[0]["part_target"] is None
