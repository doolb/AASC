# 迷途咩命名、加载画面与开始菜单

## 2026-12-26 启动插画的 Spine 动画（已实现）

网页加载和开始菜单共用一幅牧场插画。用户确认以现用 [正面挥手图](../../web/pig-level/assets/startup/mitu-pig-loading-v1.png) 为底稿，保留角色造型、色彩和构图。人物、羊、风车与风景已合并，原画为 1344 × 756。备用的提裙图不参与播放。

参考 [Live2D Forge](https://live2d-forge.pages.dev/) 的单图分层、补齐遮挡区和静止姿势对照流程。其[项目说明](https://github.com/pengx17/live2d-forge)使用 K2D2。本方案按 Spine 的 [JSON](https://esotericsoftware.com/spine-json-format) 和 [图集](https://esotericsoftware.com/spine-atlas-format) 格式组织骨骼、插槽、附件和时间线，资源随网页本地加载。

| 对象 | 动作 | 验收重点 |
| --- | --- | --- |
| 少女 | 双脚站稳，胸肩轻呼吸，偶尔眨眼、挥手，发梢和裙摆随动作稍后摆动 | 手腕、颈部无断层，原画五官清晰，手后无残影 |
| 羊群 | 前景羊错峰抬头、动耳，吃草的羊小幅点头 | 羊身落地，后方草地完整，避免全群同步 |
| 右上风车 | 叶轮绕轮毂连续转动 | 支架固定，循环处不倒转或跳帧 |

首屏立即使用原 WebP。动态资源独立准备，首帧绘制成功才切换。菜单文字和按钮仍为 HTML，动画不接收点击。进入游戏或编辑、切后台时停止绘制整幅牧场，返回菜单只恢复一条动画循环。按用户对局域网页面的反馈，立绘默认播放，不读取系统“减少动态效果”或关卡提示开关，也无需用户手动开启。资源不可用时保留静态图。此规则不改变棋子移动、场景过渡等原有动效偏好。沿用横竖屏等比裁切，优先让人物的脸和挥手动作清晰可见。关卡内的三维角色、场景风车、微信小游戏、进度和计时规则保持原样。

人物的肩、肘、腕分别有动作轨道，眨眼由睁眼、闭眼两个附件配合眼睑缩放实现。两只卧羊和四只食草羊的头部按各自节奏活动，远处的白色小点保留在背景层。叶轮每 12 秒顺时针转一圈。整幅场景共用一套 Spine 4.2 骨架和 `idle` 时间线，含 36 根骨骼、38 个插槽、39 个区域附件。原图和角色轮廓沿用现有素材，只对移动后露出的遮挡区及闭眼表情使用补绘。

首屏样式在 HTML 内统一设置静态图与画布的等比裁切。宽高比达到 3:2 时向右取景，1280 × 800 也能看到完整的叶轮。较窄窗口优先保留人物和近处吃草的羊，390 × 844 和 320 × 568 竖屏的右侧风车在视口外。居中标题根据顶部安全区调整字号，给头顶发梢留出空间。高度小于 500 像素时将标题缩小并放在左上角，避免 568 × 320 横屏挡住眼睛或手。菜单下边距避开系统手势区。

`startup-spine.mjs` 使用独立 Canvas 2D 播放这套资源的单页图集、父子变换、贝塞尔曲线和附件切换，不增加生产依赖，也不占用三维画布。若后续改用网格、约束、旋转裁切或多页图集，须同步扩展读取与渲染逻辑。

整幅牧场仅在网页加载页和主菜单显示。[三维提示条](pig-game-assistance.md)复用同一套数据绘制透明半身像。详见[启动伪代码](../spec/pig-game-startup.md)、[原画分层](../task/20261226_迷途咩启动插画Spine动画.md)和[自动播放与三维提示](../task/20261226_迷途咩立绘自动播放.md)。

## 2026-11-27 普通网页游戏内原地切关

用户已确认：上一关、下一关、选关与原版/新版切换仅刷新地图，地址栏保持不变。新建旅途同样走原地加载，首次加载菜单和外部关卡/分享入口保持兼容。只替换地图资源，复用主 canvas、renderer、相机和 HUD，保留环境与音频设置；关卡状态、撤回、自动提示和开场介绍按新关重新初始化。刷新后继续最新内部目标，而新的外部链接仍以链接目标优先。

需求属于 L5 状态流转，下放为 L4 的加载/校验/提交/失败恢复流程。清晰度高，主要风险为旧请求覆盖新关、监听重复、旧动物编号复用和 GPU 资源积累；通过请求代次、中止加载、一次性绑定和离屏准备后替换释放控制。具体伪代码见启动 spec 增量，任务与自测记录在本次 task。状态：已完成本地实施与五组相关回归，尚未发布本次修改。

## 需求与边界

- 用户要求将网页游戏名改为“迷途咩”，绘制 loading 图；打开先显示加载画面，资源就绪后显示“新建游戏”“继续”“编辑”三个按钮，点击后进入游戏或编辑，不在启动期间露出旧 2D 棋盘和操作栏。
- 保留当前牧场画风、卡通按钮、主 canvas、原版/新版关卡、四格模式、编辑草稿和版本 1 压缩地图链接；原有 URL 路径与存储键保持兼容。历史原游戏取证文档不作为网页品牌改名的对象。
- 状态：用户已确认完整方案和三个名称，启动逻辑已完成，136 项自测及桌面/手机视口画面检查通过；尚未对外部署。

## 交互方案（已确认）

- 菜单名称（2026-11-26，用户已确认）：新建游戏 → “开启旅途”，继续 → “继续旅途”，编辑 → “迷途工坊”。三个标签均为四字，前两项直接表达开始/继续，编辑入口呼应游戏品牌与创作工坊；功能语义与下方流程不变。

- 首帧即显示加载图与“迷途咩”，以 HTML/CSS 保证主游戏与 2D 控件在加载 CSS/脚本前不会闪出；资源加载阶段禁用菜单按钮。加载状态按实际阶段更新，不使用假进度。
- 游戏资源与首帧准备完成后，在同一张背景上显示三个按钮，保持既有奶油色、木色和绿色按钮风格。名称、进度和按钮为可访问的 HTML，不烘焙进位图；桌面与手机采用适配布局。
- “新建游戏”：从当前所选原版/新版的第 1 关开始；不删除另一套关卡记录或编辑草稿。
- “继续”：恢复上次关卡和已提交的棋盘状态；已有旧版记录仅含关号时兼容恢复该关起点。既无存档也无指定目标时按钮禁用。URL 明确指定关卡或分享地图时，继续优先进入该链接目标，不以个人存档替换目标。
- “编辑”：优先恢复已有草稿，无草稿则新建空地图，进入现有主 canvas 编辑模式；从开始菜单进入编辑后退出返回菜单。正常游戏内打开编辑仍退出回到游戏。
- 选择前暂停游戏输入、计时炸弹及音频，开场介绍延迟到真正开始游玩后显示；编辑入口不触发关卡介绍。关卡内切换使用原地地图替换，不改变 URL 或重复菜单；分享地图试玩及显式切到二维入口保留一次性进入意图；首次访问和手动刷新仍先经过加载与菜单。同一分享地图不作修改而再次试玩，也必须重新初始化，不能停留在编辑模式。
- 继续存档按版本和地图布局校验，拒绝损坏或不兼容的棋盘数据并提供可恢复路径；加载失败在启动画面显示错误和重试，不露出未准备好的棋盘。禁用 WebGL 或显式 2D 入口也先经过同一菜单。

## 需求评审

- 主等级 L6（游戏品牌、启动显示、菜单入口与存档契约），次等级 L5（加载→就绪→选择→进入的状态流转），建议下放至 L4。
- 强证据：改名为迷途咩、绘制 loading 图、提供新建/继续/编辑按钮；中证据：加载完成后显示按钮、点击才进入。主等级权重 9、流程权重 4，邻层一致系数 0.9，置信度 9/13×0.9=0.62。
- 清晰度 24/25、证据 20/20、完备度 18/20、风险 18/20、L4 可落地 15/15，共 95 分；方案可开发，已按 AGENTS.md 告知方案并获得用户确认。
- 下放动作：声明启动状态、资源里程碑、一次性进入意图和继续存档，再串联启动隐藏、加载、按钮选择、状态恢复及失败回退。
- 风险：首帧闪出旧 UI、菜单期间计时、旧存档损坏、链接目标被存档覆盖、内部跳关重复弹菜单、图片拖慢首屏。分别以关键隐藏样式、统一 busy 状态、版本/布局校验、链接优先级、消费一次的进入意图和资产压缩/预加载验证控制。

## Loading 图片资产

- 工具：内置 `image_gen.imagegen`，单张新生成，非 CLI；未使用 API key。
- 已保存：`web/pig-level/assets/startup/mitu-pig-loading-v1.png`；保留生成原件；网页使用同尺寸 WebP（150508 字节，约 147 KiB），由 ffmpeg 仅做格式编码，已更新白名单与预加载。此处只保存插画，游戏名与按钮由代码绘制。
- 已检查：主体为牧场中的粉色小猪与曲折小路，木栅栏、花草、远处农舍与暖色天空延续既有画风；无文字、水印或烘焙 UI；中央主体适合手机裁切，上下留出标题与按钮区域。

编码命令（在子工程根目录执行）：

```sh
ffmpeg -i web/pig-level/assets/startup/mitu-pig-loading-v1.png -c:v libwebp -quality 85 -compression_level 6 web/pig-level/assets/startup/mitu-pig-loading-v1.webp
```

### 最终生成提示词

```text
Use case: stylized-concept. Asset type: loading-screen and main-menu background illustration for the cozy browser puzzle game 迷途咩. Primary request: draw polished original key art matching an existing hand-painted low-poly 3D pasture puzzle game: a charming plump pale-pink pig with short legs, rounded snout, floppy triangular ears and a small curly tail, pausing at a gently winding path among rustic wooden pasture fences, suggesting it is finding its way home. Scene/backdrop: lush soft green meadow, rounded leafy trees, small white daisies, weathered brown timber fences and warm distant rolling hills. Style/medium: storybook gouache colors translated into soft rounded low-poly 3D forms, subtle painted textures, warm golden daylight, gentle ambient shadows, inviting playful mood, consistent with a handmade farm puzzle game. Composition/framing: wide landscape 16:9 artwork, hero pig near the central 45 percent horizontally and middle 48 percent vertically, keep the pig and key path readable within a central portrait crop for phones. Upper quarter is calm airy light sky and soft distant foliage with generous uncluttered space for an HTML game title; bottom quarter is visually quiet meadow for loading progress and three HTML menu buttons. Let the winding path and fence guide the eye toward the pig. Preserve clear silhouettes and depth, restrained detail, professional game splash art. Constraints: illustration only, no lettering, no logo, no watermark, no baked-in UI, no buttons or loading bar, no humans, no photorealism. Opaque background.
```

## 完成状态

- 已实现加载封面、三个入口、已提交棋盘恢复、旧关号兼容、链接优先、内部一次性进入、菜单暂停、编辑草稿/空图与返回目标、加载错误重试及 WebGL/存储降级。
- 六组脚本共 136 项通过：启动 4、规则 119、工坊 6、三维编辑 1、三维场景 5、动画 1。两套共 216 关的每个参考步骤均执行存档恢复校验。
- 页面在外部 CSS/模块延迟期间不显示旧 2D 界面；320/390 竖屏、568×320 横屏和桌面入口控件不超框，实际截图已检查。
- 恢复棋盘与参考游标，关闭前的撤回栈不跨刷新持久化；手机为 Chromium 设备/视口模拟，真实 Android/iOS 验收不在本次结果内。未部署公网。

## 游戏内返回菜单

暂停面板可返回开始菜单，保存最后已提交棋盘并保留本次会话的撤回栈；菜单期间冻结游戏。继续旅途返回当前棋盘，开启旅途始终创建当前套第一关起点，包括已经玩过的第一关。暂停界面与辅助行为见 [自由游玩与暂停设计](pig-game-assistance.md)。

## 网页原地切关完成记录（2026-11-27）

`app.mjs` 分离首次启动与异步切关，当前目标绑定同标签页入口以兼容刷新继续；`3d/level-scene.mjs` 管理每关资源，`3d/view.mjs` 复用画布/相机/HUD/环境，介绍暂停时仍绘制新图首帧。`3d/models.mjs` 补齐动物拾取盒与提示叉号资源的释放。快速选关只接受最后请求，失败保留旧图，旧动画/撤回/辅助状态不进入新关。

规则 119、导航浏览器报告 3（含两组综合子流程）、动画 1、启动 4、3D 6 全部通过。两套 216 关的每个参考步骤完成存档往返；第 48/61 关重复切图后第 48 关资源始终为 143 几何/12 纹理，页面异常为 0。390×844 竖屏截图复核保持既有风格，手机是浏览器视口模拟。证据在 `/home/as/.cache/pig-web-navigation-20261127/`。
