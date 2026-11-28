"""新 VAE 的独立重载、真实训练梯度、连接歧义与失败边界验证。"""

from dataclasses import replace
import itertools
import json
from pathlib import Path

import numpy as np
import pytest
import torch

from meshcodec.mesh import Mesh, prepare, read_mesh
from meshcodec.meshvae import MeshVAE, MeshVAEConfig, extract, objective, topology, training_labels, triangle_candidates
from meshcodec.meshvae_run import load_latent, load_model, save_latent, save_model, train, point_surface_distance, surface_points


ROOT = Path(__file__).resolve().parents[1]


def fixture():
    torch.set_num_threads(1)
    torch.manual_seed(7)
    config = MeshVAEConfig(width=32, heads=4, layers=1, latent_dim=8, edge_dim=8, max_vertices=32)
    batch = prepare(read_mesh(ROOT / "examples/tetra.obj"))
    return MeshVAE(config), batch


def test_full_input_isolated_and_stochastic_gradients():
    model, batch = fixture()
    v = torch.cat((batch["vertices"], torch.tensor([[0.1, 0.2, 0.3]])))
    batch = prepare(Mesh(v.numpy(), batch["faces"].numpy()))
    data = topology(batch)
    assert data["inputs"].shape == (5, 53)
    assert data["coverage"]["encoded_vertices"] == 5
    assert data["coverage"]["encoded_triangles"] == 4
    encoded = model.encode(data)
    assert encoded["z"].shape == (2, 8)
    assert not torch.equal(model.encode(data)["z"], encoded["z"])
    loss, _ = objective(model, data, training_labels(data))
    loss.backward()
    for layer in (model.input[0], model.posterior[-1], model.merge, model.split, model.edge_score[0], model.face_score[0]):
        assert layer.weight.grad is not None
        assert torch.isfinite(layer.weight.grad).all()
        assert layer.weight.grad.abs().sum() > 0
    model.eval()
    assert torch.equal(model.encode(data)["z"], model.encode(data)["z"])
    limited = MeshVAE(replace(model.config, max_vertices=3))
    with pytest.raises(ValueError, match="未截断"):
        limited.encode(data)
    with pytest.raises(ValueError, match="latent"):
        model.decode(torch.ones(2, 8) * float("nan"))


def test_roundtrip_without_original_and_identity(tmp_path):
    model, batch = fixture()
    model.eval()
    manifest = save_model(tmp_path / "model", model, {})
    save_latent(tmp_path / "latent.npz", model, manifest, batch)
    with np.load(tmp_path / "latent.npz", allow_pickle=False) as archive:
        assert set(archive.files) == {"z", "metadata"}
        assert "faces" not in json.loads(str(archive["metadata"]))
    z, _ = load_latent(tmp_path / "latent.npz", manifest)
    expected = model.decode(z)
    del batch, model
    restored, _ = load_model(tmp_path / "model")
    actual = restored.decode(z)
    assert all(torch.equal(expected[key], actual[key]) for key in expected)
    wrong = {**manifest, "codec_id": "wrong"}
    with pytest.raises(ValueError, match="身份"):
        load_latent(tmp_path / "latent.npz", wrong)
    config = json.loads((tmp_path / "model/manifest.json").read_text())
    config["config"]["width"] = 64
    (tmp_path / "model/manifest.json").write_text(json.dumps(config))
    with pytest.raises(ValueError, match="身份"):
        load_model(tmp_path / "model")


def test_missing_face_is_negative_despite_complete_edges():
    # 三个四面体侧面仍覆盖全部六条边，第四个三边环必须标为非面。
    model, batch = fixture()
    batch["faces"] = batch["faces"][:3]
    data = topology(batch)
    assert len(data["edges"]) == 6
    labels = training_labels(data)
    assert len(labels["triangles"]) == 4
    assert int(labels["face_labels"].sum()) == 3
    all_edges = list(itertools.combinations(range(4), 2))
    assert triangle_candidates(all_edges, 4).shape == (4, 3)
    with pytest.raises(ValueError, match="未截断"):
        triangle_candidates(all_edges, 3)
    # 提取器必须调用面判别；即使全边存在，也不能无条件填所有三边环。
    pred = model.decode(model.encode(data, sample=False)["z"])
    pred["mask_logits"] = torch.ones(4) * 10
    model.edge_logits = lambda p, pairs: torch.ones(len(pairs)) * 10
    model.face_logits = lambda p, faces: torch.ones(len(faces)) * -10
    _, faces, report = extract(model, pred)
    assert report["candidate_triangles"] == 4
    assert len(faces) == 0
    assert not report["automatic_hole_filling"]


def test_training_real_update_and_checkpoint(tmp_path):
    model, _ = fixture()
    state = train(model.config, [ROOT / "examples/tetra.obj"], tmp_path / "run",
                  epochs=3, interval=3, seed=7)
    trained, _ = load_model(tmp_path / "run/epoch-0003")
    assert state["complete"] and not state["generalization_validated"]
    assert any(not torch.equal(a, b) for a, b in zip(model.parameters(), trained.parameters()))
    assert (tmp_path / "run/epoch-0003/0000-tetra.npz").exists()
    with pytest.raises(FileExistsError):
        train(model.config, [ROOT / "examples/tetra.obj"], tmp_path / "run", epochs=1)


def test_sampled_surface_distance_has_no_point_cloud_spacing_floor():
    vertices = torch.tensor([[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]])
    faces = torch.tensor([[0, 1, 2]])
    query = torch.tensor([[.2, .2, 2.], [1., 1., 0.], [0., 0., 0.]])
    expected = torch.tensor([2., 2. ** -.5, 0.])
    assert torch.allclose(point_surface_distance(query, vertices, faces), expected, atol=1e-6)
    samples = surface_points(vertices, faces)
    assert point_surface_distance(samples, vertices, faces.flip(-1)).max() < 1e-6
