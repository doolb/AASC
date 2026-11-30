"""验证实际因果梯度、数据隔离、权重绑定和Qwen3.5真实网络兼容性。"""

from dataclasses import replace
import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import torch
from torch import nn
from torch.nn import functional as F

from meshcodec.bridge import GeometryInputBridge
from meshcodec.official_meshvae_adapter import load_latent, save_latent
from meshcodec.qwen_mesh import QwenMeshConfig, QwenMeshModel, load_local_qwen
from meshcodec.qwen_mesh_run import main, read_dataset


class TestTokenizer:
    __test__ = False
    eos_token_id = 2

    def apply_chat_template(self, messages, **kwargs):
        return "USER " + messages[0]["content"] + " ASSISTANT "

    def encode(self, text, **kwargs):
        return [3 + ord(c) % 53 for c in text]

    def decode(self, ids, **kwargs):
        return " ".join(map(str, ids))


class CausalTestLM(nn.Module):
    """小型真因果网络作常规CPU回归，不冒充Qwen底模。"""

    def __init__(self):
        super().__init__()
        self.config = SimpleNamespace(max_position_embeddings=512)
        self.embedding = nn.Embedding(64, 16)
        self.q_proj = nn.Linear(16, 16)
        self.v_proj = nn.Linear(16, 16)
        self.lm_head = nn.Linear(16, 64)

    def get_input_embeddings(self):
        return self.embedding

    def forward(self, inputs_embeds, labels=None, **kwargs):
        query = self.q_proj(inputs_embeds)
        values = self.v_proj(inputs_embeds)
        attended = F.scaled_dot_product_attention(query[:, None], query[:, None], values[:, None],
                                                  is_causal=True)[:, 0]
        logits = self.lm_head(attended)
        loss = None if labels is None else F.cross_entropy(logits[:, :-1].reshape(-1, 64), labels[:, 1:].reshape(-1))
        return SimpleNamespace(logits=logits, loss=loss)


@pytest.fixture
def model():
    torch.set_num_threads(2)
    torch.manual_seed(7)
    return QwenMeshModel(CausalTestLM(), TestTokenizer(), {"id": "test-only"}, "codec-test",
                         QwenMeshConfig(geometry_width=4, max_sequence_length=512))


def test_mask_removes_padding_and_rejects_invalid():
    bridge = GeometryInputBridge(4, 16)
    z = torch.randn(4, 4)
    z[1] = float("nan")
    keep = torch.tensor([True, False, True, True])
    torch.testing.assert_close(bridge(z, keep), bridge(z[keep]))
    with pytest.raises(ValueError, match="非空"):
        bridge(z, torch.zeros(4, dtype=torch.bool))
    with pytest.raises(ValueError, match="布尔"):
        bridge(z, torch.ones(4))
    with pytest.raises(ValueError, match="有限"):
        bridge(z)


def test_first_answer_supervision_reaches_geometry_only(model):
    z = torch.randn(5, 4)
    batch = model.prepare(z, "描述", "角色")
    supervised = (batch["labels"][0] != -100).nonzero().flatten()
    assert len(supervised) == 3 and int(batch["labels"][0, -1]) == 2
    assert torch.all(batch["labels"][0, :supervised[0]] == -100)
    torch.testing.assert_close(batch["position_ids"][0], torch.arange(batch["inputs_embeds"].shape[1]))
    # 只监督第一个答案token，避免后续答案上下文掩盖输入桥断梯度。
    batch["labels"][0, supervised[1:]] = -100
    before = {n: p.detach().clone() for n, p in model.language_model.named_parameters()}
    loss = model.language_model(**batch, use_cache=False).loss
    loss.backward()
    assert model.bridge.input_projector[1].weight.grad.abs().sum() > 0
    assert all(p.grad is None for p in model.language_model.parameters())
    optimizer = torch.optim.AdamW(model.bridge.parameters(), lr=0.01)
    optimizer.step()
    for name, param in model.language_model.named_parameters():
        torch.testing.assert_close(param, before[name], rtol=0, atol=0)


def test_geometry_changes_logits_and_context_never_truncates(model):
    z = torch.randn(5, 4)
    a = model(z, "描述", "角色").logits[:, -1]
    b = model(-z, "描述", "角色").logits[:, -1]
    assert not torch.allclose(a, b)
    with pytest.raises(ValueError, match="未截断"):
        model.prepare(torch.randn(500, 4), "描述", "角色")
    with pytest.raises(ValueError, match="生成空间"):
        model.answer(z, "描述", max_new_tokens=500)


@pytest.mark.parametrize("rank", [0, 2])
def test_adapter_roundtrip_and_frozen_base(tmp_path, rank):
    torch.manual_seed(7)
    cfg = QwenMeshConfig(geometry_width=4, max_sequence_length=512, lora_rank=rank)
    model = QwenMeshModel(CausalTestLM(), TestTokenizer(), {"id": "test-only"}, "codec-test", cfg)
    z = torch.randn(5, 4)
    optimizer = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=0.005)
    loss = model(z, "模型", "人形").loss
    loss.backward()
    if rank:
        assert model.language_model.q_proj.lora_b.grad.abs().sum() > 0
    optimizer.step()
    path = tmp_path / "adapter"
    manifest = model.save_adapter(path, {"test": True})
    assert "weights_sha256" in manifest
    assert all(n.startswith("bridge.") or n.endswith(("lora_a", "lora_b")) for n in model.adaptation_state())
    torch.manual_seed(7)
    clone = QwenMeshModel(CausalTestLM(), TestTokenizer(), {"id": "test-only"}, "codec-test", cfg)
    clone.load_adapter(path)
    torch.testing.assert_close(model(z, "模型", "人形").logits, clone(z, "模型", "人形").logits)
    assert model.answer(z, "模型", 3) == clone.answer(z, "模型", 3)
    with pytest.raises(FileExistsError):
        model.save_adapter(path, {})
    clone.codec_id = "other"
    with pytest.raises(ValueError, match="身份"):
        clone.load_adapter(path)
    clone.codec_id = "codec-test"
    weights = path / "adapter.safetensors"
    weights.write_bytes(weights.read_bytes() + b"tamper")
    with pytest.raises(ValueError, match="权重指纹"):
        clone.load_adapter(path)


def test_latent_integrity_and_dataset_split(tmp_path):
    z = torch.randn(5, 4)
    info = {"codec_id": "test", "source_sha256": "a" * 64}
    save_latent(tmp_path / "a.npz", z, info)
    loaded, _ = load_latent(tmp_path / "a.npz", "test", 4)
    torch.testing.assert_close(loaded, z)
    with pytest.raises(ValueError, match="身份"):
        load_latent(tmp_path / "a.npz", "wrong", 4)
    with pytest.raises(FileExistsError):
        save_latent(tmp_path / "a.npz", z, info)
    rows = [{"asset_id": "a", "latent": "a.npz", "split": "train", "prompt": "是什么", "answer": "角色"},
            {"asset_id": "b", "latent": "a.npz", "split": "val", "prompt": "是什么", "answer": "角色"}]
    path = tmp_path / "data.json"
    path.write_text(json.dumps(rows))
    with pytest.raises(ValueError, match="不能跨"):
        read_dataset(path, 4)
    rows[1]["split"] = "train"
    path.write_text(json.dumps(rows))
    assert len(read_dataset(path, 4)[0]) == 2
    with np.load(tmp_path / "a.npz", allow_pickle=False) as archive:
        metadata = archive["metadata"].copy()
    np.savez(tmp_path / "tampered.npz", latent=z.numpy() + 1, metadata=metadata)
    with pytest.raises(ValueError, match="数值指纹"):
        load_latent(tmp_path / "tampered.npz", "test", 4)


def tiny_qwen():
    transformers = pytest.importorskip("transformers")
    cfg = transformers.Qwen3_5TextConfig(
        vocab_size=64, hidden_size=32, intermediate_size=64, num_hidden_layers=2,
        num_attention_heads=2, num_key_value_heads=1, head_dim=16,
        layer_types=["linear_attention", "full_attention"], linear_conv_kernel_dim=4,
        linear_key_head_dim=8, linear_value_head_dim=8, linear_num_key_heads=2,
        linear_num_value_heads=2, max_position_embeddings=512,
        rope_parameters={"rope_type": "default", "rope_theta": 10000.0,
                         "partial_rotary_factor": 1.0, "mrope_section": [2, 3, 3]})
    return transformers.Qwen3_5ForCausalLM(cfg)


def test_real_qwen_hybrid_attention_gradient_and_learning():
    torch.set_num_threads(2)
    torch.manual_seed(19)
    lm = tiny_qwen()
    model = QwenMeshModel(lm, TestTokenizer(), {"id": "random-tiny-qwen"}, "test",
                         QwenMeshConfig(geometry_width=4, max_sequence_length=512))
    z = torch.randn(5, 4)
    optimizer = torch.optim.AdamW(model.bridge.parameters(), lr=0.01)
    initial = float(model(z, "形状", "角色").loss.detach())
    for _ in range(8):
        optimizer.zero_grad()
        loss = model(z, "形状", "角色").loss
        loss.backward()
        assert model.bridge.input_projector[1].weight.grad.abs().sum() > 0
        assert all(p.grad is None for p in lm.parameters())
        optimizer.step()
    assert float(model(z, "形状", "角色").loss.detach()) < initial


def test_real_qwen_lora_target_gradients():
    torch.set_num_threads(2)
    torch.manual_seed(23)
    model = QwenMeshModel(tiny_qwen(), TestTokenizer(), {"id": "random-tiny-qwen"}, "test",
                         QwenMeshConfig(geometry_width=4, lora_rank=2))
    model(torch.randn(5, 4), "描述", "角色").loss.backward()
    assert model.lora_names == ["model.layers.1.self_attn.q_proj", "model.layers.1.self_attn.v_proj"]
    for name, param in model.language_model.named_parameters():
        if not param.requires_grad:
            assert param.grad is None
        if name.endswith("lora_b"):
            assert param.grad is not None and param.grad.abs().sum() > 0


def save_local_tiny_qwen(path, multimodal=False):
    from transformers import PreTrainedTokenizerFast, Qwen3_5Config
    from tokenizers import Tokenizer, models, pre_tokenizers
    from safetensors.torch import save_file

    lm = tiny_qwen()
    path.mkdir()
    if multimodal:
        cfg = Qwen3_5Config(text_config=lm.config.to_dict())
        cfg.save_pretrained(path)
        state = {k.replace("model.", "model.language_model.", 1) if k.startswith("model.") else k:
                 v.detach().clone() for k, v in lm.state_dict().items()}
        state["model.visual.test.weight"] = torch.ones(1)
        save_file(state, str(path / "model.safetensors"))
    else:
        lm.save_pretrained(path)
    backend = Tokenizer(models.WordLevel({"[UNK]": 0, "[PAD]": 1, "[EOS]": 2,
                                          "USER": 3, "ASSISTANT": 4, "cube": 5}, unk_token="[UNK]"))
    backend.pre_tokenizer = pre_tokenizers.Whitespace()
    tokenizer = PreTrainedTokenizerFast(tokenizer_object=backend, unk_token="[UNK]",
                                        pad_token="[PAD]", eos_token="[EOS]")
    tokenizer.chat_template = "{% for m in messages %}USER {{ m['content'] }}{% endfor %} ASSISTANT "
    tokenizer.save_pretrained(path)
    return lm


@pytest.mark.parametrize("multimodal", [False, True])
def test_real_qwen_local_loading_and_identity(tmp_path, multimodal):
    pytest.importorskip("transformers")
    torch.set_num_threads(2)
    original = save_local_tiny_qwen(tmp_path / "qwen", multimodal)
    loaded, tokenizer, identity = load_local_qwen(tmp_path / "qwen")
    assert tokenizer.eos_token_id == 2 and identity["files"]
    for key, value in original.state_dict().items():
        torch.testing.assert_close(loaded.state_dict()[key], value, rtol=0, atol=0)


def test_real_cli_train_ask_and_evaluate(tmp_path):
    pytest.importorskip("transformers")
    save_local_tiny_qwen(tmp_path / "qwen")
    rows = []
    for index, split in enumerate(["train", "val"]):
        save_latent(tmp_path / f"{index}.npz", torch.randn(5, 64),
                    {"codec_id": "test", "source_sha256": str(index) * 64})
        rows.append(dict(asset_id=str(index), latent=f"{index}.npz", split=split, prompt="shape", answer="cube"))
    dataset = tmp_path / "dataset.json"
    dataset.write_text(json.dumps(rows))
    adapter = tmp_path / "adapter"
    qwen = str(tmp_path / "qwen")
    assert main(["train", "--qwen", qwen, "--dataset", str(dataset), "--output", str(adapter)]) == 0
    assert main(["ask", "--qwen", qwen, "--adapter", str(adapter), "--latent", str(tmp_path / "0.npz"),
                 "--prompt", "shape", "--max-new-tokens", "2", "--output", str(tmp_path / "answer.json")]) == 0
    assert main(["evaluate", "--qwen", qwen, "--adapter", str(adapter), "--dataset", str(dataset),
                 "--output", str(tmp_path / "evaluation.json")]) == 0
    evaluation = json.loads((tmp_path / "evaluation.json").read_text())
    assert "swapped_geometry_nll" in evaluation["records"][0]
    assert not evaluation["semantic_quality_verified"]
