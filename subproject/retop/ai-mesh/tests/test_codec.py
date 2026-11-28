"""验证数学、数据覆盖和真实训练闭环，不把小样本拟合当作泛化评测。"""

from dataclasses import asdict, replace
import json
from pathlib import Path

import numpy as np
import pytest
import torch

from meshcodec.attention import streaming_attention
from meshcodec.bridge import BridgeConfig, LLMBridge
from meshcodec.cli import decode_candidate, main
from meshcodec.config import CodecConfig
from meshcodec.mesh import Mesh, canonicalize, prepare, quality, read_mesh
from meshcodec.model import MeshCodec
from meshcodec.storage import digest, load_checkpoint, load_encoding, save_checkpoint, save_encoding
from meshcodec.lora import adapter_state, inject_lora
from meshcodec.train import read_dataset, train


ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="session", autouse=True)
def cpu_threads():
    torch.set_num_threads(1)


@pytest.fixture
def config():
    return CodecConfig.from_dict(json.loads((ROOT / "examples/tiny.json").read_text()))


@pytest.fixture
def tetra():
    return read_mesh(ROOT / "examples/tetra.obj")


@pytest.mark.parametrize("block", [1, 3, 32])
def test_online_attention_matches_dense_values_and_gradients(block):
    torch.manual_seed(7)
    q = torch.randn(5, 8, dtype=torch.float64, requires_grad=True)
    k = torch.randn(11, 8, dtype=torch.float64, requires_grad=True)
    v = torch.randn(11, 6, dtype=torch.float64, requires_grad=True)
    weights = torch.randn(11, dtype=torch.float64, requires_grad=True)
    dense = (q @ k.T / 8 ** 0.5 + weights[None]).softmax(-1) @ v
    actual = streaming_attention(q, k, v, block, weights)
    torch.testing.assert_close(actual, dense, atol=1e-12, rtol=1e-12)
    expected_grads = torch.autograd.grad(dense.square().sum(), (q, k, v, weights))
    actual_grads = torch.autograd.grad(actual.square().sum(), (q, k, v, weights))
    for a, b in zip(actual_grads, expected_grads):
        torch.testing.assert_close(a, b, atol=1e-11, rtol=1e-11)


def test_full_coverage_isolated_branch_and_numbering(config, tetra):
    mesh = Mesh(np.concatenate((tetra.vertices, [[0.3, 0.2, 0.1]])), tetra.faces)
    model = MeshCodec(config)
    batch = prepare(mesh)
    encoded = model.encode(batch)
    assert encoded["coverage"] == {"input_vertices": 5, "encoded_vertices": 5,
                                    "input_triangles": 4, "encoded_triangles": 4, "isolated_vertices": 1}
    encoded["mesh_latents"].square().sum().backward()
    assert model.point_input[0].weight.grad.abs().sum() > 0
    order = np.array([3, 1, 4, 0, 2])
    inverse = np.argsort(order)
    shuffled = Mesh(mesh.vertices[order], np.roll(inverse[mesh.faces[::-1]], 1, axis=1))
    other = model.encode(prepare(shuffled))
    torch.testing.assert_close(encoded["mesh_latents"], other["mesh_latents"])
    assert encoded["mesh_latents"].shape == (4, 32)
    assert encoded["perception"].shape == (8, 32)
    assert model.encode(batch, 4)["perception"].shape == (4, 32)


def test_exact_attention_and_explicit_limits(config, tetra):
    model = MeshCodec(replace(config, attention_mode="exact_global", exact_token_limit=4))
    batch = prepare(tetra)
    assert model.encode(batch)["effective_global_count"] is None
    with pytest.raises(ValueError, match="不使用"):
        model.encode(batch, 4)
    larger = Mesh(np.concatenate((tetra.vertices, [[0, 0, 0]])), tetra.faces)
    with pytest.raises(ValueError, match="未降档"):
        model.encode(prepare(larger))
    with pytest.raises(ValueError, match="不支持"):
        MeshCodec(config).encode(batch, 7)


def test_input_errors_are_not_silently_repaired(tmp_path, tetra):
    with pytest.raises(ValueError, match="整数"):
        Mesh(tetra.vertices, tetra.faces.astype(float)).validate()
    with pytest.raises(ValueError, match="退化"):
        Mesh(tetra.vertices, np.array([[0, 0, 1]])).validate()
    path = tmp_path / "quad.obj"
    path.write_text("v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n")
    with pytest.raises(ValueError, match="非三角"):
        read_mesh(path)
    unsafe = tmp_path / "object.npz"
    np.savez(unsafe, vertices=np.array([{"bad": True}], dtype=object), faces=tetra.faces)
    with pytest.raises(ValueError, match="Object arrays"):
        read_mesh(unsafe)


def test_capacity_and_invalid_topology_are_reported(config, tetra):
    model = MeshCodec(config)
    latent = torch.randn(config.mesh_latent_count, config.width)
    with pytest.raises(ValueError, match="三角面数"):
        model.decode(latent, 4, config.max_faces + 1)
    invalid = Mesh(tetra.vertices, np.repeat(tetra.faces[:1], 3, axis=0))
    report = quality(invalid, 2)
    assert not report["budget_met"]
    assert report["duplicate_triangles"] == 2
    assert report["status"] == "failed_basic_checks"


def test_llm_bridge_gradients_masks_and_identity(config):
    binding = BridgeConfig("test-llm", "immutable-revision", "test-tokenizer", "codec-hash", 48, 32, 4)
    bridge = LLMBridge(binding)
    frozen_llm = torch.nn.Sequential(torch.nn.Linear(48, 48), torch.nn.Tanh()).requires_grad_(False)
    soft = bridge.encode_for_llm(torch.randn(8, 32))
    hidden = frozen_llm(soft["inputs_embeds"])[0]
    latent = bridge.decode_from_llm(hidden, soft["attention_mask"][0])
    loss = (latent - torch.randn_like(latent)).square().mean()
    loss.backward()
    assert bridge.input_projector[1].weight.grad.abs().sum() > 0
    assert bridge.output_projector.weight.grad.abs().sum() > 0
    assert frozen_llm[0].weight.grad is None
    bridge.validate_binding(**asdict(binding))
    bad = asdict(binding) | {"llm_hidden_size": 64}
    with pytest.raises(ValueError, match="不匹配"):
        bridge.validate_binding(**bad)
    with pytest.raises(ValueError, match="不能为空"):
        bridge.decode_from_llm(hidden, torch.zeros(len(hidden)))


def test_lora_starts_at_base_and_only_changes_adapters(config, tetra):
    model = MeshCodec(config)
    batch = prepare(tetra)
    initial = model.encode(batch)["mesh_latents"].detach().clone()
    inject_lora(model, 4, 4)
    torch.testing.assert_close(model.encode(batch)["mesh_latents"], initial, atol=0, rtol=0)
    frozen = {name: value.clone() for name, value in model.named_parameters() if not value.requires_grad}
    optimizer = torch.optim.AdamW((v for v in model.parameters() if v.requires_grad), lr=0.01)
    loss, _ = model.loss(model.encode(batch), batch)
    loss.backward()
    optimizer.step()
    for name, value in model.named_parameters():
        if name in frozen:
            torch.testing.assert_close(value, frozen[name], atol=0, rtol=0)
    assert any(value.abs().sum() > 0 for name, value in adapter_state(model).items() if name.endswith("lora_b"))
    with pytest.raises(ValueError, match="叠加"):
        inject_lora(model, 4, 4)


def test_labels_and_shared_pair_transform(config, tetra, tmp_path):
    np.savez(tmp_path / "source.npz", vertices=tetra.vertices + 10, faces=tetra.faces)
    np.savez(tmp_path / "target.npz", vertices=tetra.vertices * 0.5 + 10, faces=tetra.faces)
    path = tmp_path / "pairs.json"
    path.write_text(json.dumps({"samples": [{"source": "source.npz", "target": "target.npz", "category": "object",
                                             "parts": [0, -1, 2, 1], "details": [0, -1, 0.5, 1]}]}))
    samples, _, supervised, modes = read_dataset(path, config, "cpu")
    source, target, labels = samples[0]
    torch.testing.assert_close(target["vertices"], source["vertices"] * 0.5)
    assert labels["parts"] == np.array([0, -1, 2, 1])[source["face_source_ids"]].tolist()
    assert all(supervised.values()) and modes == ["retop_candidate"]
    model = MeshCodec(config)
    loss, terms = model.loss(model.encode(source), target, labels)
    loss.backward()
    assert {"category", "parts", "details"} <= terms.keys()
    assert model.part_head.weight.grad.abs().sum() > 0


def test_training_roundtrip_without_original_mesh(config, tetra, tmp_path):
    source = tmp_path / "source.npz"
    np.savez(source, vertices=tetra.vertices, faces=tetra.faces)
    dataset = tmp_path / "data.json"
    dataset.write_text(json.dumps({"samples": [{"source": "source.npz"}]}))
    checkpoint = tmp_path / "checkpoint"
    model, manifest = train(config, dataset, checkpoint, epochs=200, learning_rate=0.003)
    assert manifest["training"]["final_loss"] < manifest["training"]["initial_loss"] / 50
    assert manifest["training"]["global_counts_seen"] == [4, 8]
    batch = prepare(tetra)
    latent_path = tmp_path / "encoding.npz"
    with torch.no_grad():
        encoded = model.encode(batch)
        save_encoding(latent_path, encoded, batch, manifest, {"category": "unknown"})
    source.unlink()
    dataset.unlink()
    with np.load(latent_path, allow_pickle=False) as archive:
        assert set(archive.files) == {"mesh_latents", "perception", "metadata"}
    loaded, saved_manifest = load_checkpoint(checkpoint)
    latent, meta = load_encoding(latent_path, saved_manifest)
    decoded, report = decode_candidate(loaded, saved_manifest, latent, meta, "reconstruct")
    assert report["status"] == "candidate_passed_basic_checks"
    canonical, _, _ = canonicalize(tetra)
    np.testing.assert_array_equal(decoded.faces, canonical.faces)
    assert np.mean((decoded.vertices - canonical.vertices) ** 2) < 0.02
    with pytest.raises(ValueError, match="未训练模式"):
        decode_candidate(loaded, saved_manifest, latent, meta, "generate")
    with pytest.raises(ValueError, match="不覆盖预算"):
        decode_candidate(loaded, saved_manifest, latent, meta, "reconstruct", 2)
    other = saved_manifest | {"codec_id": "different"}
    with pytest.raises(ValueError, match="身份不匹配"):
        load_encoding(latent_path, other)
    output = tmp_path / "decoded.obj"
    assert main(["decode", "--checkpoint", str(checkpoint), "--input", str(latent_path), "--output", str(output)]) == 0
    assert output.exists() and Path(str(output) + ".quality.json").exists()
    assert main(["decode", "--checkpoint", str(checkpoint), "--input", str(latent_path), "--output", str(output)]) == 1
    with pytest.raises(FileExistsError):
        train(config, tmp_path / "missing.json", checkpoint, epochs=200)
    base_hash = digest(checkpoint / "model.safetensors")
    adapted, adapter_manifest = train(config, ROOT / "examples/paired.json", tmp_path / "adapter", epochs=4,
                                      base_checkpoint=checkpoint, lora_rank=4)
    assert digest(checkpoint / "model.safetensors") == base_hash
    assert adapter_manifest["adapter"]["base_codec_id"] == saved_manifest["codec_id"]
    restored, _ = load_checkpoint(tmp_path / "adapter", base_checkpoint=checkpoint)
    torch.testing.assert_close(adapted.encode(batch)["mesh_latents"], restored.encode(batch)["mesh_latents"])
    with pytest.raises(ValueError, match="显式提供"):
        load_checkpoint(tmp_path / "adapter")
    save_checkpoint(tmp_path / "other-base", MeshCodec(config), saved_manifest["training"])
    with pytest.raises(ValueError, match="基础 codec 指纹"):
        load_checkpoint(tmp_path / "adapter", base_checkpoint=tmp_path / "other-base")
    weights = checkpoint / "model.safetensors"
    with weights.open("ab") as stream:
        stream.write(b"tamper")
    with pytest.raises(ValueError, match="指纹"):
        load_checkpoint(checkpoint)


def test_training_refuses_unvisited_global_counts(config, tmp_path):
    with pytest.raises(ValueError, match="全部 global_counts"):
        train(config, "unused.json", tmp_path / "unused", epochs=1)


def test_paired_training_and_explicit_budget(config, tmp_path):
    checkpoint = tmp_path / "paired"
    model, manifest = train(config, ROOT / "examples/paired.json", checkpoint, epochs=220, learning_rate=0.003)
    assert manifest["training"]["supported_modes"] == ["retop_candidate"]
    output = tmp_path / "low.obj"
    assert main(["--threads", "1", "infer", "--checkpoint", str(checkpoint),
                 "--input", str(ROOT / "examples/tetra-subdivided.obj"), "--output", str(output),
                 "--mode", "retop_candidate", "--target-faces", "4"]) == 0
    report = json.loads(Path(str(output) + ".quality.json").read_text())
    assert report["coverage"]["encoded_triangles"] == 12
    assert report["actual_triangles"] == 4 and report["budget_met"]
    assert model.decode(torch.randn(4, 32), 4, 2)["faces"].shape == (2, 3)
    assert model.decode(torch.randn(4, 32), 4, 6)["faces"].shape == (6, 3)
