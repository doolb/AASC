# MeshFlow 输出三角面合四边面

在`subproject/retop/ai-mesh`运行。输入OBJ可以来自官方DiT生成、MeshVAE重建或已有结构修复，核心不依赖权重、PyTorch、Blender或GPU。不移动输入顶点，允许保留未匹配三角形和已有多边形。

```sh
python3 -S quadify_meshflow.py \
  --input /path/to/repaired.obj --output outputs/my-quads
```

输出目录必须不存在，产物为`mixed.obj`和`report.json`。OBJ保持源v/vt/vn声明、面角点索引、对象/组/材质/平滑状态。mtllib重定位为源资源的绝对路径，贴图未复制/烘焙；移动到别的机器仍需打包原材质与贴图。OBJ没有UV时不会生成UV。GLB/GLTF的三角导出不能作为保留四边面的交付格式。

默认条件：相邻三角形法线夹角≤8°；四边形各角距90°≤20°；最长边/最短边≤4；平面偏差和两对角线间隙各≤局部最大点距的0.002；UV共享角点及对角线插值差≤1e-5，法线共享角点差≤1e-6。各参数可配置：

```sh
python3 -S quadify_meshflow.py --input /path/to/repaired.obj --output outputs/my-quads-custom \
  --max-face-angle 8 --max-corner-deviation 20 --max-aspect 4 \
  --max-planarity 0.002 --max-diagonal-gap 0.002 --uv-tolerance 0.00001
```

这些阈值是保守起点，不保证高四边面比例。共享边必须恰好有两个相邻三角面；拒绝凹形、翻转和非法区域。确定性贪心配对不保证全局最优。显式s off/0处有折角则不合并，共面且法线一致的内部对角线可合并；需要无条件保留的共面硬边请使用保护文件。

可选`--protected-edges edges.json`：

```json
{"source_sha256":"源OBJ文件SHA256", "edges":[[0,2],[3,4]]}
```

顶点编号按源OBJ的v行从0开始。可选`--parts prediction.json`支持Qwen识别输出中的segmentation对象（source_sha256、source_order="obj-v-lines"、vertex_parts）。仅四个顶点均有相同非空部位标签时合并；不跨部位、不猜填未知标签。必须是当前输入OBJ的预测，不能把高模预测直接套在另一个低模上。

五视图使用已有matplotlib环境（不能加-S），高模只参与展示：

```sh
/mnt/retop-qwen-venv/bin/python quadify_meshflow.py \
  --input /path/to/repaired.obj --output outputs/my-quads-preview \
  --reference /path/to/source-original.obj --preview
```

生成`five-views.png`，每行正/侧/顶/背/斜，左原高模、中输入候选、右混合面结果。原件不修改，参考不参与候选选择。PNG是几何与线框比较，不是贴图/动画验收。

报告包括输入/输出SHA、配置、每组源三角面及去除共享边、拒绝原因、合面比例、坐标保持、导出回读、处理耗时和前后审计。原输入非流形/绕序/顶点link错误区域保留，input_has_topology_errors会标为true，不能把输出称作修复合格。对角线间隙是非平面风险指标，不是全表面Hausdorff距离；UV/法线角点保持也不等于所有软件重三角化后的插值完全一致。

**合并不减少顶点和三角等价数。**1000三角面最多配为500四边面，仍约等价1000渲染三角形。动画环线、全局自交与纹理烘焙另验收。

自测：`python -m pytest -q tests/test_quad_postprocess.py`。包括实际`python -S`独立命令及OBJ回读，已有三角编解码接口保持不变。
