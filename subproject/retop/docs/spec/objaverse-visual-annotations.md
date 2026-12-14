# Objaverse视觉标注数据流程伪代码

日期：2026-11-30。一次性数据标注与CPU诊断，没有新增产品代码或修改训练器。

```text
已有声明
  数据集 = 150份NPZ + provenance + train/val/test
  模型身份 = uid + source + mesh_sha256 + split
  原始语义 = name + categories + sampling_bucket

新增定义
  Annotation = 模型身份 + 原始来源许可 + 可读标签 + Review
  可读标签 = category + object_label + geometry_description
           + visible_parts_text + confidence + uncertainty
           + label_source(kind=ai_visual_review) + human_verified=false
           + per_vertex_parts=null
  Review = 完整预览 + 补充预览 + 风险标记 + 候选用途 + 重复候选

操作流程
  读取provenance的150个资产，按原顺序建立1至150号索引
  逐个计算源NPZ的SHA，对照provenance，失败则停止该资产处理
  在显示副本中居中并等比缩放，从五个坐标方向投影真实三角面
  保存逐件图和每10件的联系表，Codex逐件查看并记录可见结构
  对背景压缩主体的4件查看标识明确的小面片子集，保留完整图
  交叉核对原名，无法确认的名称、颜色和用途进入疑点
  部件只记录文字，不虚构顶点对应或分割结果
  对归一化并量化到五位小数的唯一顶点集合计算指纹
  相同集合只标重复候选，不删除资产，也不称完整几何等价
  语义候选 = confidence为high 且 category不在几何体/板片/场景组合
  形状描述候选 = confidence不为low 且 category不是场景组合
  保留原source与split，不将候选标记当作训练或金标准评估资格
  导出JSONL、CSV、静态HTML、统计与文件清单
  校验150条身份唯一、字段完整、划分120/15/15、预览存在和源SHA未变
  识别入口兼容 = false，人工金标准资格 = false
  后续接入需保留AI弱监督来源，不得替换成human/dataset绕过检查
```

字段以 `annotations.jsonl` 为准。original_metadata保留作者、许可和下载/查看地址；source相对于数据集根目录。完整预览使用原网格，zoom图仅供辅助。三角面深度排序显示不能证明没有自交或拓扑问题。

结果：150条标注、150张完整预览、15张联系表、4张辅助预览；高/中/低100/41/9，语义候选59、形状描述候选130。150份原模型哈希保持一致。无训练准确率或生成质量指标。
