"""完整latent缓存、FP16因果训练、恢复和无源几何自由生成入口。"""

import argparse
from contextlib import nullcontext
from dataclasses import asdict
import json
import math
import os
from pathlib import Path
import random
import time

import numpy as np
import torch

from .official_meshvae_adapter import OfficialMeshVAEAdapter, load_generation_latent, object_id, sha256
from .qwen_generation import GenerationConfig, QwenGeometryGenerator
from .qwen_mesh import load_local_qwen


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def atomic_json(path, value):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    os.replace(temporary, path)


def emit(output, record):
    text = json.dumps(record, ensure_ascii=False, allow_nan=False)
    print(text, flush=True)
    if output:
        with (Path(output) / 'progress.jsonl').open('a', encoding='utf-8') as stream:
            stream.write(text + '\n')


def read_dataset(path, config):
    path = Path(path)
    manifest = read_json(path)
    if manifest.get('format') != 'qwen-geometry-training-v1' or manifest.get('complete') is not True:
        raise ValueError('不是已完成的生成训练清单；禁止用部分缓存开训')
    samples, assets, sources, codec = [], set(), {}, None
    for row in manifest['rows']:
        uid, split = row['asset_id'], row['split']
        if uid in assets or split not in {'train', 'val', 'test'} or not row['prompt'].strip():
            raise ValueError('资产重复/划分/文本无效')
        assets.add(uid)
        if row.get('label_source', {}).get('kind') != 'ai_visual_review':
            raise ValueError('缺少明确的AI弱标注来源')
        for key in ('original_sha256', 'mesh_sha256'):
            value = row[key]
            if not isinstance(value, str) or len(value) != 64:
                raise ValueError('缺少源内容身份')
            if sources.setdefault(value, split) != split:
                raise ValueError('同一源模型跨划分')
        latent, mask, info = load_generation_latent(path.parent / row['latent'], codec,
                                                   config.slots, config.geometry_width)
        codec = info['codec_id']
        if info['source_sha256'] != row['mesh_sha256']:
            raise ValueError('缓存未绑定导出的源模型')
        samples.append(dict(row, tensor=latent, mask=mask, cache_id=info['cache_id']))
    if not samples:
        raise ValueError('清单为空')
    return samples, codec, object_id({'manifest_sha256': sha256(path),
                                    'caches': [r['cache_id'] for r in samples]})


def cache_command(args):
    source_path, output = Path(args.sources), Path(args.output)
    manifest = read_json(source_path)
    if manifest.get('format') != 'qwen-geometry-sources-v1':
        raise ValueError('源清单格式不匹配')
    output.mkdir(parents=True, exist_ok=True)
    adapter = OfficialMeshVAEAdapter(args.repository, args.config, args.weights, args.device, args.seed)
    rows, rejected = [], []
    for row in manifest['rows']:
        source = source_path.parent / row['mesh']
        if sha256(source) != row['mesh_sha256']:
            raise ValueError('源OBJ被修改')
        destination = output / (row['asset_id'] + '.npz')
        started = time.monotonic()
        try:
            if destination.exists():
                _, _, info = load_generation_latent(destination, adapter.codec_id)
                if info['source_sha256'] != row['mesh_sha256']:
                    raise ValueError('已有缓存来自不同输入')
            else:
                info = adapter.encode(source, destination, full=True)
        except ValueError as error:
            rejected.append({'asset_id': row['asset_id'], 'error': str(error)})
            emit(output, {'event': 'cache_rejected', **rejected[-1]})
            continue
        rows.append(dict(row, latent=destination.name))
        emit(output, {'event': 'cache', 'asset_id': row['asset_id'], 'completed': len(rows),
                      'seconds': time.monotonic() - started, 'processed': info['processed']})
        atomic_json(output / 'dataset.json', {'format': 'qwen-geometry-training-v1', 'rows': rows,
                    'rejected': rejected, 'sources_sha256': sha256(source_path), 'complete': False})
    atomic_json(output / 'dataset.json', {'format': 'qwen-geometry-training-v1', 'rows': rows,
                'rejected': rejected, 'sources_sha256': sha256(source_path), 'complete': True})
    atomic_json(output / 'cache-summary.json', {'accepted': len(rows), 'rejected': rejected,
                'codec_id': adapter.codec_id, 'complete': True})
    return {'accepted': len(rows), 'rejected': len(rejected)}


def amp_context(args):
    return torch.autocast('cuda', dtype=torch.float16) if args.dtype == 'float16' else nullcontext()


def cuda_device_index(value):
    """torch2.8的set_device不接受无编号torch.device('cuda')。"""
    device = torch.device(value)
    return device.index if device.index is not None else torch.cuda.current_device()


def create_model(args, codec, config):
    lm, tokenizer, identity = load_local_qwen(args.qwen, args.device, args.dtype)
    # SDPA选择由PyTorch按设备支持调度，不强制要求Turing不支持的FlashAttention。
    lm.set_attn_implementation('sdpa')
    return QwenGeometryGenerator(lm, tokenizer, identity, codec, config)


def optimizer_step(model, row, args, optimizer, scaler, parameters, output):
    """非有限梯度不能进入Adam；AMP退缩scale后重试同一样本，不推进训练步。"""
    for attempt in range(10):
        optimizer.zero_grad(set_to_none=True)
        with amp_context(args):
            metrics = model(row['tensor'], row['mask'], row['prompt'])
        if not torch.isfinite(metrics['loss']):
            raise ValueError('训练损失非有限')
        scaler.scale(metrics['loss']).backward()
        scaler.unscale_(optimizer)
        bad = [name for name, p in model.named_parameters()
               if p.requires_grad and p.grad is not None and not torch.isfinite(p.grad).all()]
        if bad:
            if not scaler.is_enabled():
                raise ValueError('FP32梯度非有限：' + ','.join(bad[:5]))
            old_scale = scaler.get_scale()
            scaler.update()
            emit(output, {'event': 'amp_retry', 'asset_id': row['asset_id'], 'attempt': attempt + 1,
                          'old_scale': old_scale, 'new_scale': scaler.get_scale(), 'nonfinite': bad[:5]})
            continue
        torch.nn.utils.clip_grad_norm_(parameters, 1.0, error_if_nonfinite=True)
        scaler.step(optimizer)
        scaler.update()
        return metrics
    raise RuntimeError('10次AMP缩放重试仍有非有限梯度，未更新此样本权重')


@torch.no_grad()
def evaluate_samples(model, samples, args, controls=False):
    model.eval()
    records = []
    for index, row in enumerate(samples):
        variants = {'conditioned': row['prompt']}
        if controls:
            variants['no_description'] = '生成一个三维模型。'
            if len(samples) > 1:
                variants['swapped_description'] = samples[(index + 1) % len(samples)]['prompt']
        record = {'asset_id': row['asset_id']}
        for label, text in variants.items():
            with amp_context(args):
                metrics = model(row['tensor'], row['mask'], text)
            if not all(torch.isfinite(v) for v in metrics.values()):
                raise ValueError('评估指标非有限')
            record[label] = {k: float(v) for k, v in metrics.items()}
        records.append(record)
    return {'records': records, 'mean_loss': sum(r['conditioned']['loss'] for r in records) / len(records)}


def snapshot(model, optimizer, scaler, output, state, rng):
    """独立增量加可恢复状态；指针只在两份文件全部写完后原子切换。"""
    number = len(list(output.glob('checkpoint-*')))
    folder = output / f'checkpoint-{state["step"]:06d}-{number:04d}'
    model.save_adapter(folder, {'step': state['step'], 'epoch': state['epoch'],
                               'dataset_id': state['dataset_id'], 'semantic_quality_verified': False})
    payload = dict(state, optimizer=optimizer.state_dict(), scaler=scaler.state_dict(),
                   python_rng=rng.getstate(), torch_rng=torch.get_rng_state(),
                   cuda_rng=torch.cuda.get_rng_state_all() if torch.cuda.is_available() else [])
    torch.save(payload, folder / 'training-state.pt')
    reference = {'directory': folder.name, 'state_sha256': sha256(folder / 'training-state.pt')}
    atomic_json(output / 'last.json', reference)
    return reference


def restore(model, optimizer, scaler, output, dataset_id, rng):
    ref = read_json(output / 'last.json')
    folder = output / ref['directory']
    if not folder.resolve().is_relative_to(output.resolve()):
        raise ValueError('恢复路径越界')
    if sha256(folder / 'training-state.pt') != ref['state_sha256']:
        raise ValueError('恢复状态SHA不匹配')
    model.load_adapter(folder)
    state = torch.load(folder / 'training-state.pt', map_location='cpu', weights_only=True)
    if state['dataset_id'] != dataset_id:
        raise ValueError('恢复数据身份不匹配')
    optimizer.load_state_dict(state.pop('optimizer'))
    scaler.load_state_dict(state.pop('scaler'))
    rng.setstate(state.pop('python_rng'))
    torch.set_rng_state(state.pop('torch_rng'))
    cuda = state.pop('cuda_rng')
    if cuda:
        torch.cuda.set_rng_state_all(cuda)
    return state


def train_command(args):
    if args.epochs < 1 or args.lr <= 0 or not math.isfinite(args.lr) or args.save_every < 1:
        raise ValueError('训练步数/学习率/保存周期无效')
    if args.dtype == 'float16' and not args.device.startswith('cuda'):
        raise ValueError('FP16训练需要CUDA')
    if (args.limit_train < 0 or args.validation_limit < 0 or args.max_steps < 0
            or not math.isfinite(args.memory_gib) or args.memory_gib <= 0):
        raise ValueError('样本限制、步数和显存预算无效')
    config = GenerationConfig(**read_json(args.config)) if args.config else GenerationConfig()
    samples, codec, dataset_id = read_dataset(args.dataset, config)
    training = [r for r in samples if r['split'] == 'train']
    validation = [r for r in samples if r['split'] == 'val']
    if args.limit_train:
        training = training[:args.limit_train]
    if args.validation_limit:
        validation = validation[:args.validation_limit]
    if not training or not validation:
        raise ValueError('训练与验证划分都必须非空')
    dataset_id = object_id({'dataset': dataset_id, 'selected_train': [r['asset_id'] for r in training],
                            'selected_validation': [r['asset_id'] for r in validation],
                            'lr': args.lr, 'seed': args.seed, 'dtype': args.dtype})
    output = Path(args.output)
    if output.exists() and not args.resume:
        raise FileExistsError('训练目录已存在，请显式resume或使用新目录')
    if args.resume and not (output / 'last.json').is_file():
        raise ValueError('缺少可恢复快照')
    output.mkdir(parents=True, exist_ok=True)
    if args.device.startswith('cuda'):
        device = cuda_device_index(args.device)
        torch.cuda.set_device(device)
        total = torch.cuda.get_device_properties(device).total_memory
        torch.cuda.set_per_process_memory_fraction(min(1.0, args.memory_gib * 1024**3 / total), device)
        torch.cuda.reset_peak_memory_stats()
    torch.manual_seed(args.seed)
    rng = random.Random(args.seed)
    model = create_model(args, codec, config)
    parameters = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(parameters, lr=args.lr)
    scaler = torch.amp.GradScaler('cuda', enabled=args.dtype == 'float16', init_scale=256)
    state = {'epoch': 0, 'step': 0, 'position': 0, 'order': [], 'dataset_id': dataset_id,
             'best_val': None, 'initial_train_loss': None, 'initial_valid_mse': None}
    if args.resume:
        state = restore(model, optimizer, scaler, output, dataset_id, rng)
    atomic_json(output / 'run.json', {'config': asdict(config), 'dataset_id': dataset_id,
                'train_assets': len(training), 'val_assets': len(validation), 'dtype': args.dtype,
                'device': args.device, 'lr': args.lr, 'seed': args.seed,
                'trainable_parameters': sum(p.numel() for p in parameters),
                'language_model': model.identity, 'codec_id': codec, 'validation_conditioning': 'teacher_history_and_target_count'})
    started = time.monotonic()
    try:
        if state['initial_train_loss'] is None:
            baseline = evaluate_samples(model, training[:min(8, len(training))], args)
            state['initial_train_loss'] = baseline['mean_loss']
            state['initial_valid_mse'] = sum(x['conditioned']['valid_mse'] for x in baseline['records']) / len(baseline['records'])
            emit(output, {'event': 'baseline', 'loss': state['initial_train_loss'],
                          'valid_mse': state['initial_valid_mse']})
        while state['epoch'] < args.epochs:
            if not state['order']:
                state['order'] = list(range(len(training)))
                rng.shuffle(state['order'])
            model.train()
            while state['position'] < len(state['order']):
                row = training[state['order'][state['position']]]
                metrics = optimizer_step(model, row, args, optimizer, scaler, parameters, output)
                state['step'] += 1
                state['position'] += 1
                event = {'event': 'step', 'epoch': state['epoch'] + 1, 'step': state['step'],
                         'asset_id': row['asset_id'], 'seconds': time.monotonic() - started,
                         **{k: float(v.detach()) for k, v in metrics.items()}}
                if args.device.startswith('cuda'):
                    event.update(peak_allocated=torch.cuda.max_memory_allocated(),
                                 peak_reserved=torch.cuda.max_memory_reserved())
                emit(output, event)
                if state['step'] % args.save_every == 0:
                    snapshot(model, optimizer, scaler, output, state, rng)
                if args.max_steps and state['step'] >= args.max_steps:
                    break
            if state['position'] == len(state['order']):
                evaluation = evaluate_samples(model, validation, args)
                improved = state['best_val'] is None or evaluation['mean_loss'] < state['best_val']
                if improved:
                    state['best_val'] = evaluation['mean_loss']
                state.update(epoch=state['epoch'] + 1, order=[], position=0)
                emit(output, {'event': 'validation', 'epoch': state['epoch'], **evaluation})
                ref = snapshot(model, optimizer, scaler, output, state, rng)
                if improved:
                    atomic_json(output / 'best.json', ref)
            if args.max_steps and state['step'] >= args.max_steps:
                break
        final = evaluate_samples(model, training[:min(8, len(training))], args)
        ref = snapshot(model, optimizer, scaler, output, state, rng)
        final_mse = sum(x['conditioned']['valid_mse'] for x in final['records']) / len(final['records'])
        summary = {'status': 'completed', 'step': state['step'], 'epochs_completed': state['epoch'],
                   'initial_train_loss': state['initial_train_loss'], 'final_train_loss': final['mean_loss'],
                   'initial_valid_mse': state['initial_valid_mse'], 'final_valid_mse': final_mse,
                   'learning_check_passed': final['mean_loss'] < state['initial_train_loss'] and final_mse < state['initial_valid_mse'],
                   'seconds': time.monotonic() - started, 'last': ref, 'semantic_quality_verified': False}
        if args.device.startswith('cuda'):
            summary.update(peak_allocated=torch.cuda.max_memory_allocated(), peak_reserved=torch.cuda.max_memory_reserved())
        atomic_json(output / 'summary.json', summary)
        return summary
    except Exception as error:
        atomic_json(output / 'failure.json', {'type': type(error).__name__, 'message': str(error),
                    'step': state['step'], 'epoch': state['epoch'], 'recover_from': 'last.json if present'})
        raise


def model_from_adapter(args):
    manifest = read_json(Path(args.adapter) / 'manifest.json')
    if manifest.get('format') != 'qwen-meshvae-generation-v2':
        raise ValueError('仅接受v2生成权重；旧权重不兼容，不自动迁移')
    model = create_model(args, manifest['codec_id'], GenerationConfig(**manifest['config']))
    model.load_adapter(args.adapter)
    return model


def generate_command(args):
    output = Path(args.output)
    if output.exists():
        raise FileExistsError('拒绝覆盖生成结果')
    model = model_from_adapter(args)
    with amp_context(args):
        z, count_info = model.sample_with_count(args.prompt, args.temperature, args.seed,
                                                vertex_count=args.vertex_count)
    output.parent.mkdir(parents=True, exist_ok=True)
    metadata = {'format': 'qwen-generated-full-latent-v2', 'codec_id': model.codec_id,
                'adapter_id': read_json(Path(args.adapter) / 'manifest.json')['adapter_id'],
                'prompt': args.prompt, 'seed': args.seed, 'temperature': args.temperature, **count_info}
    with output.open('xb') as stream:
        np.savez_compressed(stream, latent=z.float().cpu().numpy(), metadata=np.array(json.dumps(metadata, ensure_ascii=False)))
    return {'output': str(output), 'shape': list(z.shape), **count_info, 'semantic_quality_verified': False}


def decode_command(args):
    output = Path(args.output)
    if output.exists():
        raise FileExistsError('拒绝覆盖解码结果目录')
    with np.load(args.latent, allow_pickle=False) as data:
        z = np.array(data['latent'], dtype=np.float32)
        metadata = json.loads(str(data['metadata'].item()))
    adapter = OfficialMeshVAEAdapter(args.repository, args.config, args.weights, args.device, args.seed)
    if metadata.get('codec_id') != adapter.codec_id or z.shape != tuple(adapter.model.latent_shape) or not np.isfinite(z).all():
        raise ValueError('待解码latent形状/codec身份不匹配')
    output.mkdir(parents=True)
    with torch.no_grad():
        pred = adapter.model.decode(torch.from_numpy(z).to(args.device)[None])
        np.savez_compressed(output / 'decoded.npz', **{k: v[0].float().cpu().numpy() for k, v in pred.items()})
        valid = pred['mask'][0].squeeze(-1) > 0
        count = int(valid.sum())
        if count > args.max_extract_vertices:
            atomic_json(output / 'report.json', {'extraction_skipped': True, 'predicted_vertices': count,
                        'reason': '超过显式提取容量；保留decoded.npz，未截断或伪造低模'})
            raise ValueError('预测顶点数超出提取容量，原始预测已保留')
        adj = pred['adjacency_emb'][0, valid].float() / adapter.model.adjacency_emb_rescale
        distances = adapter.model.compute_spacetime_distances(adj, adj.shape[-1] // 2)
        edge_count = int(torch.triu(distances > float(adapter.model.tau), diagonal=1).sum())
        if edge_count > args.max_extract_edges:
            atomic_json(output / 'report.json', {'extraction_skipped': True, 'predicted_vertices': count,
                        'predicted_edges': edge_count, 'reason': '预测连接过密，保留原始预测'})
            raise ValueError('预测连接过密，未执行高成本面提取')
        # 官方Mesh没有export/vertices接口，转换时保留原始顶点与三角面。
        mesh = adapter.model.extract_mesh(pred, fill_holes=False)[0].to_trimesh()
        mesh.export(str(output / 'candidate.obj'))
    report = {'vertices': len(mesh.vertices), 'faces': len(mesh.faces), 'watertight': bool(mesh.is_watertight),
              'winding_consistent': bool(mesh.is_winding_consistent), 'latent_sha256': sha256(args.latent),
              'semantic_quality_verified': False, 'repair_applied': False}
    atomic_json(output / 'report.json', report)
    return report


def evaluate_command(args):
    model = model_from_adapter(args)
    samples, codec, _ = read_dataset(args.dataset, model.config)
    if codec != model.codec_id:
        raise ValueError('评估codec不匹配')
    selected = [r for r in samples if r['split'] == args.split]
    if not selected:
        raise ValueError('评估划分为空')
    result = evaluate_samples(model, selected, args, controls=True)
    if Path(args.output).exists():
        raise FileExistsError('拒绝覆盖评估')
    atomic_json(args.output, result)
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--device', default='cpu')
    parser.add_argument('--dtype', choices=['float32', 'float16'], default='float32')
    parser.add_argument('--threads', type=int, default=2)
    sub = parser.add_subparsers(dest='command', required=True)
    for name in ['cache', 'decode']:
        p = sub.add_parser(name)
        for key in ['repository', 'config', 'weights', 'output', 'sources' if name == 'cache' else 'latent']:
            p.add_argument('--' + key, required=True)
        p.add_argument('--seed', type=int, default=42)
        if name == 'decode':
            p.add_argument('--max-extract-vertices', type=int, default=1024)
            p.add_argument('--max-extract-edges', type=int, default=50000)
    check = sub.add_parser('check')
    check.add_argument('--dataset', required=True)
    check.add_argument('--config')
    train = sub.add_parser('train')
    for key in ['qwen', 'dataset', 'output']:
        train.add_argument('--' + key, required=True)
    train.add_argument('--config')
    train.add_argument('--epochs', type=int, default=20)
    train.add_argument('--lr', type=float, default=1e-4)
    train.add_argument('--seed', type=int, default=42)
    train.add_argument('--memory-gib', type=float, default=16)
    train.add_argument('--limit-train', type=int, default=0)
    train.add_argument('--validation-limit', type=int, default=0,
                       help='仅小样本预检时显式减少验证数量；完整训练默认使用全部val')
    train.add_argument('--max-steps', type=int, default=0)
    train.add_argument('--save-every', type=int, default=50)
    train.add_argument('--resume', action='store_true')
    gen = sub.add_parser('generate')
    for key in ['qwen', 'adapter', 'prompt', 'output']:
        gen.add_argument('--' + key, required=True)
    gen.add_argument('--temperature', type=float, default=0.0)
    gen.add_argument('--vertex-count', type=int, help='明确的顶点数量条件，不是面数；闭环验收禁止使用真值数量')
    gen.add_argument('--seed', type=int, default=42)
    gate = sub.add_parser('gate')
    for key in ['repository', 'config', 'weights', 'latent', 'target', 'output']:
        gate.add_argument('--' + key, required=True)
    gate.add_argument('--seed', type=int, default=42)
    eva = sub.add_parser('evaluate')
    for key in ['qwen', 'adapter', 'dataset', 'output']:
        eva.add_argument('--' + key, required=True)
    eva.add_argument('--split', choices=['train', 'val', 'test'], default='val')
    args = parser.parse_args(argv)
    if args.threads < 1:
        raise ValueError('threads必须为正整数')
    torch.set_num_threads(args.threads)
    if args.command == 'check':
        cfg = GenerationConfig(**read_json(args.config)) if args.config else GenerationConfig()
        rows, codec, identity = read_dataset(args.dataset, cfg)
        result = {'samples': len(rows), 'codec_id': codec, 'dataset_id': identity,
                  'splits': {s: sum(r['split'] == s for r in rows) for s in ['train', 'val', 'test']}}
    else:
        from .qwen_generation_gate import audit_generation
        commands = {'gate': audit_generation, 'cache': cache_command, 'train': train_command, 'generate': generate_command,
                    'decode': decode_command, 'evaluate': evaluate_command}
        result = commands[args.command](args)
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False), flush=True)
    return 1 if args.command == 'gate' and not result['passed'] else 0


if __name__ == '__main__':
    raise SystemExit(main())
