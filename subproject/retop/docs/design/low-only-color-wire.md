# 单档低模彩色布线

用户已确认基于low-only.html，默认500三角面，只保留面数设置。以color-wireframe-four-views.png作为视觉参考，从原始几何和UV生成真实可导出低模，保主轮廓并把细节尽量交给贴图。复用已有减面与UV算法，不承诺生成图所示四边形走线完全重现。

新增仅单档启用的低损伤工作副本修复、颜色烘焙抗锯齿、真实网格线四视图输出和ZIP打包。原高模与原贴图不修改。导线不烘焙进颜色图。输出报告保留修复量、三角数、UV与投射命中数据。失败阶段明确提示，已成功几何继续可导出。

## 已实施与实测（2026-11-27）

独立low-only.html仍只生成低模，默认500三角面，只有面数一个生成参数。新增low-source-repair.js受限修复，low-budget.js近共面凸三角对合并，texture-transfer.js可选2×覆盖子采样（单档启用、旧默认不变），four-view-renderer.js真实多边形线段及深度遮挡。页面新增视角按钮、默认彩色线框、四视图PNG和OBJ/MTL/PNG/UV/报告ZIP导出。Worker几何阶段释放逐角属性，烘焙时重读原文件，不向主页面复制完整高模。

原令牌OBJ+PNG在真实Chrome离线页面通过：500三角、344顶点、465多边形（35四边面）、37 UV岛；工作副本去除25冲突面、拆分219顶点扇，冲突面删除面积占0.0025015%；颜色子采样1317158次命中、0遗漏，法线转移仍100次未命中并沿用回退。原文件SHA256不变，浏览器无脚本错误。输出artifacts/lingpai-low-color-web-2026-11-27/，包含low-model.zip、low-color-wire-four-views.png、low.obj、low.mtl、low-color.png及browser-report/result-report.json。

耗时575.879秒，包含后台残留只读Git扫描造成的严重内存竞争，不作为正常性能基准。此前自动化默认180秒协议等待超时，延长后完成；清理时仅终止已确认父进程不存在的只读git diff残留，未修改仓库数据。

视觉检查：绿色玉石、金色令字、正背装饰保留，真实线框可见；仍以三角面为主，顶部/侧边棱角明显、局部细长面与文字边缘失真未完全消除。8个边界环意味着不是封闭实体。未声称达到参考图整齐四边拓扑或可直接量产质量，保留美术复核项。

测试：low-color-wire、texture-supersample、texture-transfer、low-budget、low-only、four-view及真实浏览器low-only/four-view回归；实际导出OBJ重新解析确认有效拓扑、三角预算、四边面和UV完整，PNG1024²与MTL相对引用正确。

## 2026-11-30 Git 合并兼容

将远端 master 更新与本机单档低模流程合并；保留 `prepareWorkingSource` 与 `processLow` 导出及远端其余接口。原模型只读与候选验收边界保持原设计，未增加功能。
