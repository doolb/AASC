"""验证生成因果性、完整缓存、真实Qwen骨干和可恢复优化状态。"""

from dataclasses import asdict
import json

import numpy as np
import pytest
import torch

from meshcodec.official_meshvae_adapter import save_generation_latent, load_generation_latent, save_latent
from meshcodec.qwen_generation import GenerationConfig, QwenGeometryGenerator
from meshcodec.qwen_generation_run import main, read_dataset
from test_qwen_mesh import TestTokenizer, tiny_qwen, save_local_tiny_qwen


def build():
    torch.set_num_threads(2)
    torch.manual_seed(19)
    cfg = GenerationConfig(slots=8, geometry_width=4, max_sequence_length=512,
                           lora_rank=2, latent_mean=0, latent_std=1, history_rollout_steps=0)
    return QwenGeometryGenerator(tiny_qwen(), TestTokenizer(), {'id': 'tiny-random-test'}, 'test', cfg)


def test_causal_shift_and_no_language_logits():
    model = build().eval()
    def reject_head(*args, **kwargs):
        raise AssertionError('几何位置不得展开语言词表')
    model.language_model.lm_head.forward = reject_head
    z = torch.randn(8, 4)
    a = model.predict(z, 'cube', 3)[0]
    z[4:] += 5
    b = model.predict(z, 'cube', 3)[0]
    torch.testing.assert_close(a[:5], b[:5], atol=1e-6, rtol=1e-5)
    assert not torch.allclose(a[5:], b[5:])
    # 第一个输出也应依赖文本，而不只是起始向量。
    c = model.predict(z, 'sphere', 3)[0]
    assert not torch.allclose(b[0], c[0])


def test_generation_gradients_and_adapter_roundtrip(tmp_path):
    model = build().train()
    z, mask = torch.randn(8, 4), torch.tensor([True] * 3 + [False] * 5)
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=0.003)
    before = float(model(z, mask, 'cube')['loss'].detach())
    for _ in range(6):
        opt.zero_grad()
        model(z, mask, 'cube')['loss'].backward()
        assert model.feedback.weight.grad.abs().sum() > 0
        assert model.start.grad.abs().sum() > 0
        assert all(p.grad is None for p in model.parameters() if not p.requires_grad)
        opt.step()
    assert float(model(z, mask, 'cube')['loss'].detach()) < before
    model.save_adapter(tmp_path / 'adapter', {'test': True})
    clone = build()
    clone.load_adapter(tmp_path / 'adapter')
    model.eval(); clone.eval()
    torch.testing.assert_close(model.predict(z, 'cube', 3)[0], clone.predict(z, 'cube', 3)[0])
    assert all(p.dtype == torch.float32 for p in model.parameters() if p.requires_grad)


def test_free_sampling_cache_matches_full_prefix():
    model = build().eval()
    cached = model.sample('cube', temperature=0, use_cache=True)
    full = model.sample('cube', temperature=0, use_cache=False)
    assert cached.shape == (8, 4) and torch.isfinite(cached).all()
    torch.testing.assert_close(cached, full, atol=5e-5, rtol=5e-4)
    torch.testing.assert_close(model.sample('cube', seed=7, temperature=0.5), model.sample('cube', seed=7, temperature=0.5))
    assert not torch.allclose(model.sample('cube', seed=7, temperature=0.5), model.sample('cube', seed=8, temperature=0.5))


def test_full_cache_preserves_padding_and_rejects_v1_tampering(tmp_path):
    z = torch.randn(8, 4)
    mask = torch.tensor([True] * 3 + [False] * 5)
    meta = {'codec_id': 'test', 'source_sha256': 'a' * 64}
    save_generation_latent(tmp_path / 'full.npz', z, mask, meta)
    loaded, loaded_mask, _ = load_generation_latent(tmp_path / 'full.npz', 'test', 8, 4)
    torch.testing.assert_close(loaded, z)
    torch.testing.assert_close(loaded_mask, mask)
    assert torch.count_nonzero(loaded[~mask]) > 0
    save_latent(tmp_path / 'old.npz', z[mask], meta)
    with pytest.raises(ValueError, match='识别缓存'):
        load_generation_latent(tmp_path / 'old.npz', 'test', 8, 4)
    with np.load(tmp_path / 'full.npz') as d:
        payload = dict(d)
    payload['valid_mask'][3] = True
    np.savez(tmp_path / 'bad.npz', **payload)
    with pytest.raises(ValueError, match='指纹'):
        load_generation_latent(tmp_path / 'bad.npz', 'test', 8, 4)


def make_dataset(tmp_path):
    cfg = GenerationConfig(slots=8, geometry_width=4, max_sequence_length=512,
                           lora_rank=2, latent_mean=0, latent_std=1, history_rollout_steps=0)
    rows = []
    for i, split in enumerate(['train', 'train', 'val']):
        save_generation_latent(tmp_path / f'{i}.npz', torch.randn(8, 4),
                               torch.tensor([True] * 3 + [False] * 5),
                               {'codec_id': 'test', 'source_sha256': str(i) * 64})
        rows.append({'asset_id': str(i), 'split': split, 'latent': f'{i}.npz',
                     'prompt': 'cube', 'mesh_sha256': str(i) * 64, 'original_sha256': str(i + 4) * 64,
                     'label_source': {'kind': 'ai_visual_review'}})
    dataset = tmp_path / 'dataset.json'
    dataset.write_text(json.dumps({'format': 'qwen-geometry-training-v1', 'rows': rows, 'complete': True}), encoding='utf-8')
    return cfg, dataset, rows


def test_duplicate_sources_cannot_cross_split(tmp_path):
    cfg, dataset, rows = make_dataset(tmp_path)
    rows[2]['original_sha256'] = rows[0]['original_sha256']
    dataset.write_text(json.dumps({'format': 'qwen-geometry-training-v1', 'rows': rows, 'complete': True}), encoding='utf-8')
    with pytest.raises(ValueError, match='跨划分'):
        read_dataset(dataset, cfg)


@pytest.mark.parametrize('rollout_steps', [0, 4])
def test_real_cli_resume_matches_continuous_training(tmp_path, rollout_steps):
    from dataclasses import replace
    save_local_tiny_qwen(tmp_path / 'qwen')
    cfg, dataset, _ = make_dataset(tmp_path)
    cfg = replace(cfg, history_rollout_steps=rollout_steps)
    conf = tmp_path / 'config.json'
    conf.write_text(json.dumps(asdict(cfg)), encoding='utf-8')
    common = ['train', '--qwen', str(tmp_path / 'qwen'), '--dataset', str(dataset),
              '--config', str(conf), '--save-every', '1', '--epochs', '2']
    interrupted, continuous = tmp_path / 'resume', tmp_path / 'continuous'
    assert main(common + ['--output', str(interrupted), '--max-steps', '1']) == 0
    assert main(common + ['--output', str(interrupted), '--resume']) == 0
    assert main(common + ['--output', str(continuous)]) == 0
    from safetensors.torch import load_file
    def state(path):
        ref = json.loads((path / 'last.json').read_text())
        return load_file(str(path / ref['directory'] / 'adapter.safetensors'))
    a, b = state(interrupted), state(continuous)
    assert a.keys() == b.keys()
    for key in a:
        torch.testing.assert_close(a[key], b[key], atol=1e-6, rtol=1e-5)
    summary = json.loads((interrupted / 'summary.json').read_text())
    assert summary['step'] == 4 and summary['epochs_completed'] == 2


def test_incomplete_cache_cannot_start_training(tmp_path):
    cfg, dataset, _ = make_dataset(tmp_path)
    manifest = json.loads(dataset.read_text())
    manifest['complete'] = False
    dataset.write_text(json.dumps(manifest), encoding='utf-8')
    with pytest.raises(ValueError, match='部分缓存'):
        read_dataset(dataset, cfg)


def test_full_context_and_invalid_masks_rejected():
    model = build()
    with pytest.raises(ValueError, match='完整'):
        model.predict(torch.randn(7, 4), 'cube', 3)
    with pytest.raises(ValueError, match='mask'):
        model(torch.randn(8, 4), torch.zeros(8, dtype=torch.bool), 'cube')
    with pytest.raises(ValueError, match='未截断'):
        model.text_embedding('x' * 600)


def test_cuda_device_without_index_uses_current_device(monkeypatch):
    from meshcodec.qwen_generation_run import cuda_device_index
    monkeypatch.setattr(torch.cuda, 'current_device', lambda: 2)
    assert cuda_device_index('cuda') == 2
    assert cuda_device_index('cuda:0') == 0


@pytest.mark.skipif(not torch.cuda.is_available(), reason='需要真实CUDA FP16')
def test_cuda_fp16_retries_nonfinite_gradient_without_bad_update(tmp_path):
    from types import SimpleNamespace
    from meshcodec.qwen_generation_run import optimizer_step
    torch.set_num_threads(2)
    cfg = GenerationConfig(slots=8, geometry_width=4, max_sequence_length=512, lora_rank=2)
    model = QwenGeometryGenerator(tiny_qwen().half().cuda(), TestTokenizer(), {'id': 'test'}, 'test', cfg).train()
    assert torch.count_nonzero(model.start) > 0
    parameters = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(parameters, lr=0.001)
    scaler = torch.amp.GradScaler('cuda', init_scale=64)
    row = {'asset_id': 'test', 'tensor': torch.randn(8, 4), 'mask': torch.tensor([True] * 4 + [False] * 4),
           'prompt': 'cube'}
    calls = []
    def inject_once(gradient):
        calls.append(1)
        return torch.full_like(gradient, float('inf')) if len(calls) == 1 else gradient
    hook = model.output[-1].weight.register_hook(inject_once)
    try:
        optimizer_step(model, row, SimpleNamespace(dtype='float16'), optimizer, scaler, parameters, tmp_path)
    finally:
        hook.remove()
    assert len(calls) >= 2
    assert all(torch.isfinite(p).all() for p in parameters)
    assert all(int(state['step']) == 1 for state in optimizer.state.values())
    assert 'amp_retry' in (tmp_path / 'progress.jsonl').read_text(encoding='utf-8')


def test_count_prediction_has_no_geometry_or_count_condition_leak():
    model = build().eval()
    z = torch.randn(8, 4)
    a = model._predict_normalized(z, 'cube', 3)[2]
    b = model._predict_normalized(-z * 3, 'cube', 7)[2]
    torch.testing.assert_close(a, b, atol=1e-6, rtol=1e-5)
    mask = torch.tensor([True] * 3 + [False] * 5)
    loss = model(z, mask, 'cube')['loss']
    loss.backward()
    assert model.count_head.weight.grad.abs().sum() > 0
    assert model.stage_projection.weight.grad.abs().sum() > 0
    assert model.padding_start.grad.abs().sum() > 0


def test_phase_boundary_replaces_last_valid_feedback_without_zeroing_latents():
    model = build().eval()
    z = torch.randn(8, 4)
    features = model.stage_features(3)
    a = model.geometry_inputs(z, 3, features)
    z[2] += 100
    b = model.geometry_inputs(z, 3, features)
    torch.testing.assert_close(a[3], b[3], atol=0, rtol=0)
    torch.testing.assert_close(a[3], (model.padding_start + model.stage_projection(features[3:4]))[0])
    assert features[:3, 2].sum() == 3 and features[3:, 2].sum() == 0
    with pytest.raises(ValueError, match='连续'):
        model(torch.randn(8, 4), torch.tensor([True, False, True] + [False] * 5), 'cube')
    with pytest.raises(ValueError, match='顶点数量'):
        model.sample('cube', vertex_count=0)


def test_short_rollout_is_autoregressive_detached_and_restores_mode():
    from dataclasses import replace
    model = build().train()
    model.config = replace(model.config, history_rollout_steps=4)
    z = torch.randn(8, 4, requires_grad=True)
    original = z.detach().clone()
    torch.manual_seed(42)
    changed = model.rollout_history(z, 'cube', 3)
    assert model.training and model.language_model.training
    assert not changed.requires_grad and torch.isfinite(changed).all()
    torch.testing.assert_close(z, original)
    assert ((changed - original).abs().sum(-1) > 0).sum() == 4
    assert all(p.grad is None for p in model.parameters())
    loss = model(z, torch.tensor([True] * 3 + [False] * 5), 'cube')['loss']
    loss.backward()
    assert model.feedback.weight.grad.abs().sum() > 0


def test_sampling_count_source_and_stage_cache_match():
    model = build().eval()
    z, metadata = model.sample_with_count('cube', vertex_count=3)
    assert metadata['count_source'] == 'explicit_user' and metadata['condition_vertex_count'] == 3
    other = model.sample('cube', use_cache=False, vertex_count=3)
    torch.testing.assert_close(z, other, atol=5e-5, rtol=5e-4)
    automatic, metadata = model.sample_with_count('cube')
    assert metadata['count_source'] == 'text_prediction'
    assert metadata['condition_vertex_count'] == metadata['predicted_vertex_count']
    assert automatic.shape == (8, 4)
    # 所有槽位都真实预测；不能用清零padding伪装修复。
    assert torch.count_nonzero(z[3:]) > 0


def test_v1_adapter_is_explicitly_rejected(tmp_path):
    from types import SimpleNamespace
    from meshcodec.qwen_generation_run import model_from_adapter
    folder = tmp_path / 'old';folder.mkdir()
    (folder / 'manifest.json').write_text(json.dumps({'format': 'qwen-meshvae-generation-v1'}))
    with pytest.raises(ValueError, match='旧权重不兼容'):
        model_from_adapter(SimpleNamespace(adapter=folder))


def test_free_geometry_gate_rejects_empty_collapsed_unused_and_nonmanifold():
    from meshcodec.qwen_generation_gate import score_geometry
    v = np.array([[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]])
    f = np.array([[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]])
    assert score_geometry(v, f, v, 4, 4, 4)['passed']
    assert not score_geometry(v, np.empty((0, 3), dtype=int), v, 4, 4, 4)['passed']
    assert not score_geometry(v * 0.01, f, v, 4, 4, 4)['passed']
    assert not score_geometry(v, f, v, 4, 100, 4)['passed']
    bad = score_geometry(v, np.vstack((f, f[0])), v, 4, 4, 4)
    assert not bad['passed'] and bad['nonmanifold_edges'] > 0


def test_pilot_failed_gate_prevents_eight_and_full(tmp_path, monkeypatch):
    import importlib.util
    from pathlib import Path
    import subprocess
    from types import SimpleNamespace
    script = Path(__file__).resolve().parents[1] / 'experiments/qwen-generation/run_first_training.py'
    spec = importlib.util.spec_from_file_location('generation_launch_gate_test', script)
    module = importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    dataset = tmp_path / 'dataset.json'
    dataset.write_text(json.dumps({'rows': [{'split': 'train', 'prompt': 'cube', 'latent': 'x.npz'}]}))
    calls = []
    def fake_run(command, **kwargs):
        calls.append(command)
        if 'train' in command:
            output = Path(command[command.index('--output') + 1]);output.mkdir()
            (output / 'summary.json').write_text(json.dumps({'learning_check_passed': True, 'peak_allocated': 1}))
            (output / 'last.json').write_text(json.dumps({'directory': 'checkpoint-test'}))
        if 'gate' in command:
            raise subprocess.CalledProcessError(1, command)
    monkeypatch.setattr(module.subprocess, 'run', fake_run)
    args = SimpleNamespace(output=str(tmp_path / 'run'),dataset=str(dataset),qwen='qwen',config='config',
                           repository='repo',vae_config='vae-config',weights='weights')
    with pytest.raises(subprocess.CalledProcessError):module.run(args)
    assert len([c for c in calls if 'train' in c]) == 1
    assert '--vertex-count' not in next(c for c in calls if 'generate' in c)
    assert json.loads((tmp_path / 'run/pipeline.json').read_text())['status'] == 'failed'


@pytest.mark.parametrize('command', ['decode', 'gate'])
def test_official_mesh_conversion_before_export_and_metrics(tmp_path, monkeypatch, command):
    """按官方返回接口测试完整入口，防止把张量Mesh误当成Trimesh。"""
    from types import SimpleNamespace
    import trimesh
    from meshcodec import qwen_generation_run as run, qwen_generation_gate as gate
    vertices = torch.tensor([[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]])
    faces = torch.tensor([[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]])
    converted = []

    class OfficialMesh:
        # 与官方契约一致：只有张量verts/faces和to_trimesh，不暴露export/vertices。
        def __init__(self):
            self.verts, self.faces = vertices, faces

        def to_trimesh(self):
            converted.append(True)
            return trimesh.Trimesh(vertices=self.verts.numpy(), faces=self.faces.numpy(), process=False)

    class Model:
        latent_shape = (4, 4)
        adjacency_emb_rescale = 1.0
        tau = 0.6

        def decode(self, z):
            return dict(mask=torch.ones(1, 4, 1), verts=vertices[None],
                        adjacency_emb=torch.zeros(1, 4, 4))

        def compute_spacetime_distances(self, adj, width):
            return torch.ones(4, 4)

        def extract_mesh(self, pred, fill_holes):
            assert fill_holes is False
            return [OfficialMesh()]

    module = run if command == 'decode' else gate
    monkeypatch.setattr(module, 'OfficialMeshVAEAdapter', lambda *a: SimpleNamespace(codec_id='test', model=Model()))
    target = tmp_path / 'target.npz'
    save_generation_latent(target, torch.zeros(4, 4), torch.ones(4, dtype=torch.bool),
                           {'codec_id': 'test', 'source_sha256': 'a' * 64})
    if command == 'gate':
        # 小型真实缓存按其形状加载，生产默认仍为完整4096×64。
        monkeypatch.setattr(gate, 'load_generation_latent',
                            lambda path, codec: load_generation_latent(path, codec, 4, 4))
    latent = tmp_path / 'generated.npz'
    np.savez(latent, latent=np.zeros((4, 4), dtype=np.float32), metadata=np.array(json.dumps({
        'format': 'qwen-generated-full-latent-v2', 'codec_id': 'test',
        'count_source': 'text_prediction', 'condition_vertex_count': 4})))
    output = tmp_path / 'result'
    args = [command, '--repository', 'unused', '--config', 'unused', '--weights', 'unused',
            '--latent', str(latent), '--output', str(output)]
    if command == 'gate':
        args += ['--target', str(target)]
    assert main(args) == 0
    assert converted == [True]
    mesh = trimesh.load(output / 'candidate.obj', force='mesh', process=False)
    np.testing.assert_allclose(mesh.vertices, vertices.numpy())
    np.testing.assert_array_equal(mesh.faces, faces.numpy())
    report = json.loads((output / 'report.json').read_text())
    assert report['faces'] == 4
    assert report['passed'] if command == 'gate' else report['watertight']
