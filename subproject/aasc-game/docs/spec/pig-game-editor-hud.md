# 迷途猪物件快捷编辑 HUD 与独立暂停伪代码（已完成）

对应设计：../design/pig-game-editor-hud.md。用户已确认，按先更新本伪代码、再修改程序的顺序实施。

## 已有声明

- 创作控制器：draft、selected、history、commit、normalizeLevel、entityCells、setView、closeMode。
- 编辑场景：模型拾取、project/projectEntity、相机、选中覆盖格、共享 canvas/renderer。
- 游戏：togglePause、canRunGame、game-dialogs、主 HUD layout 与安全边距、2D 暂停入口。

## 新增定义

```text
SelectionHud = { entityRef, screenAnchor, visible, paletteOpen, availableActions, cageDimensions }
EditAction = { kind: rotate/replace/resize/delete, targetKind, axis: width/height, delta: -1/1 }
EditPlan = { candidate, nextSelection, changed }；非法候选抛出错误，由 HUD 显示
Anchor = { 左上格, 实际占格包围范围, 物件投影点 }
PauseEntry = { 独立左上, 最小高度: 48, safeInsets, modeVisibility }
```

## 操作流程

```text
默认选择工具 → 射线真实模型命中 → 直接保留物件类型和引用 → 同步 selected 与 HUD
    点中笼栏 → 选笼；点中笼内动物 → 选动物；专用笼工具保留范围拾取
    放置/擦除工具 → 继续现有明确行为，不因 HUD 改写放置意图
选中物件 → 读取类型和实际占格 → 生成可用动作 → 显示物件附近 HUD
    相机/尺寸/模型变化 → 更新屏幕投影 → 避开面板与安全区 → 仅位置变化时更新 HUD
    HUD 点击/滚动 → 消费事件 → 不向场景提交落点
    点击关闭 → 清空选择与 HUD；点空格 → 保留原移动行为并重新定位

旋转 → 基于左上锚格生成顺时针 90° 候选
    有朝向动物 → 更新方向与对应尺寸；带 shape → 对实际占格坐标旋转，再转回相对原 x/y 的 shape，保留非零偏移
    铁笼 → 旋转实际 cells；矩形笼 → 长宽交换；小鸭 → 不提供旋转
替换 → 显示目标类型列表 → 生成目标类型合法字段和默认参数
    位置与兼容尺寸保留；动物之间可保留编号；跨集合替换移除旧物件并创建目标集合项
    不兼容 shape 和旧机关参数清除；本次目标的选择引用随集合变化更新
笼尺寸 → 当前左上锚格、长宽、解锁数 → 横/纵按一格增减 → 矩形覆盖候选
    非矩形笼 → HUD 先展示尺寸工具将转为矩形的说明
    保留解锁数，允许覆盖动物；越界、非整数、超范围或其他笼冲突 → 报错保留原笼

候选 → normalizeLevel 与占格校验
    失败 → HUD 显示原因 → draft/selection/history 保持不变
    成功 → 现有 commit 保存一次撤销快照 → 替换 draft 和 selected → 更新模型/网格/HUD
撤销/恢复/新建/载入当前关 → 重校选择身份 → 关闭失效工具条与类型列表
切换模式/视图/退出/迟到加载 → 释放 HUD 订阅与局部状态，保留共享 canvas 和 renderer
草稿/试玩/分享 → 仍使用现有合法关卡与版本 1 压缩结构，不包含 HUD 状态

暂停入口 → 移出数量/机关行 → 独立左上，触区高度至少 48px
    桌面/横屏 → 使用左上安全区；窄竖屏 → 关卡栏让位，取景安全区同步调整
    2D/3D → 同一暂停动作与面板；菜单/创作/四格 → 按模式隐藏
    暂停/继续、P/Escape、环境/音频/倒计时与动画冻结 → 沿用既有逻辑
资源版本与模块白名单 → 覆盖新增模块及所有变更依赖
```

## 自测计划

```text
普通动物/小象/小鸭/铁笼 → 点选与可用动作符合类型
四次旋转 → 实际占格与方向恢复；越界/碰撞 → 地图和撤销栈不变
逐类型替换 → 字段合法、编号/选择正确、撤销能恢复，压缩链接往返不丢数据
笼横纵± → 一次一格；尺寸下限与地图上限、其他笼重叠、笼内动物和解锁数正确
真实模型与网格 → 同一结果；HUD 操作不额外放置/移动，拖动和多指仍不编辑
手机/桌面 → HUD、类型列表及独立暂停入口无超框；暂停入口点击可达且保持原画风
主 canvas 身份、模式归还、草稿/分享、旧关卡与暂停恢复 → 相关 npm 自测回归
```

## 实施补充

```text
编辑动作返回规范化 candidate、nextSelection，实际提交仍复用 commit；每个动作以映射分派
HUD 复用物件单独的屏幕锚点；3D 帧内只更新投影位置，网格按 DOM 格子定位；观察 HUD 尺寸变更后重新夹取布局
HUD 避开模式栏、浮动工具、可滚动网格区域，以物件上/下/左/右候选位置评分后夹取；主工具收起时仍保留选中 HUD
HUD 夹取边界与最大宽度读取 safe-area-inset 四边值，刘海及底部手势区域变化也使位置缓存失效
关闭类型列表优先消费 Escape；编辑退出仍沿用既有 Escape，不再额外切换游戏暂停
2D 暂停按钮移到 app 外的固定左上，3D 保留同皮肤独立 88×48 控件；竖屏顶栏下移并恢复原机关栏宽度
原有动作和草稿校验失败不修改选择；旋转/替换若候选与原图相同则不添加撤销历史
```
