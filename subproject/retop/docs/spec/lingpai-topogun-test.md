# TopoGun测试伪代码
```text
ZRemesh导出OBJ → 恢复原XYZ轴向 → TGS带UV/共享边/原高模引用
TopoGun打开 → 核对721点714多边形 → 原生整理与Conform → 另存TGS和OBJ
回读实际导出 → 统计面数及位移/拓扑 → 同机位五视图检查 → 记录仍存问题
```

## 实测
2026-11-27 完成TopoGun2.00 W32原生试验。使用ZRemesh初稿（外部转换轴向/TGS），721点、691四边+23三角=1405等价三角。原生全选顶点、Relax强度0.15自动Conform、另存lingpai-relaxed.tgs及Alias OBJ均完成。回读面数不变、49开口边、0非流形边，721点均移动，最大位移0.048453、P95位移0.003842。相同1435个顶点/面中心到原高模单向BVH抽样：P95误差0.009480→0.009039、最大0.075377→0.075501；不是双向Hausdorff或完整自交检查。源OBJ SHA不变。
视觉仅局部调整，顶部破口仍在；未补洞、未减面、未完成独立手工重拓扑。没有证据说明整体优于ZRemesh。原生截图topogun-preview.png；离线同机位正背侧顶斜视及原色重烘焙由Blender执行，不能称TopoGun烘焙。产物artifacts/lingpai-topogun-2026-11-27/，原生TGS引用同目录绝对路径reference.obj（ZIP未含大型参考，跨机需重新指定）。
