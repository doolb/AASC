# 官方MeshVAE公开角色与CPU实验

此目录保存2026-11-28已实际执行的脚本和固定配置，来自本地实验目录的源码快照，不附带官方权重、第三方源码或角色网格。CPU入口可独立准备并运行；不是已完成的减面产品。

完整结果见[任务报告](../../../docs/task/2026-11-28_公开角色MeshVAE测试.md)。5个RigNet角色在T4重建成功，但原始提取都存在非流形边；3个封闭角色的修复仅1个通过。CPU实测8333人形，817点1626面，FP32、双核Celeron3865U：编码解码113.34秒，含权重加载/校验共219.39秒，峰值约2.09GiB。CPU修复后仍3个非法顶点邻域，失败候选保留。

## 准备环境和独立官方副本

使用已有Python环境；基础依赖见 `../../requirements.txt`，本实验还需要 `trimesh`、`omegaconf`、`scipy`、`matplotlib`。本机实际版本为Python3.14.7、torch2.14.0 CPU、numpy2.5.3、trimesh5.2.2、scipy1.18.1；Colab的torch/trimesh不同，不能当作严格设备消融。

以下命令在本实验目录执行。官方代码按其自身LICENSE使用，权重需单独从 [facebook/meshflow](https://huggingface.co/facebook/meshflow) 获取并遵守授权。本次原官方仓库没有改动，下面只修改新建的 `official/` 副本。

```sh
git clone https://github.com/facebookresearch/meshflow.git official
git -C official checkout 55f56f60e1bbf98d1c1991670ac998094d5f59ae
```

CPU/VAE需要 `input-patch.json` 记录的一行坐标索引修正。按哈希校验后仅修改副本：

```sh
python - <<'PY'
import hashlib, json
from pathlib import Path
p = Path('official/meshflow/utils/mesh.py')
fix = json.loads(Path('input-patch.json').read_text())
assert hashlib.sha256(p.read_bytes()).hexdigest() == fix['before']
text = p.read_text()
assert text.count(fix['old']) == 1
p.write_text(text.replace(fix['old'], fix['new']))
assert hashlib.sha256(p.read_bytes()).hexdigest() == fix['after']
PY
```

## 下载固定角色

角色来自 [RigNet官方quick_start](https://github.com/zhan-xu/RigNet/tree/589a928b9731b2693165e80d190e343bd6d6b762/quick_start)，完整来源和SHA在 `provenance.json`。GPL代码许可不能代替每个源角色的授权，当前只用于静态重建测试，不代表可用于商业训练或分发。

```sh
python - <<'PY'
import hashlib, json, urllib.request
from pathlib import Path
manifest = json.loads(Path('input-manifest.json').read_text())
sources = json.loads(Path('provenance.json').read_text())['files']
by_name = {Path(row['path']).name: row for row in sources}
for row in manifest:
    dest = Path(row['path'])
    source = by_name[dest.name]
    if dest.exists():
        assert hashlib.sha256(dest.read_bytes()).hexdigest() == row['input_sha256']
        continue
    with urllib.request.urlopen(source['url'], timeout=60) as response:
        data = response.read()
    assert hashlib.sha256(data).hexdigest() == row['input_sha256']
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    print('verified', dest.name)
PY
```

## CPU推理和结构修复

```sh
python cpu_inference.py --ids 8333_ori --weights /path/to/model.pth --output rerun-cpu
python ../../repair_meshflow.py --input rerun-cpu --output rerun-cpu-repair --topology closed --no-preview
```

第二条命令若返回1，应检查输出中的 `repair.json`/`report.json`：它表示候选未通过验收，不等于进程崩溃。候选用 `failed-candidate-*` 命名保存。模型文件每次读取前会校验完整SHA；首次加载成本不包含在编码解码耗时里。拒绝覆盖同名已存在样本，重跑请更换输出目录。

可用 `--ids 2982_ori` 测试四足角色。8210和1347的输入含开口或非流形，不要强制套用closed修复。当前只验证MeshVAE CPU推理，完整DiT尚未CPU实测。

## 其他脚本与对照限制

- `diagnostic.py` 是原Colab诊断脚本，工作目录固定为 `/content/meshvae-public-characters`，权重位于 `/content/meshflow-official-bundle/model.pth`；不直接作为本地CPU入口。
- `evaluate.py` 和 `cpu_compare.py` 读取原实验的 `result/repair/cpu-result/cpu-repair` 目录，生成五视图和独立指标；没有这些既有结果时不会自动发起训练或推理。
- `input-manifest.json` 是推理前固定的5件名单；源/预处理输入审计一起保留，不按结果挑选成功样本。
- 设置全局seed42并未固定trimesh5.2内部Generator；官方padding调用未传seed，也未保存本轮topology输入。因此CPU/GPU还有随机padding与库版本差异，不能把差异全部归因于精度或设备。严格消融须先缓存并复用同一份topology输入。

历史本机结果包 `/mnt/meshvae-public-characters-reviewed-20261128-v2.zip` 及网格、权重均不提交Git；本目录保存独立重跑所需的自有脚本、配置和来源记录。
