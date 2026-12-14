"""顺序执行已授权首轮试训：小样本通过后自动启动整批，失败保留报告。"""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


def run(args):
    root = Path(args.output).resolve()
    root.mkdir(parents=True, exist_ok=False)
    status = root / 'pipeline.json'
    env = dict(os.environ, PYTHONUTF8='1', OMP_NUM_THREADS='2', MKL_NUM_THREADS='2')
    prefix = [sys.executable, '-m', 'meshcodec.qwen_generation_run', '--device', 'cuda', '--dtype', 'float16']

    def report(stage, state, **extra):
        value = dict(stage=stage, status=state, **extra)
        temp = status.with_suffix('.tmp')
        temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
        os.replace(temp, status)
        print(json.dumps(value, ensure_ascii=False), flush=True)

    def execute(stage, command):
        report(stage, 'running', command=command)
        with (root / (stage + '.log')).open('xb') as log:
            subprocess.run(command, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)

    try:
        phases = [('single', 1, 64, 64, 1), ('eight', 8, 8, 64, 2), ('full', 0, 20, 0, 0)]
        for name, limit, epochs, steps, val_limit in phases:
            command = prefix + ['train', '--qwen', args.qwen, '--dataset', args.dataset,
                      '--config', args.config, '--output', str(root / name), '--epochs', str(epochs),
                      '--limit-train', str(limit), '--max-steps', str(steps),
                      '--validation-limit', str(val_limit), '--save-every', '8' if limit else '50',
                      '--memory-gib', '16']
            execute(name, command)
            summary = json.loads((root / name / 'summary.json').read_text(encoding='utf-8'))
            if limit and (not summary['learning_check_passed'] or summary['peak_allocated'] > 16 * 1024**3):
                raise RuntimeError(f'{name}未通过损失/MSE下降和显存检查，停止整批')
            # 小样本必须真实自由生成并经冻结VAE验收；不能只凭训练loss启动长训。
            if limit:
                reference = json.loads((root / name / 'last.json').read_text(encoding='utf-8'))
                checkpoint = str(root / name / reference['directory'])
                data_path = Path(args.dataset)
                rows = json.loads(data_path.read_text(encoding='utf-8'))['rows']
                selected = [row for row in rows if row['split'] == 'train'][:limit]
                for index, row in enumerate(selected[:min(3, len(selected))]):
                    label = f'{name}-free-{index}'
                    latent = str(root / (label + '.npz'))
                    execute(label, prefix + ['generate', '--qwen', args.qwen, '--adapter', checkpoint,
                            '--prompt', row['prompt'], '--temperature', '0', '--output', latent])
                    execute(label + '-gate', [sys.executable, '-m', 'meshcodec.qwen_generation_run',
                            '--device', 'cuda', 'gate', '--repository', args.repository,
                            '--config', args.vae_config, '--weights', args.weights, '--latent', latent,
                            '--target', str(data_path.parent / row['latent']),
                            '--output', str(root / (label + '-audit'))])
        best = json.loads((root / 'full/best.json').read_text(encoding='utf-8'))
        adapter = str(root / 'full' / best['directory'])
        execute('validation-controls', prefix + ['evaluate', '--qwen', args.qwen, '--adapter', adapter,
                '--dataset', args.dataset, '--output', str(root / 'validation-controls.json')])
        data = json.loads(Path(args.dataset).read_text(encoding='utf-8'))
        prompt = next(row['prompt'] for row in data['rows'] if row['split'] == 'val')
        execute('free-generation', prefix + ['generate', '--qwen', args.qwen, '--adapter', adapter,
                '--prompt', prompt, '--output', str(root / 'free-generated.npz')])
        execute('decode', [sys.executable, '-m', 'meshcodec.qwen_generation_run', '--device', 'cuda',
                'decode', '--repository', args.repository, '--config', args.vae_config, '--weights', args.weights,
                '--latent', str(root / 'free-generated.npz'), '--output', str(root / 'free-candidate')])
        report('complete', 'completed', semantic_quality_verified=False, test_split_used=False)
    except Exception as error:
        report('failed', 'failed', error=str(error), recovery='阶段日志与各训练目录last.json')
        raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ['qwen', 'dataset', 'config', 'output', 'repository', 'vae-config', 'weights']:
        parser.add_argument('--' + key, required=True)
    run(parser.parse_args())
