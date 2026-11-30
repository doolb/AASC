# 迷途猪启动与继续存档伪代码

## 2026-11-27 网页原地切关增量（用户已确认，先更新伪代码）

```text
InternalTarget = { url: 入口地址, campaign, id: 运行中关号 }，只存当前标签页的 sessionStorage
LevelRequest = { generation, abortController }，最后一次请求拥有提交与解除暂停的权利
LevelScene = { rootGroup, scenery, grass, models, particles, markers, cages, dispose }
一次性启动 → 解析外部链接和存档 → 创建 renderer/相机/HUD → 只注册一组输入和计时器
游戏内上一关/下一关/选关/切换关卡套/开启旅途 → requestLevel(目标)
    校验关号/关卡套 → 增加请求代次 → 中止上次加载 → 标记切关暂停
    获取 JSON → 校验地图与参考步骤 → 只有最新请求可提交
    三维视图先在离屏对象组准备新地图，失败释放候选资源并保留旧地图
    模型工厂登记每只动物的拾取盒几何/材质、提示叉号两根杆的几何，含已离场动物，释放不能只遍历当前可见对象
    准备成功 → 取消旧动画 → 替换场景地图对象组 → 释放旧模型/草地/粒子/地景
    保留 renderer/相机对象/主 canvas/HUD/音频/季节/天气/时段/质量设置
    清空旧动物索引/运动队列/撤回栈/提示缓存/炸弹累计时间 → 创建新关起点
    若新关介绍保持暂停 → 允许一次 dt=0 的地图首帧绘制，弹窗后方立即显示新地图且不推进计时
    更新关号/套名/规则/标题/导航按钮 → 保存当前目标和棋盘 → 直接进入游戏并按 JSON 提示
    全程不写 location/history，不重载页面，不重新显示加载封面
    请求失败 → 恢复原关导航与可操作状态 → 页面内说明失败，允许再次选关
    旧请求迟到 → 丢弃结果，不能解除新请求的暂停或覆盖新地图

导航处理器每次读取当前关号，不捕获首次启动的关卡索引
刷新当前页 → 同标签页中与入口 URL 绑定的内部目标且匹配有效存档时恢复最新关
    普通外部导航/不同 URL → 仍以明确链接目标优先，不被旧内部目标覆盖
    刷新后仍先显示开始菜单；继续恢复最新已提交棋盘
工坊生成分享 URL、显式二维模式跳转 → 保持既有兼容行为，本次不改变分享链接协议
```

验证：2D/3D 连续切关、选关、通关下一关、关卡套切换与从菜单新建均无页面导航；
URL/主 canvas/renderer/相机/HUD 身份不变；地图尺寸、同编号不同动物、笼子和鸭子正确更新；
快速请求仅最后一次生效；加载失败保留旧图；刷新继续最新关，外部指定链接仍优先；
新关介绍、撤回、计时和辅助不会继承前关。实现后同步记录实际测试结果。

用户已确认方案与菜单名称，已先维护本节再完成实施，并通过配套自测。加载期间不写关号或覆盖继续记录，真正进入游戏后才保存。

## 已有声明

- app：createState、cloneState、render、apply、undo、seek、goLevel、setBusy、activeOverlays。
- 主视图：createView3D、ready、setLevel、共享 canvas；创作：createWorkshop、openEditor、草稿、本地恢复与模式退出。
- 偏好：pig3d.campaign、pig3d.level.套名；关卡 JSON、版本 1 分享链接与 intro 已读记录。

## 新增定义

```text
GameName = 迷途猪
MenuLabels = { newGame: 开启旅途, resume: 继续旅途, editor: 迷途工坊 }
Startup = { phase: loading/ready/entering/game/editor/error, target, milestones, error }
LaunchTarget = { source: explicitLink/checkpoint/newGame/editor, campaign, levelId, customMap }
Checkpoint = { version, levelIdentity, campaign, levelId, customMap, committedState, cursor, savedAt }
CommittedState = { pigs: [编号, x, y, 已离场, 炸弹计数, 倒计时], ducks, failed }
LaunchIntent = { targetUrl, action, expiresAt, consumed }
LoadingArtwork = { sourceAsset, optimizedAsset, desktopPosition, portraitPosition, decoded }
EditorEntry = { origin: menu/game, preferDraft, emptyIfMissing, returnTarget }
```

## 操作流程

```text
初始 HTML → 关键隐藏规则屏蔽游戏与 2D 控件 → 立即显示迷途猪加载封面 → Startup.phase = loading
启动 → setBusy(startup, true) → 解析指定链接、继续存档和旧关号偏好 → 读取目标关卡并校验
背景图解码、数据读取、模块/皮肤准备、实际首帧完成 → 更新对应里程碑
需要的资源均已就绪 → Startup.phase = ready → 显示新建游戏/继续/编辑三个按钮
按钮可用性 → 无存档且无明确链接目标时禁用继续；加载中禁用全部入口

点击新建游戏 → 选择当前关卡套的第 1 关 → 创建初始状态 → 显示主游戏 → 解除 startup 暂停 → 按 JSON 显示开场介绍
点击继续 → 明确链接目标优先 → 否则选择已校验继续存档 → 旧版仅关号记录回退该关起点
    地图布局与存档兼容 → 恢复已提交棋盘与参考游标 → 显示游戏 → 解除暂停 → 按 JSON 判断介绍
    存档损坏或布局不兼容 → 不向引擎注入坏状态 → 页面内提示并允许重新开始
点击编辑 → 仍禁止游戏规则与介绍 → 优先恢复草稿，否则新建空地图 → 隐藏封面 → 进入主 canvas 编辑
    从菜单进入编辑再退出 → 恢复菜单及 startup 暂停；从游戏进入编辑再退出 → 恢复游戏

成功提交移动/撤回/重开/关卡切换/计时变化 → 保存版本化已提交状态 → 不记录过渡动画
    布局身份由规范化初始地图生成；恢复只接受原动物编号与允许的可变字段，检查整数/占格/鸭子子集/机关范围，离场数与剩余剪刀由状态重新推导
    恢复棋盘与步骤游标，不持久化关闭前的撤回栈；当前会话的撤回功能保持不变
    记录有长度上限，存储异常不阻断游玩；相同状态不重复写入
指定分享地图 → 优先显示该地图目标 → 不覆盖普通关卡的套/关号记录
内部普通关跳关 → 使用本文件顶部 2026-11-27 原地切关流程，不写 URL
工坊点击试玩或显式切到二维入口 → 写入绑定目标 URL、短时有效的一次性 LaunchIntent → 页面跳转
    试玩地址与当前分享地址完全一致 → 显式重载，确保不变地图也重新开始，并消费进入意图
新页面匹配且消费 Intent → 完成加载后执行已选动作，不重复等待菜单
    内部进入意图使用新布局起点；普通刷新或继续入口才尝试恢复匹配的棋盘记录
普通首次访问或手动刷新 → 无可消费 Intent → 仍停在开始菜单

加载失败 → Startup.phase = error → 在加载封面显示错误和重试 → 保持游戏隐藏与暂停
WebGL 不可用或显式 2D 模式 → 使用既有降级能力 → 仍先显示同一开始菜单
存储不可用 → 不阻断新建/编辑/链接游玩 → 继续按实际可用记录确定状态
```

## 验证边界

- 延迟 CSS、模块、关卡与图片响应，验证第一帧不出现 2D 棋盘或操作栏，未就绪按钮不可点击。
- 新建/继续/编辑分别进入正确目标；存档往返恢复动物、鸭子、锁、笼、炸弹和步骤游标，菜单期间计时不推进；损坏/旧版/不兼容存档安全回退。
- 指定关号与分享链接优先于旧存档；内部切关不导航且不重复菜单；试玩保持分享入口；手动刷新仍先菜单。
- 编辑草稿恢复、空地图、退出回菜单，与原有游戏内编辑退出回游戏的路径均验证。
- 320/390 竖屏、568 矮横屏、桌面无超框；图像主体和标题/按钮可读，原有 3D 风格与共享 canvas 行为保持。
- 无 WebGL、无存储、加载失败与重试覆盖；完整关卡/创作/3D 回归配套调整初始菜单交互，不跳过关键断言。

实现映射：入口与暂停在 `app.mjs`，阶段/菜单/进入意图在 `startup.mjs`，记录校验在 `progress.mjs`，草稿/返回目标在 `workshop.mjs`，皮肤后首帧就绪在 `3d/view.mjs`。自测入口为 `npm run test:pig-startup`，并配合原有五组猪关卡回归，共 136 项通过。

## 暂停返回菜单增量

```text
手动暂停 → 返回主菜单 → 先设置 startup busy → 取消未提交过渡 → 保存最后已提交棋盘
    playing = false → 标记当前目标已有游玩历史 → 显示菜单 → 再移除暂停 busy
继续旅途 → 保留当前棋盘及本会话撤回栈 → 恢复可操作计时
开启旅途 → 当前目标即使已在第 1 关也创建新起点，不能复用已走过的棋盘
详细暂停、自动指路与卡死恢复 → 参照 pig-game-assistance.md
```

## 网页原地切关实现与验证映射

- `app.mjs`：fetchLevel / goLevel / adjacentLevel / switchCampaign / updateLevelPresentation / readInternalTarget；请求代次、AbortController、地图状态重置与刷新入口绑定。
- `3d/level-scene.mjs`：候选地图资源组及清理；`3d/view.mjs`：setLevel、零时间首帧、复用环境与渲染对象；`3d/models.mjs`：包括已离场动物的拾取盒和两段叉号几何均登记释放。共享纹理库与 Three 全局 Sprite 几何不由地图释放。
- `index.html` 入口与新地图模块版本为 `20261127a`，`scripts/serve-pig-level.js` 白名单包含新增模块。显式二维显示切换与工坊分享仍使用旧的一次性进入协议。
- 五组自测全部通过：`test:pig-web` 119、`test:pig-web-navigation` 3（父流程与两个综合子流程）、`test:pig-animation` 1、`test:pig-startup` 4、`test:pig-3d` 6；导航状态/真实介绍/迟到请求/失败恢复/资源稳定/画布身份/旧动画取消均覆盖。
