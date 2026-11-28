"""覆盖几何损失性质、真实全量更新与快照兼容性。"""

import json
from dataclasses import replace
from pathlib import Path

import pytest
import torch

from meshcodec.config import CodecConfig
from meshcodec.geometry_loss import geometry_terms
from meshcodec.mesh import prepare, read_mesh
from meshcodec.model import MeshCodec
from meshcodec.refine import refine
from meshcodec.storage import load_checkpoint
from meshcodec.train import train


ROOT = Path(__file__).resolve().parents[1]


def test_geometry_terms_permutation_zero_and_shrink_gradient():
    target = torch.tensor([[-1., -1., -1.], [1., 1., -1.], [-1., 1., 1.], [1., -1., 1.]])
    same = geometry_terms(target.flip(0), target)
    assert float(same["point_coverage"]) == 0
    assert float(same["bounds"]) == 0
    predicted = (target * .1).requires_grad_()
    terms = geometry_terms(predicted, target)
    assert float(terms["point_coverage"].detach()) > 0
    assert float(terms["bounds"].detach()) > 0
    sum(terms.values()).backward()
    assert torch.isfinite(predicted.grad).all()
    assert float((predicted.grad * target).sum()) < 0
    with pytest.raises(ValueError):
        geometry_terms(target * float("nan"), target)


def make_training(tmp_path):
    torch.set_num_threads(1)
    cfg = CodecConfig.from_dict(json.loads((ROOT / "examples/tiny.json").read_text()))
    source = (ROOT / "examples/tetra.obj").read_text()
    (tmp_path / "source.obj").write_text(source)
    # 独立非等比例形变样本；保留索引和绕序，字节内容不与训练集相同。
    lines = source.splitlines()
    vertex_line = next(i for i, line in enumerate(lines) if line.startswith("v "))
    values = lines[vertex_line].split()
    values[1] = str(float(values[1]) + .37)
    lines[vertex_line] = " ".join(values)
    (tmp_path / "val.obj").write_text("\n".join(lines))
    for name, filename in (("train", "source.obj"), ("val", "val.obj")):
        (tmp_path / f"{name}.json").write_text(json.dumps({"samples": [{"source": filename}]}))
    base = tmp_path / "base"
    train(cfg, tmp_path / "train.json", base, epochs=2)
    return base


def test_full_refinement_snapshots_and_repeatability(tmp_path):
    base = make_training(tmp_path)
    before, _ = load_checkpoint(base)
    observed = []
    result = refine(base, tmp_path / "train.json", tmp_path / "val.json", tmp_path / "run",
                    epochs=2, interval=1, on_snapshot=lambda path, state: observed.append((path.name, state["last_epoch"])))
    assert result["complete"] and result["last_epoch"] == 2
    assert not result["optimizer_state_saved"]
    assert observed == [("epoch-0001", 1), ("epoch-0002", 2)]
    after, manifest = load_checkpoint(tmp_path / "run/epoch-0002")
    assert any(not torch.equal(a, b) for a, b in zip(before.parameters(), after.parameters()))
    assert manifest["training"]["refinement"]["base_codec_id"]
    refine(base, tmp_path / "train.json", tmp_path / "val.json", tmp_path / "repeat", epochs=2, interval=1)
    repeated, _ = load_checkpoint(tmp_path / "repeat/epoch-0002")
    assert all(torch.equal(a, b) for a, b in zip(after.parameters(), repeated.parameters()))
    with pytest.raises(FileExistsError):
        refine(base, tmp_path / "train.json", tmp_path / "val.json", tmp_path / "run")


def test_refinement_rejects_overlap_and_bad_weights(tmp_path):
    base = make_training(tmp_path)
    with pytest.raises(ValueError, match="重叠"):
        refine(base, tmp_path / "train.json", tmp_path / "train.json", tmp_path / "overlap", epochs=1)
    with pytest.raises(ValueError, match="损失权重"):
        refine(base, tmp_path / "train.json", tmp_path / "val.json", tmp_path / "bad", coverage_weight=-1)
    assert not (tmp_path / "overlap").exists()


def test_deeper_codec_gradient_and_fresh_training(tmp_path):
    make_training(tmp_path)
    cfg = CodecConfig.from_dict(json.loads((ROOT / "examples/tiny.json").read_text()))
    cfg = replace(cfg, encoder_layers=2, decoder_layers=2)
    model = MeshCodec(cfg)
    batch = prepare(read_mesh(ROOT / "examples/tetra.obj"), "cpu")
    encoding = model.encode(batch)
    loss, _ = model.loss(encoding, batch)
    loss.backward()
    for stack in (model.encoder_blocks, model.vertex_blocks, model.face_blocks):
        for layer in stack:
            assert layer.attention.q.weight.grad.abs().sum() > 0
            assert layer.ffn[0].weight.grad.abs().sum() > 0
    result = refine(None, tmp_path / "train.json", tmp_path / "val.json", tmp_path / "fresh",
                    epochs=2, interval=2, config=cfg)
    restored, manifest = load_checkpoint(tmp_path / "fresh/epoch-0002")
    assert restored.config == cfg
    assert manifest["training"]["refinement"]["resume_kind"] == "random_initialization"
    assert result["complete"]
    with pytest.raises(ValueError, match="覆盖"):
        refine(None, tmp_path / "train.json", tmp_path / "val.json", tmp_path / "partial",
               epochs=1, interval=1, config=cfg)
