# ZRemesher Pro令牌实测
用户授权测试已安装插件，未修改插件代码。设计与伪代码见design/lingpai-zremesher-test.md、spec/lingpai-zremesher-test.md。
采用正常操作mesh.c4d_standalone_remesh，QUADREMESH后端，目标250四边、默认自适应及45度硬边。独立Blender5.2，原件单独保留，插件操作一次性副本。插件会替换输入对象，首次几何完成后交接失效，已修正测试副本处理并复测。
验证：授权小模型通过；实际面数/非流形/边界/新UV/烘焙/正侧顶背斜视/原SHA。风险：不保证目标面数或参考环线，原拓扑可能影响输出。无生产代码变更，无安装、提交、推送。性能记录真实耗时。

## 实测结果
2026-11-27 已通过正常授权调用ZRemesher Pro的QUADREMESH后端。最终目标250四边，实际691四边+23三角=1405等价三角，721顶点；49边界边、0非流形内部边。104.08秒含新UV、原色烘焙与多视图。首次运行673四边+36三角，但插件替换输入对象导致烘焙交接失败；改用独立副本后完成，结果存在运行间差异。导出重读面数及UV引用通过，原OBJ/PNG SHA不变。截图401来自更新检查，与本轮授权/计算无关。
视觉：边框和卷纹布线较Decimate连续，但顶部破口/局部黑色伪影明显，49开口边且超预算，不作成品替换。真实边线以mesh.edges构建，去除Wireframe材质虚假的四边面对角线。结果 artifacts/lingpai-zremesher-2026-11-27/comparison.png、zremesh-review.zip、review-actual-edges.blend。
