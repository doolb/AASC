# ZRemesher Pro令牌测试
用户要求测试已安装插件，正常授权操作QUADREMESH后端，原OBJ保留；目标250四边面以对比约500三角预算。新UV与原色烘焙，正侧顶背斜视检查；不修改插件及网页算法。截图401为updater更新检查错误，插件授权小立方体验证通过。

## 实测结果
2026-11-27 已通过正常授权调用ZRemesher Pro的QUADREMESH后端。最终目标250四边，实际691四边+23三角=1405等价三角，721顶点；49边界边、0非流形内部边。104.08秒含新UV、原色烘焙与多视图。首次运行673四边+36三角，但插件替换输入对象导致烘焙交接失败；改用独立副本后完成，结果存在运行间差异。导出重读面数及UV引用通过，原OBJ/PNG SHA不变。截图401来自更新检查，与本轮授权/计算无关。
视觉：边框和卷纹布线较Decimate连续，但顶部破口/局部黑色伪影明显，49开口边且超预算，不作成品替换。真实边线以mesh.edges构建，去除Wireframe材质虚假的四边面对角线。结果 artifacts/lingpai-zremesher-2026-11-27/comparison.png、zremesh-review.zip、review-actual-edges.blend。
