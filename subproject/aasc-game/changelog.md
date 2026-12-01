### 鸢一折纸收拢与掀袋交互修复

- ✅ [2026-12-01] 修复向中心拖仍收不拢、纸袋难以掀到位和默认重叠边误选不同材料层的问题。
  - `coupled-fold.mjs`、`app.mjs` 使用起手固定的屏幕方向/行程；新增`collapse-guidance.mjs`及页面样式，显示抓角、目标圆环、进度与压实条件。支持回拖、分次接续；手机状态说明移入工具栏，避免遮住抬起的纸角。原材料几何、折轴算法与折痕数量保护保留。
  - `crane-guide.mjs` 修正收拢、掀袋及翻面后方向说明。新增`gami-collapse-browser.test.js`并接入npm脚本，更新几何和完整鹤测试。44项几何检查通过；鼠标/单指收拢、纸袋触屏接续及完整目测坐标掀袋回归通过。
  - 迭代视觉路线从首页白纸完成颈尾、头和双翼；按截图估计鼠标位置，折叠过程不读取材料坐标或私有投影，中途修复后正常刷新/继续，非最终版本一次无中断验收。证据`tmp/gami-collapse-visual-v2/45-crane-visual.png`及动作记录。最终完整投影回归通过（416秒、88面、独立颈尾双翼、刷新一致且页面/资源错误为空）；累计44项几何+6项相关浏览器通过，重复诊断不计数。发布结果另记。
  - 同步design/spec/task/todo/usage/self-test；独立静态站点不影响Offline打包输入，未修改Offline产物状态。
  - 运行时代码`cedca756`已推送master；31个静态文件/914135字节原子发布至 https://c.aasc.us/mnt/game/gami/ 。公网31文件及首页全部HTTP200，大小/SHA-256一致；公网单指掀袋接续与桌面连续折叠两项复验通过，重复用例不新增计数。视觉作品最终88面，无待提交折叠，正常刷新保持一致；真实Android/iOS设备尚未验证。
  - 清单SHA-256：`27e9c48856f30dff247afb5eb75e235cdeb79d6ed46a68a8cb02eae8011cef69`；旧版保留在`/home/as/a/game/gami.backup-gami-publish-interaction-20261201-gklg2ccx`。发布证据`tmp/gami-publish-interaction-20261201-gklg2ccx/`，公网操作证据`tmp/gami-public-repair-smoke/`。

### 鸢一折纸收拢交互修复方案

- ✅ [2026-12-01] 完成失败原因诊断与具体修复方案，待用户确认后修改运行时代码。
  - coupled-fold按纸角三维轨迹的屏幕距离反求进度，向中心拖不保证收拢完成；app松手reset后又被普通提示覆盖。已提出固定屏幕拖动方向/行程、可见目标与持续状态反馈，并保留原材料几何和压实检查。
  - 更新design/spec/gami-mouse-workflow、task/2026-12-01_收拢交互修复及todo；定义原失败动作、四角、回拖/接续、取消/刷新、移动端和完整视觉路线验收。本轮仅文档与诊断，无运行时代码修改或新发布，不记为缺陷修复完成。

### 鸢一折纸视觉使用验收复核

- ✅ [2026-12-01] 完成公网视觉定位复验，确认本次未折成千纸鹤，并更正此前自动化通过的适用范围。
  - 新浏览器从白纸开始，仅看截图和提示定位；四方向折痕成功，在第2步中心扶纸收拢卡住，四次拖动后“压实底形”仍disabled；取消恢复平纸有效。证据`tmp/gami-visual-audit-20261201/`，最终现场`20-collapse-long-drag.png`。
  - 先前v7依赖私有投影/材料查询定位，保留为几何/输入可达性回归，不作为视觉易用性通过。同步design/spec/gami-mouse-workflow、task/2026-12-01_折纸视觉操作复验、todo及self-test；收拢方向/目标反馈修正与完整视觉复验记为待办。
  - 未修改运行时代码或配置，未发布新版本；未运行精确坐标脚本替代本轮视觉任务，未宣称真实移动设备验收通过。

### 鸢一折纸单鼠标折鹤改造与发布

- ✅ [2026-11-30] 打通连续折叠、保痕展开、翻面和纸瓣选层，完成真实鼠标从空白首页到千纸鹤的完整路线验证。
  - 新增fold-session/crease-graph/flap-selection/edge-alignment/coupled-fold/petal-fold/crane-guide模块；调整app、scene、fold、held-fold、base-fold和鼠标/触屏入口。夹层辅助明确为层序和显示让位，非完整柔性接触物理。
  - 新增工作流几何与真实鼠标测试并接入npm脚本；43项材料/几何通过；完整鼠标v7约641秒通过，最终88面、独立颈尾和双翼、刷新恢复及页面/资源错误为空。另10项鼠标/触屏回归全部通过，合计54项唯一检查；诊断存档、筛选占位和重复复测不重复计数。700..999窗口增加侧栏取景避让，原纸四角可直接命中画布。
  - 同步design/spec/task/todo/usage/self-test，移除本轮实施待办，保留真实Android/iOS设备验收。独立静态站点不改变Offline APK打包输入，未修改Offline产物状态。
  - 运行时代码`e5b1285c`已推送master，30个静态资源/904360字节经完整校验后原子发布至 https://c.aasc.us/mnt/game/gami/ 。公网30资源及首页HTTP200、大小/SHA-256一致；公网鼠标连续折叠及触屏默认选层/折角保存两项复验通过，重复用例不增加唯一检查数。
  - 清单SHA-256：`69db955d648621b157ce06c5175aec10dea617eed44a00d5305964ef7c8c369e`；旧版保留于`/home/as/a/game/gami.backup-gami-publish-crane-20261130-2wzls7nz`。证据`tmp/gami-publish-crane-20261130-2wzls7nz/`及`tmp/gami-public-crane-smoke.log`。

### 鸢一折纸单鼠标千纸鹤流程审查

- ✅ [2026-11-30] 按用户反馈从公网首页以纯鼠标审查连续折叠，确认第一折压平成功、第二次对折纸形和折痕均不变，当前默认流程不能据此通过千纸鹤验收。
  - 未注入存档或预置折痕；页面异常0不代表使用任务成功。证据 `tmp/gami-crane-audit-20261130/`，包括真实鼠标轨迹脚本、状态对比及四阶段截图。
  - 新增design/spec/gami-mouse-workflow.md及task/2026-11-30_单鼠标千纸鹤流程审查.md，提出连续新折线、稳定纸瓣选层、临时扶纸、多轴收拢/花瓣折/内反折和鼠标可达翻面；完整鹤流程作为验收条件。同步索引、todo、ref和self-test。
  - 本轮仅完成审查与可实施方案，未修改运行时代码或发布；按AGENTS.md等待用户确认后开发，不将局部测试通过表述为能完成作品。

### 鸢一折纸慢处理触屏按钮去重修复

- ✅ [2026-11-30] 修复固定按钮处理超过800ms时，兼容点击误投解除按钮的问题，并重新发布外网。
  - `touch-controls.mjs` 改为本次触控已执行标记，在兼容点击消费或新指针/键盘输入时清理，无时间窗口；程序激活不消费标记。材料、存档和操纸逻辑未改变。
  - 新增慢处理浏览器回归并接入 `npm run test:gami`：2100ms同步阻塞复现旧版误解除，修复后通过，覆盖后续触控、鼠标、键盘、程序激活及滑动/取消。公网三项移动端流程全部通过，本轮共4项唯一检查；图标请求异常和主动中断的中间批次如实保留于self-test，不计为成功。
  - 运行时代码 `8e8a41d5`，23个静态资源/863624字节，校验后原子切换至 https://c.aasc.us/mnt/game/gami/ ，公网23资源及首页HTTP200且大小/SHA-256一致。清单摘要 `62380cdd970d3d6a7ece64a072df068e9b60787c59664d712addc8ff9d30ade7`。
  - 旧版保留于 `/home/as/a/game/gami.backup-gami-publish-fixed-20261130-dx4a6x9v`；证据 `/mnt/AASC/tmp/gami-publish-fixed-20261130-dx4a6x9v/`，含清单、摘要、最终浏览器日志和截图。
  - 同步design/spec/task/todo/self-test，已移除实施待办；fixture支持GAMI_TEST_URL并只归属游戏目录资源错误，主站图标取消不误计为游戏失败。独立静态网页不改变Offline打包输入，未构建APK；真实Android/iOS验收仍保留。

### 鸢一折纸触屏版本发布校验与回退

- ✅ [2026-11-30] 完成触屏版本公网上传与校验；发现交互验收失败后原子回退，外网继续使用原鼠标双手版本，本次新功能未保持上线。
  - 源码 `c2fb45c0`，23个静态资源、863292字节；暂存及公网资源和首页的大小/SHA-256全部一致。清单摘要 `4ff63c60d6f02e69406cecdc6c7ae63623e44e22fd680c4017ea3508e672057f`，地址 https://c.aasc.us/mnt/game/gami/ 。
  - 公网浏览器沿轴抬放/抹压/中断和固定限制后解除两项通过；多选固定连续复测失败。事件记录确认：固定按钮同步处理约2174ms，超出800ms去重窗口，浏览器随后将兼容点击投到解除固定按钮，导致固定立即被撤销。未将资源一致性等同于功能验收通过。
  - 通过文件集合及摘要校验后原子恢复原20资源版本；回退后公网20个资源及首页均HTTP 200且摘要匹配，资源总计837880字节。失败版本保留于 `/home/as/a/game/gami.backup-gami-publish-20261130-p1g2a0qd.failed-validation`。证据在 `/mnt/AASC/tmp/gami-publish-20261130-p1g2a0qd/`，含初测、复测、事件诊断、公网清单及回退记录。
  - 本轮仅执行发布、诊断和回退，未改动功能代码或配置规则；按纯发布例外仅更新changelog。按AGENTS.md代码变更前确认要求，已提出按手势去重、补慢渲染自测后重新发布的修复方案，等待确认。

### 鸢一折纸完整触屏操作

- ✅ [2026-11-30] 补齐手机/平板的多选、整组抬放、整纸拿起旋转、扶点及沿线抹压入口，无需键盘、右键或滚轮。
  - 新增 `touch-controls.mjs`，更新 app/hands-controls/selection-controls/index/style：多选松手确认、滑动/第二指防误选，抓纸与空白双指缩放按起手区分，换模式/失焦/切后台/视口改变取消未提交预览。固定点、材料预算和旧存档语义保持。
  - 触屏按钮直接处理有效松手并对合成点击去重，修复触控取消后的点击缺失及按钮禁用后合成点击误投邻近按钮。横竖屏安全区、动态高度、44px按钮与右侧横屏工具栏保证纸面可触摸。
  - 新增移动端浏览器自测，触控fixture以触屏进入工作台；37项材料/几何检查和7项浏览器流程通过，共44项唯一检查。长批次中断后仅补跑剩余3项并全部通过；初测事件问题与日志见自测记录。同步design/spec/task/usage/self-test/todo，移除实现待办，保留真实Android/iOS设备验收；本轮未发布公网或构建APK，独立静态网页不改变Offline打包输入。

### 鸢一折纸移动端适配方案

- ✅ [2026-11-30] 检查触控及多选实现，明确基础双指支持与完整移动端操作的差距，整理触控按钮、手势仲裁和布局适配方案。
  - 更新design/gami.md、spec/gami.md、todo，新增task/2026-11-30_折纸移动端适配.md；确认现有多选窄屏测试使用鼠标事件，需补真正触控输入覆盖。按项目规则等待代码方案确认，本轮未修改运行时代码、执行新功能测试或发布。

### 鸢一折纸点边多选与统一固定

- ✅ [2026-11-30] 增加外边与材料顶点混合多选、统一固定/解除固定和整组拖动，支持Ctrl/⌘、多选按钮及F/Shift+F。
  - 新增 `material-selection.mjs`、`selection-controls.mjs`，更新 app/hands-controls/grip-paper/scene/index/style。整边展开包含中间材料点并去重；固定点逆质量为零、拖动其他部分时保持原位，支持撤销和刷新；清空选区不解除固定。共享移动目标沿用材料与接触预算，选区跨活动折轴或包含固定点时提示调整。
  - 增加材料模型及真实画布多选自测，接入 `npm run test:gami`；37项材料/几何检查及5项浏览器流程通过，共42项唯一检查。同步 design/spec/task/usage/self-test，移除已完成todo。修复SVG隐藏属性未反射导致高亮不可见的问题，并校验标记尺寸/颜色及窄屏44px按钮；详细结果与初测问题保留在自测记录。
  - 独立静态网页不改变Offline打包输入，本次未构建APK或发布公网。

### 鸢一折纸纸边选择方案

- ✅ [2026-11-30] 检查已有材料边投影与双手抓取逻辑，整理默认操纸的悬停高亮、点击选边及整边拖动方案。
  - 更新 design/gami.md、spec/gami.md 与 todo，新增 task/2026-11-30_纸边选择.md；拟新增选边模块并接入 scene、hands-controls、app，必要时扩展抓取组约束和自测。按AGENTS.md等待方案确认，本轮未修改运行时代码、运行新增功能测试或发布。

### 鸢一折纸鼠标双手版本外网发布

- ✅ [2026-11-30] 发布鼠标优先双手操纸至 https://c.aasc.us/mnt/game/gami/ 。
  - 发布源码与已验证提交 `cbbce203` 一致，工作区基准 `af43ea10`；20个静态资源、837880字节，three.mjs以实际依赖文件发布。独立暂存上传、完整文件集合/大小/SHA-256校验后原子交换，公网20个资源全部成功读取且摘要一致，首页无查询参数同样一致。
  - 清单SHA-256 `9aaaefdf3b44b17ae8eda4cb594941cb626a56a0ab6993825c639e5b90423371`；旧版保留于 `/home/as/a/game/gami.backup-gami-publish-20261130-_3bl1fg6`。
  - 公网真实浏览器综合用例1/1通过：默认直接操纸、右键扶点、滚轮抬放、Shift拿起与Q/E旋转、材料保持、Escape/失焦回退、撤销/刷新以及旧底形存档接续；页面异常、失败请求和游戏资源HTTP错误均0。抓取及折形截图已复核；软件WebGL用例耗时约280秒，不作为真机帧率。
  - 证据 `/mnt/AASC/tmp/gami-publish-20261130-_3bl1fg6/`，包含清单、旧版清单、公网摘要、浏览器日志与截图。本轮为纯静态发布，按规则只更新changelog；未改变功能或配置规则、构建APK或修改Offline产物状态。

### 鸢一折纸鼠标优先双手操纸

- ✅ [2026-11-28] 按用户进一步确认改为鼠标优先：左键操纸、另一手自动扶纸，右键换扶点，抓取时滚轮抬放，Shift 拿起整纸、Q/E 转动，Alt 沿待压折线抹压。
  - 新增 `grip-paper.mjs`、`hands-controls.mjs`、`hands-view.mjs`，更新 app/scene/index/style；已有折痕使用材料抓点和长度约束联动，默认界面移除底形选择，精确工具收入设置。独立抓点不共享预设收拢进度，旧底形存档可接续。
  - 整体拿起只保存位置、高度和朝向，材料度量独立保存；支持松手存档、撤销、刷新、Escape/失焦回退、两指交接。同步几何与画布自测、design/spec/task/usage/self-test/ref，实施待办已移除，真实设备手感继续待验收。
  - 已通过33项几何检查和4项鼠标/触控/HUD浏览器工作流（37项唯一检查），完整结果见自测记录。当前为有预算的几何近似和采样接触检测，非任意纸形的完整软体物理。
  - 独立网页修改不改变 Offline 打包输入，现有发布状态无需额外标记；本轮未发布公网或构建 APK。

### 鸢一折纸真实手工交互与米字收拢

- ✅ [2026-11-28] 增加连续手工翻折、松手固定折轴与沿折线分段抹压；已有米字折痕的方纸可拿起、两侧向内收拢成双三角或双正方底形。
  - 新增 `hand-fold.mjs`、`base-fold.mjs`、`base-controls.mjs`，更新 `app.mjs/fold.mjs/held-fold.mjs/scene.mjs/index.html`。单指联动和双指共同控制同一收拢量，支持回拉、交接、中断回退、刷新恢复和撤销；按解析闭合解保持八片三角面边长及材料坐标。完成后压实可继续折叠。
  - 连续折角使用版本化存档；旧档沿用原解释。抹压只累计沿线滑过的区间，达到 97% 时提交；双底形达到 94% 后可压实。调整稳定取景安全区，避免操作区遮住抓取点。
  - 扩展 `npm run test:gami` 与几何、桌面、触控测试，新增独立截图和浏览器清理辅助。36 项唯一检查通过：完整串行回归先 35 项通过，吸附标记像素检查恢复原分辨率后定向补验通过；三个视角中心误差均小于 0.12px，详见自测记录。
  - 同步 design/spec/task/usage/self-test，已移除实施待办，保留真实手机手感与性能验收。此为两种基础底形的解析联动，不是任意纸形软体模拟；本轮未发布公网或构建 APK，独立网页不影响 Offline 包标记。

### 迷途猪水彩UI连续昼夜插值

- ✅ [2026-11-28] 网页、四格样板与小游戏水彩UI跟随真实场景时间插值，移除48档颜色量化与日夜阈值换图，保留水彩纸面风格。
  - `ui-theme.mjs/css` 连续环形采样与缓存日/夜材质混合，黄昏覆层保护小字对比，无图像混合能力时用连续纯色降级；`holo-ui.mjs` 使用原帧最多15Hz提交。小游戏 `hud.mjs/view.mjs` 在原Canvas合成缓存纸面，令牌变化才重绘/上传，暂停冻结；版本入口统一20261127c。
  - 更新UI时间/纹理/布局与小游戏浏览器自测，新增 `pig-ui-time-browser.test.js`、测试浏览器清理辅助及测试脚本入口。UI9项、小游戏20项唯一检查通过（保留已通过结果并定向重跑，详见self-test）；24576密集相位、真实混色最低正文对比4.511612、CSS/Canvas十相位RGB误差最多2、缓存最多8组、暂停/四格归还/资源稳定均通过。修正测试等待与/tmp共享内存配额问题，未放宽可读性和功能断言。
  - 以AppID `wx4ed258f4b50d9aad` 重建本地小游戏，108新版、3618688字节，game.js SHA-256 `fde578d6f214bc88de306c6006a748a8cf05f22c7b63faeaba6e52ed35a2ff99`。同步design/spec/task/todo/usage/README/self-test，完成项已移除；证据 `/home/as/.cache/pig-ui-time-20261127/`。
  - 本轮未提交、发布网页或上传微信，公网仍为20261127b；未涉及APK/Offline产物。真实手机及广告验收仍按外部待办处理。

### 迷途猪UI时间插值方案

- ✅ [2026-11-27] 确认水彩背景由程序生成并缓存，定位48档相位量化、日夜配色阈值与纹理直接替换造成的跳变；用户明确希望跟随场景时间插值。
  - 更新统一UI design/spec/todo，新增 `docs/task/2026-11-27_UI按昼夜时间连续插值.md`；计划网页/四格与小游戏共享连续dayPhase，插值颜色和日夜纸面权重，不逐帧重算材质，覆盖午夜/黄昏、正文对比、缓存与模式恢复。等待具体文件方案确认，未修改运行时代码、重新构建或发布。

### 迷途猪小游戏真实AppID构建

- ✅ [2026-11-27] 使用用户提供的 `wx4ed258f4b50d9aad` 执行 `PIG_MINIGAME_APPID=wx4ed258f4b50d9aad npm run build:pig-minigame`，重新生成 `dist/pig-minigame`。
  - 已核对 `project.config.json` 的AppID与 `compileType=game`，构建清单 `appidConfigured=true`；108个新版关卡、主包3617750字节，game.js SHA-256仍为 `eedb513c65489d0b8921194789eed803932b8e2e1d4b31234cd9ad01ec711ab3`，与已通过24项相关自测的游戏代码一致。广告位尚缺，`adConfigured=false`；未上传微信平台。
  - 微信工具安装诊断通过（2.02.2608080），使用 `wechatide-skill` 检查连接时自动发起Codex授权，但返回 `CONNECT_ERROR: wait WechatIDE authorization timeout`，未能自动打开工程或进行原生验收。证据 `/home/as/.cache/pig-minigame-appid-20261127-3o09fnfh/`。
  - 本轮仅通过已有构建参数配置产物，没有改变源码或配置读取规则；按纯构建例外只更新changelog。后续构建仍需传入该AppID参数，默认游客行为保留。

### 迷途猪小游戏同步切关动效

- ✅ [2026-11-27] 小游戏同步网页物件缩放、季节粒子与UI轻淡入，重新构建本地微信工程。
  - `minigame/pig-game/session.mjs`、`view.mjs`、`game.mjs`：候选地图先准备，120ms退场/320ms错峰入场，交换点同步提交，结束再显示介绍；规则冻结、后台不补算时间、旧请求取消与最新目标优先，保留首次自动开始/继续、广告和一次卡死回退。`hud.mjs`用Canvas透明度/6px位移同步触区；`platform.mjs`读取可用低动态偏好，`compat.mjs`仅模块内补齐取消原语。
  - 更新三组小游戏测试，`npm run test:pig-minigame` 20/20及共享动效4/4全部通过。真实过渡7帧、两阶段取消、后台80ms/80ms、粒子最多10和四种视口通过；同图几何93/93/93、纹理9/9/9，页面异常0。无DOM且缺浏览器取消API的wx宿主实际绘制并保存最新第3关，未污染宿主全局。
  - 已生成 `dist/pig-minigame`，仅108新版、主包3617750字节；game.js SHA-256 `eedb513c65489d0b8921194789eed803932b8e2e1d4b31234cd9ad01ec711ab3`。同步design/spec/task/todo/usage/README/self-test，完成项已移除；证据 `/home/as/.cache/pig-minigame-transition-20261127/`。未提交、上传微信平台或重发网页，无APK/Offline产物变化。

### 迷途猪小游戏切关同步方案

- ✅ [2026-11-27] 检查小游戏独立会话、Canvas HUD与主帧循环，整理同步网页缩放/季节粒子/UI淡入的具体方案。
  - 更新小游戏design/spec及todo，新增 `docs/task/2026-11-27_小游戏同步切关过渡.md`；明确复用纯物件时间线、低画质最多10粒、Canvas HUD无DOM动画、交换点提交/冻结/介绍/取消，以及无DOM宿主和构建验收。按项目规则等待用户确认具体改动方案，未修改运行时代码、执行新功能测试或重新构建。

### 迷途猪切关过渡外网发布

- ✅ [2026-11-27] 发布 `20261127b` 至 https://c.aasc.us/mnt/game/pig-game/ ，包含信息卡无滚动条与物件缩放、季节粒子切关效果。
  - 267 个静态文件、10720634 字节，独立 staging 上传并完整校验文件集合、大小和 SHA-256 后原子交换；公网267个资源全部 HTTP 200、摘要一致，无查询参数首页一致。旧版备份 `/home/as/a/game/pig-game.backup-20261127b-9cb8a2d2d446-1795749364706461478`。
  - 发布源为已验证工作区快照，manifest SHA-256 `9cb8a2d2d446a11d64e011a0fc86502fee25fb9efb146373ee8a33d7b2230394`，基准提交 `60403a60e443b9fb00a8373793f8f059cb1cfa96`。线上真实浏览器采样7个过渡帧，确认出入场中间比例、错峰与粒子，地景比例保持1，过渡期间暂停；减少动态效果无物件缩放/粒子。
  - 实际动物点击、连续上下关/选关、第二关介绍、原版/新版切换、冬/雨/固定夜间、暂停/继续与刷新恢复第5关通过；内部导航0，URL/canvas/renderer/camera/HUD保持不变。手机信息卡滚动条为none、顶部按钮在界内；桌面、390×844竖屏、568×320横屏截图已复核，页面异常/请求失败/HTTP错误均0。
  - 证据 `/home/as/.cache/pig-publish-20261127b-1d3hql81/`。本轮为纯静态发布，按规则只更新changelog；未提交、构建APK或发布微信小游戏。

### 迷途猪信息卡与切关过渡

- ✅ [2026-11-27] 隐藏关卡信息卡滚动条，增加动物/道具缩放、错峰回弹与季节水彩粒子切关过渡，UI轻微淡入位移，保持现有水彩风格。
  - 新增 `3d/level-transition.mjs`，更新 `app.mjs`、`3d/view.mjs`、`3d/holo-ui.mjs`、`3d/particles.mjs`、`3d/level-scene.mjs` 与 `ui-theme.css`：正常约440ms，背景不缩放；统一交换点提交棋盘/HUD/存档，过渡冻结时钟，支持取消还原、二维降级与减少动态效果，低/中/高粒子最多10/20/30。长标题有限换行并保留完整名称，设置/选关必要滚动保留。
  - 入口/相关模块缓存为 `20261127b`，更新静态白名单，新增 `test:pig-transition` 与动效单测/浏览器用例；动效4项单测+1项真实WebGL、规则119、原动画1、导航报告3全部通过。两阶段取消、五种视口、长标题、低动态、URL与渲染身份通过；重复同图几何143/143/143、纹理12/12/12、页面异常0。软件GPU导航与正常动效分开验证，未放宽业务断言。
  - 同步 design/spec/task/todo/usage/self-test；完成项已从todo删除。证据 `/home/as/.cache/pig-transition-20261127/`。本轮未提交或发布，公网保持 `20261127a`；无APK/Offline产物变化。

### 迷途猪信息卡与切关过渡提案

- ✅ [2026-11-27] 根据用户截图检查信息卡/标题纵向溢出规则与原地切关流程，完成两种动效方案比较，建议动物/道具缩放＋季节水彩粒子，UI 轻微淡入位移。
  - 更新 `docs/design/pig-game-unified-ui.md`、`docs/spec/pig-game-unified-ui.md`、`docs/todo.md`，新增 `docs/task/2026-11-27_关卡信息卡与切关过渡.md`；方案待确认，尚未修改运行时代码、运行功能自测或发布，外网仍为 `20261127a`。

### 迷途猪网页原地切关外网发布

- ✅ [2026-11-27] 发布 `20261127a` 至 https://c.aasc.us/mnt/game/pig-game/ 。
  - 266 个静态文件、10711863 字节，独立 staging 上传并完整核对文件集合、大小与 SHA-256 后原子交换；公网 266 个资源全部 HTTP 200、摘要一致，无查询参数首页一致。旧版备份 `/home/as/a/game/pig-game.backup-20261127a-5371859aac5d-1795745267206690598`。
  - 发布源为已验证的当前工作区快照，manifest SHA-256 `5371859aac5da23c717f058b396d84944390c77a99de386c3c4f121f94f31a35`，基准提交 `cd3676a95dd79307dad47589f4bf13987a12a615`；本次不额外提交、改写源码或配置，不构建 APK，不发布微信小游戏。
  - 公网真实浏览器走通首屏菜单、实际投影点击动物、连续切关/选关、原版/新版切换、第二关 JSON 介绍及暂停时新地图首帧；内部导航次数为 0，URL/canvas/renderer/相机/HUD 保持不变，冬/雨/固定夜间设置保留。入口 URL 仍为第 1 关时，刷新成功恢复第 5 关已提交棋盘；桌面和 390×844 竖屏/暂停截图复核通过，页面异常、请求失败和 HTTP 错误均为 0。
  - 发布清单、远端切换与公网资源核验记录位于 `/home/as/.cache/pig-publish-20261127a-cej6koqs/`。本轮为纯静态发布，按规则只更新 changelog。

### 迷途猪普通网页原地切关

- ✅ [2026-11-27] 普通网页版的上一关、下一关、选关、通关下一关、原版/新版切换与菜单新建改为原地更新地图，URL 保持入口地址。
  - `web/pig-level/app.mjs` 分离一次性启动和切关，按当前关号导航；中止旧请求并按代次提交，失败保留旧图，重置动画/撤回/辅助/炸弹累计；同标签页刷新继续实际最新关卡，新的外部链接仍优先。
  - 新增 `3d/level-scene.mjs`，`3d/view.mjs` 复用主 canvas/renderer/相机/HUD/环境并释放旧地图；介绍暂停时允许一次零时间首帧。`3d/models.mjs` 补齐动物拾取盒几何/材质与叉号第二段几何释放，消除反复切图资源增长。
  - 更新 `index.html` 与地图模块缓存 `20261127a`、静态模块白名单，新增 `test:pig-web-navigation` 和资源释放单测，修改动画测试的整页跳转断言。五组回归全通过：规则 119、导航报告 3、动画 1、启动 4、3D 6（导航含父流程和两个综合子流程）。216 关逐步存档恢复、迟到/失败请求和真实 3D 交互通过；重复同图资源稳定为 143 几何/12 纹理，页面异常 0，竖屏截图复核通过。
  - 同步 design/spec/task/todo/usage/self-test 和文档索引；证据 `/home/as/.cache/pig-web-navigation-20261127/`。保留小游戏与其他未提交改动，本轮未提交或发布外网，不涉及 APK/Offline 产物。

### 迷途猪微信小游戏

- ✅ [2026-11-27] 新增独立小游戏工程，自动进入新版第一关或继续上次棋盘，切关只刷新地图，不修改 URL、不重载页面。
  - `minigame/pig-game/` 实现 wx 平台、单 renderer/相机/上屏 Canvas、程序水彩 HUD、暂停/JSON 介绍/选关/环境、15 秒指路；本次挑战卡死/失败最多免费回退一步一次，按后续确认在重开或退出重新进入时恢复次数，后台切换不刷新次数。
  - 接入真实激励视频 API，只有 `isEnded === true` 解锁本关完整答案，独立逐步浏览不影响当前棋盘；中断/失败/重复/无广告位均不虚假发奖励。107 关有经校验标准解法，第 118 关无答案而禁用答案广告。
  - 新增构建/预览脚本及三项 npm scripts；108 份新版数据独立打包，原版/编辑器/四格/取证元数据排除，字体及许可随包，最终主包 3612822 字节。共享 `3d/textures.mjs`、`ui-watercolor.mjs` 支持离屏工厂，`ui-theme.mjs` 兼容旧 JSCore；修复横竖屏 HUD 纹理尺寸更新。
  - 143 项相关唯一自测通过（小游戏 17、网页规则 119、网页 UI 7），含真实投影点选、自动继续、画布与相机身份、多尺寸和无 DOM WebGL 宿主。证据：`/home/as/.cache/pig-minigame-20261127/`。同步 design/spec/task/todo/使用/自测文档，构建产物不提交。
  - AppID/adUnitId 尚未提供，开发者工具 Codex 连接授权超时；原生导入、真实广告和手机验收列入待办，本次未上传或发布小游戏，未涉及 APK/Offline 产物。

### 迷途猪纯代码水彩 UI 外网发布

- ✅ [2026-11-26] 发布 `20261126i` 至 https://c.aasc.us/mnt/game/pig-game/ ，源码 `0fdb01b9`。
  - 265 个文件、10705074 字节，远端完整摘要验证后原子切换；公网全部 HTTP 200、大小/SHA-256 与本地一致，无查询参数首页一致。旧版保留于 `/home/as/a/game/pig-game.backup-20261126i-0fdb01b9-1795690841249812366`。
  - 公网真实浏览器验证开始菜单、圆润字体、默认 3D、手机关卡/暂停位置、暂停与继续、四格主题/控件状态保留、小屏边界、唯一主 canvas 与退出主题恢复。页面异常、HTTP/请求失败和外部水彩图片请求均为 0；桌面/手机实景截图复核通过。
  - 发布证据：`/home/as/.cache/pig-publish-20261126i-jp3_aew2`；发布前已完成 137 项相关唯一自测。本轮仅发布静态网页与记录，无 APK/Offline 产物变化。

### 迷途猪参考图 UI 与纯代码水彩

- ✅ [2026-11-26] 按参考图重做统一 UI，并按用户追加确认将水彩全部改为代码生成。
  - 新增 `ui-watercolor.mjs` 固定种子湿润池、羽化积色、颗粒与纸纤维，缓存最多八组日/夜/主动作材质；运行时无生图材质贴图。`ui-theme.mjs/css` 分离纸面、浅控件、彩墨与四季主按钮，统一厚纸胶囊和内凹输入。
  - 新增 `ui-components.mjs` 共用真实三圈时钟/参考样板，更新 HUD 大标题、选关与关卡版本、竖屏暂停、矮横屏滚动和长标题；四格展示完整原生控件，换肤保留输入/开关/文件名。修复小屏样板定位、2D 棋盘空间及透明开关撑高页面。
  - 本地自托管 `mitu-rounded-700-v1.woff2` / `900-v1.woff2`，附 OFL 许可与改名说明；保存真实代码对照图 `docs/design/assets/mitu-ui-reference-dom-v2.png`，入口版本 `20261126i`。更新静态白名单、依赖版本、design/spec/task/todo/使用与自测文档。
  - 137 项相关唯一自测通过：网页 119、UI 7、3D 5、物件 HUD 5、动画 1。真实纸面/浅控件/大号主动作最低对比 4.572 / 4.902 / 3.195；144 次真实时钟悬停最低 5.017，字体/Canvas 失败回退、缓存、模式恢复与多视口通过。无 APK/Offline 产物变化。

### 迷途猪参考原图视觉复现方案

- ✅ [2026-11-26] 对照原图确认当前小按钮、系统字体、低浓度渐变与参考图的厚纸胶囊、大字和彩色水彩差异，整理严格复现方案，等待用户确认代码修改。
  - 更新 `docs/design/pig-game-unified-ui.md`、`docs/spec/pig-game-unified-ui.md`、`docs/todo.md`，新增 `docs/task/2026-11-26_参考图视觉精确复现.md`；计划先制作同尺寸可交互样板，校准按钮/背景/字号字重/颜色后应用全站，明确无文字材质和真实字体方案、兼容/性能/视觉验收。未修改运行时代码，未执行构建或重新发布，外网仍为 `20261126h`。

### 迷途猪时钟悬停修正版外网发布

- ✅ [2026-11-26] 发布 `20261126h` 至 https://c.aasc.us/mnt/game/pig-game/ ，源码 `37f8eb1c`。
  - 259 个文件、6702997 字节，远端逐文件摘要校验后原子切换；公网全部 HTTP 200、大小/SHA-256 与本地一致，裸首页一致。旧版保留于 `/home/as/a/game/pig-game.backup-20261126h-37f8eb1c-1795686329590110201`。
  - 外网直接加载新版 CSS/入口，48 种环境、144 次真实鼠标悬停最低对比 6.588；手机与桌面截图复核通过，页面异常与 HTTP 失败为 0。主体功能已在 g 完成 151 项回归及完整公网交互检查；新增悬停用例后共 152 项唯一检查通过。
  - 发布证据位于 `/home/as/.cache/pig-publish-20261126h-u1sek9f4/`；本轮仅同步已完成静态文件与发布日志，无代码/配置规则变化，未生成 APK/Offline 产物。

### 迷途猪时钟悬停文字修正

- ✅ [2026-11-26] 修复选中时钟扇区悬停时继承通用主按钮浅色文字的问题（入口与 UI 样式缓存 `20261126h`）。
  - `ui-theme.css` 为时钟悬停明确使用标题彩墨；`index.html` 更新该样式与入口查询，其他功能模块继续复用 g。此前 151 项回归保留，新增 `pig-ui-texture-browser.test.js` 真实 DOM HUD 用例；修复前复现对比 1.506，修复后 48 种环境/144 次悬停最低 6.588。
  - 针对性材质与悬停 2 项检查通过，材质最低对比仍为 4.829；新增后共 152 项唯一检查通过。同步 design/spec/task，完成项未留在 todo；公网修正版发布另记。

### 迷途猪四项界面调整外网发布

- ✅ [2026-11-26] 发布 `20261126g` 至 https://c.aasc.us/mnt/game/pig-game/ ，源码 `ccdeb3b1`。
  - 259 个文件、6702970 字节，远端逐文件校验后原子切换，公网 HTTP 200/大小/SHA-256 和裸首页全部一致；旧版保留在 `/home/as/a/game/pig-game.backup-20261126g-ccdeb3b1-1795685486164395820`。
  - 公网完整复测通过：四格交互/文件名/状态保留/手机边界、默认 3D 入口、关卡信息底边 113px 后的暂停顶边 123px/高度 48px、三圈实际环境切换与截图。自动 SwiftShader-WebGL 后端首次长时间无响应，保留记录并终止该测试实例；使用与本地回归一致的显式 SwiftShader/1100×850 串行重跑通过，页面异常与资源失败均为 0。
  - 证据在 `/home/as/.cache/pig-publish-20261126g-cyvk4hwr/`。截图发现时钟悬停低对比，已在后续 h 局部修正中处理，未改玩法和场景。

### 迷途猪布局、时钟与水彩细化

- ✅ [2026-11-26] 完成竖屏暂停下移、恢复三圈环境时钟、加强程序水彩和增大彩色文字（入口与变更模块 `20261126g`）。
  - `3d/holo-ui.mjs`、`index.html`、`style.css`、`ui-theme.css`：竖屏关卡信息下方独立 88×48 暂停，取景按实际占用避让；外圈早中晚夜/中圈晴阴雨/内圈四季共 11 个原生扇区，保留流动开关、时间指针和原环境回调。
  - `ui-theme.mjs/css`：确定性连续湿润场、季节双色和纸纤维，颜料上限 72/255；16px 主操作、至少 14px 辅助、26px 关卡标题/22px 弹窗，彩墨与强调底色分离。内置 imagegen 生成四格环境参考，PNG/完整提示词保存到 `docs/design/assets/mitu-ui-environment-watercolor-reference-v1.png/.txt`，仅用于设计。
  - 修复圆盘祖先误测 30px、2D 暂停通用样式覆盖高度、矮竖屏棋盘挤压及编辑物件 HUD 换屏越界；`editor-hud.mjs`、`workshop.css/mjs` 添加当前视口/安全区二次夹取，同步缓存依赖。动画旧一屏断言按矮屏滚动设计改验有效高度、比例和底部可达，保留动画行为检查。
  - 既有 npm scripts：UI 3、网页 119、3D 5、物件 HUD 5、辅助 7、启动 4、工坊 6、3D 编辑 1、动画 1，共 151 项唯一检查通过，0 跳过。48 组材质合成最低文字对比约 4.83；13 次生成合计 1329.5ms、平均 102.3ms，最多 8 张缓存，昼夜不重建；400 只地图压缩数据约 3273 字符。
  - 320/360/390 竖屏、568/844 横屏与桌面、四边安全区、实际 15 秒提示、暂停冻结、存档/草稿/分享、四格交互与唯一画布归还检查及截图复核通过；仅 Chromium 与视口模拟。同步 design/spec/task、使用说明、readme 和 todo，完成项移除；源码验收完成，公网发布另行记录，未生成 APK/Offline 产物。

### 迷途猪界面后续调整方案

- ✅ [2026-11-26] 整理竖屏暂停下移、恢复三圈环境时钟、增强水彩纹理及放大/丰富文字的四项修改方案，等待用户确认实施。
  - 更新 `docs/design/pig-game-unified-ui.md`、`docs/spec/pig-game-unified-ui.md`、`docs/todo.md`，新增 `docs/task/2026-11-26_UI布局时钟水彩与文字调整.md`；方案区明确标为未实现，记录代码范围、验收、兼容性、性能与风险。本轮未修改游戏代码，外网继续使用已验收的 `20261126f`。

### 迷途猪水彩界面外网发布

- ✅ [2026-11-26] 发布水彩新拟态与四格 UI 样板至 https://c.aasc.us/mnt/game/pig-game/ （源码 `5a8cf011`，入口版本 `20261126f`）。
  - 完整上传 `web/pig-level/` 259 个文件（6694658 字节），逐文件校验远端摘要后原子切换；旧版保留于 `/home/as/a/game/pig-game.backup-20261126f-5a8cf011-1795680470216147965`。公网全部资源 HTTP 200、大小/SHA-256 与本地一致，无查询参数首页一致。
  - 发布前已有 151 项相关唯一自测通过。本次公网默认 3D 加载菜单、四格季节/天气/早中晚夜主题、按钮/开关/输入状态保留、文件名展示、样板显示/隐藏与 390px 手机边界检查通过。四格每格 8 只动物、2 只鸭子和 1 个铁笼；实际模型与界面截图人工检查通过。
  - 首次浏览器配置出现 `ERR_INSUFFICIENT_RESOURCES` 和渲染截图异常；改用独立磁盘配置目录、关闭 HTTP/2 并串行检查后完整复测通过，页面异常、HTTP 失败和请求加载失败均为 0。软件渲染检查较慢；测试证据与旧配置失败记录保存在 `/home/as/.cache/pig-publish-20261126f-hkju_64l/`。
  - 本轮仅发布已完成静态资源并更新日志，未修改程序、功能逻辑或配置规则，未生成 APK/Offline 产物。

### 迷途猪水彩新拟态与四格 UI 样板

- ✅ [2026-11-26] 按鸢一折纸纸面参考重做程序化水彩纹理，统一联动四季、晴阴雨和早中晚夜（入口与变更模块 `20261126f`）。
  - 新增 `ui-theme.mjs`：170 层径向洗染与细短纤维柔光混色，语义色约束正文/强调/警告可读性；固定种子、8 张颜料缓存、昼夜复用图像和 250ms 检查/48 相位采样，生成失败使用可读纯色。
  - `ui-theme.css` 保留统一新拟态结构并降低高光；`app.mjs` 初始化，`3d/holo-ui.mjs` 跟随实际环境，`workshop.mjs` 管理编辑覆盖与归还。`3d/view.mjs`、`index.html` 和静态服务同步模块缓存版本及白名单；不更改折纸代码、地图格式或辅助业务逻辑。
  - `3d/debug-view.mjs` 新增四张局部主题 UI 样板，展示文字、按钮、开关、输入和文件名示例；换肤保留独立状态，工具可统一显示/隐藏。控件不触发地图/相机，卡片按实际工具边界避让并由 CSS 约束在格内，窄屏内部滚动。修复局部夜间文字继承和 header 柔光混色。
  - 新增 `pig-ui-theme.test.js`、`pig-ui-texture-browser.test.js`，扩展 UI/工坊浏览器检查与 `test:pig-ui`。UI 3、网页 119、动画 1、3D 5、工坊 6、辅助 7、启动 4、3D 编辑 1、物件 HUD 5，共 151 项唯一自测通过，无跳过。辅助首轮 6/7 后，将失败用例起点改为页面空白点击后的页面时钟，针对性重跑通过，保留原真实 15 秒断言。
  - 48 组纹理合成抽样最低文字对比约 5.18；13 次首次生成合计约 401.9ms、平均约 30.9ms，缓存最多 8 张，昼夜不重建。320/390 竖屏、568×320 横屏和桌面布局/焦点/滚动/模式恢复、截图检查通过；仅 Chromium 和视口模拟，未验证真实 Android。
  - 更新 design/spec/task、索引、使用说明和 readme，完成项已从 todo 移除。用户确认主题及可操作样板后实施，并按其后续意见调整折纸水彩；源码完成，未发布公网或生成 APK/Offline 产物。

### 迷途猪统一柔和新拟态界面

- ✅ [2026-11-26] 全站操作界面统一为实色暖灰、鼠尾草绿与柔和凸起/内凹阴影（入口及变更模块 `20261126e`）
  - 新增 `ui-theme.css`，集中覆盖加载菜单、2D 页面、独立暂停/提示/进度/结果、3D HUD、设置/选关/结果、暂停/卡死/介绍、工坊与物件 HUD、四格工具与标签；旧布局 CSS 保留，材质和交互状态统一维护。小屏设置内部滚动，备用 2D 横屏右栏可滚动，文字和点击目标保持可读可达。
  - `3d/holo-ui.mjs` 从独立 GPU 控件场景改为 DOM 状态/动作映射，取消木纹/SVG 皮肤、UI 纹理上传和重复拾取；保留全部业务回调、环境分组切换、原生滚动选关与结果操作。主题不再随天气换肤，场景和动物继续 3D。
  - `3d/view.mjs` 提供宿主/实际布局取景并在借用画布时显式隐藏 HUD；`app.mjs` 同步 playing、保护启动菜单的模态焦点、保留原生按钮焦点后的游戏快捷键；`debug-view.mjs` 标签统一为新拟态。同步入口、依赖查询版本与静态 CSS 白名单。
  - 新增 `test:pig-ui` 与 `pig-ui-theme-browser.test.js`；旧 GPU 像素/皮肤几何断言改为真实 DOM 交互、布局、滚动和释放检查。UI 1/1、网页 119/119、动画 1/1、3D 5/5、工坊 6/6、辅助 7/7、启动 4/4、3D 编辑 1/1、物件 HUD 5/5，共 149 项通过，无跳过；对比度≥4.5、可见 HUD 控件≥44px、手机/桌面截图、原生焦点、15 秒提示及暂停冻结检查通过。
  - 同步 design/spec/task/索引、使用说明与 readme，完成项已从 todo 移除；用户选择新拟态并确认方案后实施。本轮完成源码与 Git 更新，未部署公网或生成 APK/Offline 产物。

### 迷途猪普通关卡提示修复发布

- ✅ [2026-11-26] 发布普通关卡 15 秒自动提示修复至 https://c.aasc.us/mnt/game/pig-game/ （源码 `dacd09d4`，入口版本 `20261126d`）
  - 上传完整静态目录 257 个文件（6703935 字节），远端摘要校验后原子切换；旧版保留于 `/home/as/a/game/pig-game.backup-20261126d-dacd09d4-1795671796540017795`。公网全部资源 HTTP 200、大小/SHA-256 匹配，无查询参数首页一致。
  - 发布前 136 项相关自测通过。公网全新 Chromium 普通关卡四种组合真实等待约 15.1～15.2 秒后均触发自动提示；参考开/关、原版/新版、2D/3D、手动走子仍符合路线、单一高亮及教学前后切换均通过，实际加载新入口。页面错误与 HTTP 失败响应为 0，截图人工检查通过。
  - 同步 design/task 完成状态并移除 todo；发布证据保存于本机 `/home/as/.cache/pig-publish-20261126d-4uvz149c/`。未生成 APK/Offline 产物。

### 迷途猪普通关卡 15 秒提示修复

- ✅ [2026-11-26] 修复普通关卡有参考步骤时一直不累计空闲、15 秒提示无法触发的问题（入口 `app.mjs?v=20261126d`）
  - `app.mjs`：所有可操作普通关卡/分享地图允许自动提示，不要求关闭参考提示或先偏离路线；`isForcedTutorial` 由教学走子限制和空闲计时共用，保留第一关前两步教学。自动提示优先于参考目标，2D/3D 统一同一 hintId，避免双高亮。
  - `index.html` 更新已修改入口的缓存版本；未改变地图、存档、草稿或分享格式。同步 design/spec/task、todo、使用说明及 readme。
  - 新增 `pig-assistance-browser.test.js` 普通关卡真实等待用例，覆盖新版 2D 关闭、原版 2D 开启、新版 3D 关闭、原版 3D 开启、手动走子仍符合路线及教学前后；同步单元测试命名。
  - 验证：辅助 7/7、网页 119/119、动画 1/1、3D 5/5、启动 4/4，共 136 项通过，无跳过；包括两套 216 关逐步存档。400 只动物分析约 683ms，缓存及分批让出继续通过。普通 3D 关卡自动高亮/文案截图人工检查通过。
  - 用户确认修复与发布后实施；源码已完成本地验收，公网发布另行记录。

### 迷途猪编辑 HUD 版本发布

- ✅ [2026-11-26] 发布物件快捷编辑 HUD 与左上独立大暂停按钮至 https://c.aasc.us/mnt/game/pig-game/ （源码 `5f675c75`，资源版本 `20261126c`）
  - 完整同步 `web/pig-level/` 257 个文件（6703726 字节），上传至独立临时目录后逐文件校验大小/SHA-256，再原子切换线上目录；旧版保留于 `/home/as/a/game/pig-game.backup-20261126c-5f675c75-1795668732779520476`。
  - 公网全部 257 个资源 HTTP 200，大小与 SHA-256 均匹配本地；无查询参数首页也匹配新版本。发布前本轮 147 项自测已全部通过。
  - 全新 Chromium 直接从公网验收：真实模型点选、四次旋转恢复、替换/撤销、铁笼逐格扩缩与计数保留、非法编辑不改变草稿/历史、相机跟随、网格与 Escape、手机布局及四边安全区、2D/3D 左上暂停触区均通过；页面错误 0，手机工具条与桌面暂停截图人工检查通过。
  - 发布证据保存在本机 `/home/as/.cache/pig-publish-20261126c-shacbzof/`；本轮仅发布已完成资源并更新日志，未修改程序、功能逻辑或配置规则。

### 迷途猪物件编辑 HUD 与独立暂停按钮

- ✅ [2026-11-26] 点击物件显示快捷 HUD，支持旋转、就地替换、删除和铁笼逐格调整占格；暂停按钮独立左上并放大（`?v=20261126c`）
  - 新增 `editor-actions.mjs`、`editor-hud.mjs`，接入 `workshop.mjs`、`3d/editor-view.mjs` 与 `workshop.css`：真实模型拾取和网格共用动作，旋转实际不规则占格，按目标字段替换，铁笼横纵±每次一格且保留解锁数；候选先校验再提交一次历史，越界/冲突保留原图。草稿和版本 1 压缩分享保持兼容。
  - 工具条在当前主 canvas 上浮动，跟随相机、避让面板和四边安全区，窄屏内部滚动；替换列表优先消费 Escape，按钮不触发地图编辑。保持现有奶油色/绿色皮肤与主工具收起行为。
  - `3d/holo-ui.mjs`、`index.html/style.css`、`app.mjs`：2D/3D 暂停入口统一独立左上 88×48，竖屏关卡栏和取景安全区同步让位；菜单、编辑和四格期间隐藏。静态模块白名单和相关缓存版本同步。
  - 新增 `tests/pig-editor-hud*.test.js` 与 `test:pig-editor-hud`；同步 design/spec/task、索引、使用说明和 readme，完成 todo 已移除。自测 HUD 5/5、3D 编辑 1/1、网页 119/119、动画 1/1、辅助 6/6、3D 5/5、工坊 6/6、启动 4/4，共 147 项通过，无跳过；Chromium 多视口、模拟四边安全区及桌面/手机截图检查通过。性能：400 只动物连续 100 次铁笼尺寸调整约 399ms。
  - 用户确认方案后实现；本轮仅完成静态网页源码与 Git 更新，未部署公网或生成 APK/Offline 产物。

### 迷途猪网页发布

- ✅ [2026-11-26] 发布当前完整静态网页至 https://c.aasc.us/mnt/game/pig-game/ （源码 `fd4716a4`，资源版本 `20261126b`）
  - 上传 `web/pig-level/` 全部 255 个文件（6686698 字节），包含加载插画与三入口、原版/新版、JSON 介绍、主画布编辑与四格、压缩分享，以及暂停、自动指路和卡死恢复；临时目录逐文件校验后原子交换线上目录，旧版保留于 `/home/as/a/game/pig-game.backup-20261126b-fd4716a4-1795661191272`。
  - 公网 255 个资源均 HTTP 200，大小与 SHA-256 全部匹配本地；无查询参数的首页同样匹配最新版。发布前已有 142 项自测通过。
  - 独立全新 Chromium 公网验收：默认 3D 加载菜单、暂停冻结环境、菜单继续、编辑/四格共用主 canvas、压缩分享、真实 15 秒提示、卡死回退与原版第 2 关难度提示全部通过；页面错误和失败响应均为 0，手机启动及自动提示截图人工检查通过。
  - 本轮仅发布已完成的静态资源并记录日志，未修改程序、功能逻辑或配置规则。

### 迷途猪自由游玩辅助与暂停

- ✅ [2026-11-26] 新增 15 秒自动指路、卡死恢复和暂停界面，保持既有牧场 UI 风格（`?v=20261126b`）
  - `assistance.mjs` 复用真实引擎快照分析直接离场与安全推进，棋盘变化缓存、代次取消、约 8ms 分批让出；分析等待仍累计空闲。误点/操作重新计时，菜单/暂停/介绍/编辑/后台/动画不累计；无直接出口但可挪位时不会误报卡死。
  - `game-dialogs.mjs`、`app.mjs`、`index.html/style.css`：原风格卡死“回退一步 / 重新开始”及暂停“继续旅途 / 重新开始 / 返回主菜单”；无历史禁用回退，棋盘去重避免连续弹窗。暂停冻结炸弹、空闲、2D 离场、3D 场景和音频；菜单保留已提交棋盘与本会话撤回栈，取消未提交动画，重新开启旅途始终从第一关起点开始。
  - `3d/holo-ui.mjs`、`3d/view.mjs`：顶部重排暂停按钮，自动提示复用原有高亮/手势；设置、结果与创作优先，P/Escape 暂停/继续，编辑器已消费 Escape 不穿透暂停。同步模块白名单和资源版本。
  - 新增 `tests/pig-assistance*.test.js`、`test:pig-assistance`，同步 design/spec/task、使用说明和索引，完成待办已移除。验证：辅助 6/6、网页 119/119、启动 4/4、动画 1/1、工坊 6/6、3D 编辑 1/1、3D 5/5，共 142 项全部通过，无跳过；真实 15 秒、后台、音频时钟、撤回重开、菜单恢复及 320/390 竖屏、568 矮横屏检查通过，暂停截图人工检查通过。
  - 400 只动物最终分析约 689ms，分批让出主线程；地图压缩兼容，400 只地图约 32KB JSON 压缩为 3273 字符。只判当前无安全推进动作，不穷举复杂无解。独立静态网页源码与 Git 更新，未部署公网或生成 APK/Offline 产物。

### 迷途猪加载画面与启动菜单

- ✅ [2026-11-26] 网页更名“迷途猪”，接入牧场加载图与“开启旅途 / 继续旅途 / 迷途工坊”三个入口（`?v=20261126a`）
  - `index.html` 的关键样式在外部 CSS/脚本到达前隐藏游戏，`startup.mjs/css` 按实际图片解码、数据、模块/皮肤与首帧状态切换加载/菜单/错误重试。菜单期间暂停输入、炸弹、环境和音频，选择游玩后才显示 JSON 介绍。
  - `progress.mjs` 与 `app.mjs` 保存版本化已提交棋盘和参考游标，校验地图身份、动物编号、坐标、占格、机关范围与鸭子子集；兼容旧关号，损坏记录回退起点，存储异常不阻断游玩。撤回栈仅保留当前会话；预加载不覆盖记录，分享/指定关号优先，内部跳关/试玩消费短时单次进入意图，手动刷新仍显示菜单；同一分享地址再次试玩也重新初始化。
  - `workshop.mjs` 支持从菜单恢复草稿或打开 8×8 空地图，退出返回菜单；游戏内编辑仍返回游戏。`3d/view.mjs` 增加皮肤完成后首帧就绪接口；保留共享主画布与原有样式，静态白名单和模块版本同步。
  - 内置 `image_gen.imagegen` 生成 `assets/startup/mitu-pig-loading-v1.png`（1672×941，2062346 字节），保留原件；ffmpeg 仅编码同尺寸 WebP（150508 字节，约 147 KiB）用于网页预加载。无文字/水印/烘焙 UI；完整提示词见 `docs/design/pig-game-startup.md`。
  - 新增启动单元/浏览器自测和真实菜单操作夹具，原有回归经过菜单进入；设计、伪代码、任务及使用说明同步。验证：`test:pig-startup` 4/4、`test:pig-web` 119/119、`test:pig-workshop` 6/6、`test:pig-editor-3d` 1/1、`test:pig-3d` 5/5、`test:pig-animation` 1/1，共 136 项通过。两套共 216 关逐步存档往返、损坏拒绝、加载首帧/入口/手机布局/WebGL 与存储降级/重试、同图重复试玩均覆盖；桌面/手机视口截图人工检查通过。
  - 用户确认方案及入口名称后实施，完成项已从 todo 移除；独立静态网页源码改动，未部署公网或构建 Offline 产物。

### 猪了个猪主画布创作与浮动 UI

- ✅ [2026-11-25] 编辑与四格环境直接复用当前主 canvas 和 renderer，移除独立场景弹窗，保留原有界面风格（`?v=20261125n`）
  - 新增 `web/pig-level/3d/canvas-session.mjs`：管理画布借用与归还，保存恢复渲染目标、视口、裁切、清屏、阴影、像素比及颜色状态；2D 入口按需创建可复用创作画布。主视图 `view.mjs` 外借时停止场景帧与尺寸更新，暂停时忽略滚轮，避免创作操作改变原游戏相机。
  - `workshop.mjs/css`、`3d/editor-view.mjs`、`3d/debug-view.mjs`：以 section 和浮动工具替代编辑/四格 dialog；顶部可直接切换两种模式、收起/展开工具或返回游戏，Escape 可退出。桌面编辑工具靠左，手机竖屏靠底部，面板可滚动；相机按工具外的安全区取景。共享画布退出只释放局部资源，保留游戏进度和视角。
  - `app.mjs` 在主视图建立后接入共享画布，跳转关卡前释放创作模式；移除额外 WebGL 探测上下文。保留放置/移动/删除/撤销、草稿、网格、试玩、版本 1 压缩分享及四格季节天气；静态白名单、入口与共享模块资源版本、设计/伪代码/任务/使用说明同步更新。
  - 验证：`test:pig-editor-3d` 1/1、`test:pig-workshop` 6/6、`test:pig-web` 119/119、`test:pig-3d` 5/5，共 131 项通过。真实主 canvas 身份不变，模式互斥，创作滚轮不改变游戏相机，退出后游戏与渲染状态恢复；手机手势、浮动面板边界、WebGL 回退、迟到加载及原有七种设置视口/GPU 像素恢复正常，实际截图人工检查通过。
  - 用户确认后实施；完成项已从 todo 移除。独立静态网页源码改动，未部署公网或构建 Offline 产物。

### 猪了个猪三维地图编辑

- ✅ [2026-11-25] 地图编辑默认使用实际 3D 牧场和动物/机关模型，可随时切回网格（`?v=20261125m`）
  - `web/pig-level/3d/editor-view.mjs`：复用游戏模型、草地和环境，支持模型拾取、占格网格、选中高亮、合法绿格/非法红格预览；铁笼包围盒补充栏杆空隙拾取。编辑场景不执行逃出、开笼和倒计时规则。
  - `workshop.mjs`、`workshop.css`：统一预览与提交校验，保留放置、选择移动、参数更新、删除、80 步撤销、草稿、试玩及版本 1 压缩分享；支持平移、旋转、滚轮/双指缩放、相机复位。保留原有配色和按钮风格，手机优先显示场景，工具栏可换行。
  - 独立渲染器关闭时释放资源；动态加载使用代次检查，关闭后不能复活场景；WebGL 不可用自动转网格。移动与撤销复用模型，缓存有上限；地形仅随尺寸重建，占格覆盖层复用实例缓冲。
  - `scripts/serve-pig-level.js` 增加静态白名单，入口及共享模块更新版本；新增 `test:pig-editor-3d` 实际 WebGL 交互自测，原创作自测继续验证网格路径。设计、伪代码、任务与使用说明同步更新；独立静态网页改动，未部署公网或构建 Offline 产物。
  - 验证：`test:pig-editor-3d` 1/1、`test:pig-workshop` 6/6、`test:pig-web` 119/119，共 126 项通过；包括真实点选/手势、移动复用模型、预览冲突/越界、草稿及压缩分享、视图切换、关闭竞态、WebGL 回退，以及既有两套关卡/介绍/环境和七种设置视口回归。桌面与手机实际截图人工检查通过。

### 猪了个猪界面边界与缩放修复

- ✅ [2026-11-25] 修复设置与创作弹窗文字、按钮超框，保留原有羊皮纸、金色丝带、卡通按钮、字体和环境配色（`?v=20261125l`）
  - `web/pig-level/3d/{ui-layout,holo-ui,view}.mjs`：按 SVG 内框和卷角计算安全区域，标题对齐丝带；竖屏纵向排列，矮横屏与桌面矮屏左右分栏，表盘上限 462；按钮预留悬停空间，文字测量适配且不压扁字形。
  - `holo-ui.mjs`：保留当前文字及开关配色，重绘变更尺寸的静态按钮；画布尺寸改变时释放旧 GPU 纹理、重新创建并绑定 CanvasTexture，修复横竖屏切换后残留旧尺寸图块和文字错位，替换统一释放列表中的旧资源。
  - `workshop.css`、`3d/intro-preview.mjs`：长文字换行、表单可收缩、窄屏参数单列、地图独立滚动、矮屏对照窗口内部滚动并保留 200px 场景；关闭按钮在滚动时保持可见，介绍模型画布随容器等比缩放。静态白名单增加 `3d/ui-layout.mjs`，入口与模块引用同步资源版本。
  - `tests/pig-workshop-browser.test.js`：增加 7 种视口的控件完整边界、悬停及重叠检查，DOM 横向溢出和短屏操作可达检查；固定时刻的实际 GPU 帧在竖屏→横屏→桌面→竖屏后逐像素一致，并检查纹理上传警告与 GPU 错误码。自测 `test:pig-web` 119/119、`test:pig-workshop` 6/6、`test:pig-3d` 5/5，共 130 项通过；结果归档于 `docs/task/2026-11-25_界面超框修复.md`。
  - `tests/pig-level-3d.test.js`：晴雨月光渐变的渲染帧等待窗口调整为 15 秒，保留原有亮度阈值和对比断言，兼容 GPU 纹理重建期间的帧耗时。
  - 设计、伪代码、任务及使用说明同步更新；本轮为独立静态网页源码修复，未部署公网或构建 Offline 产物。

### 猪了个猪双关卡、环境对照与地图创作

- ✅ [2026-11-25] 同时保留原版与新版关卡，增加 JSON 开场介绍、四格环境调试、地图编辑和压缩 URL 分享（`?v=20261125k`）
  - `web/pig-level/original/level-*.json`、`scripts/prepare-pig-campaigns.mjs`：从 `08189fa9^` 恢复 108 个原版关卡，现有 108 个新版布局继续保留；设置按钮切换两套并分别记住关号，URL 支持 `campaign=original/variant`。118 关两套保持相同布局。
  - 两套 `level-*.json`、`intro.mjs`、`3d/intro-preview.mjs`：`intro` 声明第 2 关难度提升与每种动物/机关首次介绍，文字直接来自 JSON，展示实际模型，按套记忆已读；介绍期间暂停输入与炸弹计时。
  - `3d/debug-view.mjs`：单 renderer、四场景共享相机，同地图固定早/中/晚/夜，统一切换四季和晴阴雨；可查看全部动物/机关样板或当前地图，样板保留小鸭、计时炸弹和闭合机关。关闭释放资源并恢复主游戏。
  - `level-data.mjs`、`workshop.mjs`、`share-codec.mjs`、`workshop.css`：地图尺寸/动物/机关编辑、选择移动、参数设置、80 步撤销、本地草稿、试玩；分享采用紧凑数组 + 有界 LZW + Base64URL，放入 `#map=1.…`，导入检查占格、参数、版本、字典及解压预算。400 只地图 JSON 32135 字节压缩为 3273 字符，双动物本地分享链接 162 字符；手工地图是否有解需试玩确认。
  - `app.mjs`、`index.html`、`3d/{view,holo-ui}.mjs`、`scripts/serve-pig-level.js`：接入 2D/3D 设置、手机版面、资源版本与静态白名单；修复仅 fragment 变化时未加载新地图，以及弹窗抬手事件穿透到底层 3D 输入的问题。独立静态网页更新，本轮未部署公网，未生成 Offline 产物。
  - 自测：`test:pig-web` 119/119、`test:pig-animation` 1/1、`test:pig-3d` 5/5、`test:pig-workshop` 6/6，共 131 项通过；包含两套 216 份关卡重放与编辑器导入、101 次压缩往返、截断/超限拒绝、浏览器编辑/分享/计时暂停、四格场景、桌面/手机 3D 设置入口及既有动画回归。手工验证剪贴板不可用时完整链接选中回退；原有 3D 动画用例调整合成帧和短动画观测时机，保留全部行为断言。

- ✅ [2026-11-25] 将第 1～117 关重构后的关卡 JSON（`level-1.json`～`level-117.json`，连同 `level-118.json` 共 108 个关卡文件）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；上传全部 108 个 `web/pig-level/level-*.json` 文件，远端 SSH 全量 108 个关卡 JSON 文件 SHA-256 核验一致，并确认公网 HTTPS（`level-{1,40,48,59,82,117}.json`）返回状态码 `200` 且 SHA-256 与本地逐字节一致。
- ✅ [2026-11-25] 将第 1～117 关全部重构为非原版关卡变体（整体翻转 + 局部角色位置/朝向微调 + 完整重放校验）
  - `scripts/transform-pig-levels.js`、`web/pig-level/level-{1..117}.json`（共 107 个现存关卡，保留 `level-118.json` 原样）：先确定性应用整体棋盘同构翻转（`flipH` 40 关、`flipV` 36 关、`flipHV` 31 关），再搜索并通过 `engine.mjs` 完整推演重算 `steps`，在保持原有难度、步数、滑停/碰撞/铁笼/计数锁/炸弹/小鸭/大象机关与 `verifyPlan` 100% 通过前提下，为每关微调 `3~5` 个角色的位置 `(x, y)` 与朝向 `direction`（累计微调 `578` 处，每关至少 `3` 处），并在 `evidence.variant` 与 `evidence.tweakedPigs` 留痕。
  - `docs/spec/pig-game-3d.md`、`docs/task/20261124_场景丰富草地时变与462表盘.md`、`tests/pig-level-web.test.js`：补充第 1～117 关变体标记及微调数量校验断言，`test:pig-web`（`119 / 119`）、`test:pig-animation`（`1 / 1`）、`test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-25] 将最新网页版 `web/pig-level/`（`?v=20261125j`，含夜晚小猪亮面微暗柔和化、全场景物件向月光照亮及晴/阴/雨月光强弱分级）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 HTML/MJS 共 9 个变更文件（`index.html`、`app.mjs`、`3d/{environment,grass,holo-ui,models,scenery,textures,view}.mjs`），并核验全量 22 个核心网页/3D 脚本/SVG 皮肤/入口关卡资源在公网 HTTPS 状态码 `200` 与 SHA-256 与本地逐字节一致。
- ✅ [2026-11-25] 夜晚小猪亮面微暗柔和化、全场景物件向月光照亮与晴/阴/雨月光亮度分级（`?v=20261125j`）
  - `web/pig-level/3d/environment.mjs`：取消夜晚主光强度 `[0.62, 0.76]` 窄钳制，按云量 `cloudCover` 与冬雪计算月光强弱系数 `moonFactor` 与 `nightMoonIntensity`（晴夜明月 `~1.31 / 1.00` > 阴夜薄云 `~0.68 / 0.50` > 雨夜微月 `~0.46 / 0.35`），同步联动天空月亮/光晕 `uMoonFactor` 与夜间半球补光并导出 `lightState.moonFactor`。
  - `web/pig-level/3d/scenery.mjs`：在 `applyPreset` 中将夜晚 PBR 物件基底色压暗比例由 `0.70` 收敛至 `0.38`（冬季 `0.25`）解除双重压暗，在 `enhancePropPbr` 中接入 `uSunDir`、`uDirectTint` 与 `uMoonFactor` 对向月法线面计算银蓝月光漫反射照亮（`moonNoL`），并令地面月光池 `moonPool` 同步随 `uMoonFactor` 强弱变化。
  - `web/pig-level/3d/models.mjs`、`web/pig-level/3d/grass.mjs`：`toonMat` 同步 `uMoonFactor`，将夜晚小猪亮面 `litBase` 的 `uTimeTint` 权重调整为 `0.48` 并按 `0.54 + 0.38 * uMoonFactor` 缩放受光面照度（晴夜 `~0.92` 较上一版柔和微暗，阴/雨夜逐级变暗）；`grass.mjs` 同步 `uMoonFactor` 联动夜晚叶尖月辉与地面月光池；在 `tests/pig-level-3d.test.js` 校验晴/雨夜晚 `moonFactor` 差异并升级 `?v=20261125j`（`119 / 119`、`1 / 1`、`5 / 5` 全部通过）。
- ✅ [2026-11-25] 将最新网页版 `web/pig-level/`（`?v=20261125i`，含夜晚小猪/角色受夜光照亮亮面提亮及场景 10 棵季节树点击摇晃与四季落花落叶落雪交互）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 HTML/MJS 共 10 个变更文件（`index.html`、`app.mjs`、`3d/{environment,grass,holo-ui,models,particles,scenery,textures,view}.mjs`），并核验全量 22 个核心网页/3D 脚本/SVG 皮肤/入口关卡资源在公网 HTTPS 状态码 `200` 与 SHA-256 与本地逐字节一致。
- ✅ [2026-11-25] 提亮夜晚猪/角色受夜光照亮亮面并新增场景季节树点击交互（`?v=20261125i`）
  - `web/pig-level/3d/models.mjs`：在 `toonMat` 中区分夜晚受光亮面 `litBase`（减轻 `uTimeTint` 压暗保留粉润肤色）与暗面 `shadeBase`，采用柔和银白月光 `moonSilver` 与 `mix(1.0, 1.18, uNightMix)` 提亮夜晚小猪受光面漫反射照度，同时保留 `topRim` 与 `hiStep` 夜间大幅衰减以维持无塑料反光哑光表现。
  - `web/pig-level/3d/scenery.mjs`：为 10 棵场景季节树（树干与四季树冠/冬季雪松网格）标记 `userData.treeIndex`，新增 `pickTree(raycaster)`、`shakeTree(index)` 与 `getTreeState(index)`，点击命中触发 `0.72s` 阻尼弹性摇晃与 Q 弹挤压回弹动画。
  - `web/pig-level/3d/particles.mjs`：新增 `burstTree(x, y, z, season)` 树冠粒子配置表与喷发接口，点击时按季节飘落粉白樱花瓣、夏叶金粉、秋红/金枫叶或冬松雪团冰晶。
  - `web/pig-level/3d/view.mjs`、`tests/pig-level-3d.test.js`：`onPointerUp` 优先小猪拾取后接入 `pickTree` 联动树木摇晃、树冠落叶/落雪、`grass.stamp` 震落压痕与 `rustle` 沙沙音效，在 `window.__pig3d` 暴露 `shakeTree` / `getTreeState` 并补充树木点击交互校验；统一升级 `?v=20261125i`，`test:pig-web`（`119 / 119`）、`test:pig-animation`（`1 / 1`）、`test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-25] 将最新网页版 `web/pig-level/`（`?v=20261125h`，含冬夜草叶提亮、全部场景/配件无贴图 PBR、拨雪迎/背光与雪坎自投影、冬季环境雪面反光提亮及夜晚小猪哑光去反光优化）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 HTML/MJS 共 9 个变更文件（`index.html`、`app.mjs`、`3d/{environment,grass,holo-ui,models,scenery,textures,view}.mjs`），并核验全量 22 个核心网页/3D 脚本/SVG 皮肤/入口关卡资源在公网 HTTPS 状态码 `200` 与 SHA-256 与本地逐字节一致。
- ✅ [2026-11-25] 优化夜晚猪/小鸭/大象着色器哑光表现并消除夜间反光过重（`?v=20261125h`）
  - `web/pig-level/3d/models.mjs`：在 `toonMat` 片元着色器中将夜晚顶面反光 `topRim` 衰减 `85%`、高光阶梯 `hiStep` 衰减 `88%`、常驻暖偏置衰减 `90%`，受光面 `litCol` 乘以柔和月光系数 `mix(1.0, 0.72, uNightMix)` 并放宽夜间明暗交界 `litStep` 过渡区间至 `smoothstep(mix(0.06, -0.08, uNightMix), mix(0.30, 0.48, uNightMix), ndl)`，同时收敛冬季夜晚 `baseCol` 与 `shadeCol` 反光力度；统一升级 `?v=20261125h`，全部测试（`119 / 119`、`1 / 1`、`5 / 5`）通过。
- ✅ [2026-11-25] 提升冬季雪地全天候环境光与角色/景物雪面漫反射补光（`?v=20261125g`）
  - `web/pig-level/3d/environment.mjs`：冬季 `hemiLight.intensity` 增益提升至 `snowMix * lerp(0.46, 0.52, nightBlend)`、`moonLight.intensity` 增加 `snowMix * 0.22`；冬季 `hemiLight.groundColor` 插值至高明度雪面反射色（冬夜 `#8eb0e8`）且天光呈 `#7e9ee0`，`lightState` 同步导出 `snowCover`。
  - `web/pig-level/3d/scenery.mjs`：`enhancePropPbr` 接入 `uSnow` 为 PBR 静态景物叠加 `1 + smoothstep(0.15, 0.75, uSnow) * mix(0.14, 0.24, uNightMix)` 雪地环境提亮；`applyPreset` 减轻冬季夜晚外景物件压暗比例（`propNight = nightMix * 0.45`）并将积雪顶盖夜色提亮至 `#8ba4cf`。
  - `web/pig-level/3d/models.mjs`：`toonMat` 新增 `uSnow`（经 `setLightState` 同步），在冬季抬升猪/鸭/象暗面与下腹部受白雪向上反光的亮度；统一升级 `?v=20261125g` 并通过全量测试（`119 / 119`、`1 / 1`、`5 / 5`）。
- ✅ [2026-11-25] 其余场景物件与机制配件全面升级无贴图参数化 PBR，并增强交互拨雪迎/背光与雪坎自投影（`?v=20261125f`）
  - `web/pig-level/3d/scenery.mjs`：扩充 `PBR_SURFACE_PRESETS`（新增 `wood` / `stone` / `foliage` / `water` / `snowProp` / `windmill` / `cabinWindow` / `seasonProp` 金属度与粗糙度预设，随 `wetness` 与 `snowCover` 动态插值），通过 `enhancePropPbr` 与 `makePbrMat` 将棋盘围框、木屋与暖窗、栅栏、池塘水面与砌石、灌木、石板路、风车、树干/树冠、雪帽及季节道具共 23 组静态材质全部升级为 `THREE.MeshStandardMaterial`，并由 `getGroundPbrState()` 统一导出；在 `enhanceGroundAerial` 中加入 `uSunDir` 与 `uDirectTint`，修正 `vec2(pR - pL, pU - pD)` 凹坑法线倾角并使用双倍采样跨度增强法线扰动（`1.45`），按向光坡向与向光侧雪坎遮挡计算 `backShadow`（冷冰蓝暗影）与 `frontLit`（受主光色调制的迎光雪壁高光）。
  - `web/pig-level/3d/models.mjs`：导出 `PBR_ACCESSORY_PRESETS`（`steel` `0.82/0.26`、`gold` `0.86/0.22`、`spring` `0.72/0.28`、`ironBomb` `0.68/0.42`、`paintedRed` `0.16/0.46`、`rope` `0.04/0.82`），将铁笼与六种机制配件及浮标箭头全部升级为 `THREE.MeshStandardMaterial`，并在 `getLightState()` 暴露 `accessoryPbr`。
  - `tests/pig-level-3d.test.js`：补充场景物件与高金属度配件 PBR 校验，检查 `scenery.mjs` / `models.mjs` 无残留 `MeshToonMaterial`。
- ✅ [2026-11-25] 修复冬夜草叶局部过暗（背光面、阴影区与中段）（`?v=20261125e`）
  - `web/pig-level/3d/grass.mjs`：冬季 `snowBounce` 抬升色斑 `nightPatchTint`、云影 `shadowK`（`0.72 -> 0.90`）与方向光阴影 `shadowMask`（清透冰蓝雪影 `vec3(0.68, 0.76, 0.90)`）暗部下限；将草身覆霜白雪下延至 `smoothstep(0.12, 0.88, vY)`，降低冬夜 `uTimeTint` 压暗，令 `snowBounceLight` 直接融合脚下实时雪面亮度 `gLit` 与背光全向补光 `(1.0 - NoL * 0.45)`，并以 `litBlade = max(litBlade, gLit * mix(0.84, 0.96, vY) * snowBounce)` 为冬夜草叶暗部兜底。
- ✅ [2026-11-25] 将最新网页版 `web/pig-level/`（`?v=20261125d`，含取消移动鼠标溅雪、草根跟随地面颜色渐变、非冬季夜草压暗及冬季草 24 小时雪地反光）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 HTML/MJS 共 9 个变更文件（`index.html`、`app.mjs`、`3d/{environment,grass,holo-ui,models,scenery,textures,view}.mjs`），并核验全量 22 个核心网页/3D 脚本/SVG 皮肤/入口关卡资源在公网 HTTPS 状态码 `200` 与 SHA-256 与本地逐字节一致。
- ✅ [2026-11-25] 草根跟随当前地面颜色渐变、非冬季夜草压暗及冬季草 24 小时雪地反光与冬夜提亮（`?v=20261125d`）
  - `web/pig-level/3d/environment.mjs`：`applyColors()` 根据 `snowCover` 与 24 小时日光光谱及天际色计算全天候雪地高反照率反射色（冬夜呈清亮银蓝月光反光 `#6e8ac4`），插值更新 `hemiLight.groundColor` 并提升冬季半球漫反射强度。
  - `web/pig-level/3d/grass.mjs`：新增 `uGroundColor` 与 `uLawnColor` 同步 `preset.ground`/`preset.lawn` 并输出踩踏占位度 `vPress`；片元着色器按 `vWorldXZ` 实时复现脚下当前地面颜色 `gLit`（区分棋盘内外草坪与地形、实时阴影/云影、冬季 `powderSnow`/`boardSnow` 覆雪与踩踏拨雪露底、月光池、木屋暖窗光池及冬季栅栏灯串光晕），草根 `vY = 0` 100% 承接当前地面色并沿 `smoothstep(0.0, 0.58, vY)` 平滑渐变至草尖；同时收敛非冬季夜晚过亮（压暗 `nightPatchTint`、`nightRoot`/`nightBlade` 与叶尖微辉）并注入冬季 24 小时雪面向上漫反射反光 `snowBounceLight` 与 AO 抬升，使冬夜草叶受雪地反光自然提亮；`getLightState()` 补充暴露 `hemiGroundColor`、`groundColor`、`lawnColor`。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/20261124_场景丰富草地时变与462表盘.md`、`tests/pig-level-3d.test.js`：统一升级 `?v=20261125d` 并新增草根地面色与冬季 24h 雪地半球反光校验，`test:pig-web`（`119 / 119`）、`test:pig-animation`（`1 / 1`）、`test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-25] 取消拖动/移动鼠标时的雪花飞溅，仅保留点击地面时飞溅粒子（`?v=20261125c`）
  - `web/pig-level/3d/view.mjs`：`onPointerMove` 仅调用 `grass.stamp(pt.x, pt.z, 0.85, 0.65)` 压出雪槽与拨草轨迹，移除 `particles.burstGrass`；雪花/草屑粒子飞溅仅在点击地面（`onPointerUp`）时触发；`test:pig-web`（`119 / 119`）、`test:pig-animation`（`1 / 1`）、`test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-25] 将最新网页版 `web/pig-level/`（`?v=20261125b`，含 PBR 草叶/草地与冬季棋盘踩雪交互）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 HTML/MJS 共 14 个文件，并核验全量 22 个核心网页/3D 脚本/SVG 皮肤/入口关卡资源在公网 HTTPS 状态码 `200` 与 SHA-256 与本地逐字节一致。
- ✅ [2026-11-25] 为棋盘与外围地面加入冬季积雪及 3D 踩雪/拨雪交互效果（`?v=20261125b`）
  - `web/pig-level/3d/grass.mjs`：导出共享交互贴图 `getInteractTexture()` 与采样查询接口 `getInteractSample(wx, wz)`；冬季 `uSnow > 0.35` 时放缓踩踏衰减至 `pow(0.68, dt)`，使雪坑与雪槽自然留存更久。
  - `web/pig-level/3d/scenery.mjs`：将棋盘平面 `lawnGeo` 细分为 `48×48` 网格并通过 `setInteractTexture(tex)` 绑定 `uInteractMap`；在 `enhanceGroundAerial` 顶点着色器抬升冬季积雪并在小猪/小鸭占格与划拨轨迹处下陷为 3D 雪槽、四周挤起边缘雪垄；在片元 `#include <normal_fragment_maps>` 实时扰动 PBR 微表面法线呈现立体雪脊受光，冬季棋盘内覆盖蓬松白雪并在踩踏/拨开深槽处露出底层覆霜青绿草坪、冰蓝冷雪槽与亮雪垄。
  - `web/pig-level/3d/view.mjs`：启动时连接 `scenery.setInteractTexture(grass.getInteractTexture())`，冬季指针移动时按概率溅起细碎雪沫，并在 `window.__pig3d` 暴露 `getSnowInteractSample` 与 `stampGround`。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/{design,spec}/pig-game-3d.md`、`docs/task/20261124_场景丰富草地时变与462表盘.md`、`tests/pig-level-3d.test.js`：统一升级 `?v=20261125b` 并新增冬季棋盘踩雪交互校验（`test:pig-web` `119 / 119`、`test:pig-animation` `1 / 1`、`test:pig-3d` `5 / 5` 全部通过）。
- ✅ [2026-11-25] 第一阶段无贴图参数化 PBR 光照改造：升级草地地面与实例化草叶（`?v=20261125a`）
  - `web/pig-level/3d/scenery.mjs`：新增 `PBR_SURFACE_PRESETS`（`ground` 金属度 `0.0` / 粗糙度 `0.86` / 湿 `0.46` / 雪 `0.68`；`lawn` 金属度 `0.0` / 粗糙度 `0.82` / 湿 `0.42` / 雪 `0.74`），将 `groundMat` 与 `lawnMat` 升级为 `THREE.MeshStandardMaterial` 并按雨天湿润度与冬季积雪实时插值粗糙度，暴露 `getGroundPbrState()`。
  - `web/pig-level/3d/grass.mjs`：新增 `PBR_GRASS_PRESET`（金属度 `0.0` / 粗糙度 `0.56` / 湿 `0.28` / 雪 `0.76`），顶点着色器计算世界法线 `vWorldNormal` 与坐标 `vWorldPos`，片元着色器升级为无贴图 Cook-Torrance GGX 微表面 PBR（法线分布 $D$、几何遮蔽 $G$、Schlick 菲涅尔 $F$）+ 叶片逆光次表面透射 + 受草根 AO 调制的半球环境光，`getLightState()` 新增 `metalness` 与 `roughness`。
  - `web/pig-level/3d/environment.mjs`、`web/pig-level/3d/view.mjs`、`tests/pig-level-3d.test.js`：`lightState` 同步导出 `sunIntensity` / `hemiIntensity` / `hemiSkyColor` / `hemiGroundColor`；`window.__pig3d` 新增 `getGroundPbrState()`；通过全部 PBR 校验与测试（`119 / 119`、`1 / 1`、`5 / 5`）。
- ✅ [2026-11-25] 将最新网页版 `web/pig-level/`（`?v=20261124k`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 HTML/MJS 共 14 个文件，并核验全量 22 个核心网页/3D 脚本/SVG 皮肤/入口关卡资源在公网 HTTPS 状态码 `200` 与 SHA-256 与本地逐字节一致。
- ✅ [2026-11-25] 还原概念图 `night_moonlight_concept` 月夜物件/草地光照及 `concept_winter` 冬季平滑雪地与稀疏草叶效果（`?v=20261124k`）
  - `web/pig-level/3d/presets.mjs`：将 `SEASON_BASE.winter.lawn` 调整为 `#5e9690`（`ground` 为 `#dce7f5`），`buildPreset` 中 `lawn` 仅混入 `snowCover * 0.18`，确保冬季保留棋盘内青绿覆霜条纹草坪、外围呈现大片雪白粉雪地。
  - `web/pig-level/3d/scenery.mjs`：升级 `enhanceGroundAerial(material, sharedGround, isInnerLawn)`，冬季柔化外围笔触为粉雪质感并在栅栏灯串下方与木屋门前雪地投出暖金地面光晕及雪地星光闪烁点；夜晚由左后方明月投出银青色漫射光池并在右后木屋前形成暖窗光晕；新增棋盘四角与鹅卵石内缘向内漫延的雪堆以及池塘卵石雪帽（`pondSnowMesh`）；将栅栏暖黄灯串改为仅冬季开启（`fenceBulbInst.visible = isWinter`），使非冬季夜晚聚焦木屋暖窗唯一暖光源；并让地面、草坪、树冠、枝干、木框、栅栏、木屋、灌木、卵石、石板与冬季雪顶全面接入 `nightMix` 冷青靛紫压暗，避免夜晚物件过亮。
  - `web/pig-level/3d/grass.mjs`：将棋盘内草叶比例由 `28%` 降至 `8%` 并收拢至边缘（高度 `0.06~0.12`）、外围跳过池塘范围聚簇分布，露出干净修剪条纹与清晰小猪投影；在顶点着色器按 `uSnow` 与 `aTint` 剔除冬季约 `90%` 外围草叶与 `97%` 棋盘内草叶以呈现平滑大片雪地；在片元着色器将夜间叶尖银青月辉约束在实时阴影遮罩 `(1.0 - shadowMask * 0.88)` 与左上月光光池之内，阴影区保持深青暗部；`getLightState()` 补充暴露 `snowCover`。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/{design,spec}/pig-game-3d.md`、`docs/task/20261124_场景丰富草地时变与462表盘.md`、`tests/pig-level-3d.test.js`：统一升级 `?v=20261124k`，版本检查无残留，`test:pig-web`（`119 / 119`）、`test:pig-animation`（`1 / 1`）、`test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-24] 将最新网页版 `web/pig-level/`（`?v=20261124j`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 HTML/MJS 与新增 `assets/ui/*.svg` 共 19 个更新文件，并核验全量 22 个核心网页/3D 脚本/SVG 皮肤/入口关卡资源在公网 HTTPS 状态码 `200` 与 SHA-256 与本地逐字节一致。
- ✅ [2026-11-24] 严格对齐概念图的物件细节、布局与氛围色彩（`?v=20261124j`）
  - `web/pig-level/3d/scenery.mjs`：重构棋盘分段粗圆木围框（四角立柱帽+冬季雪顶+散落卵石）、粗柱木栅栏（右前短段围合、左前保留开阔池塘豁口，冬季/黄昏点亮下垂暖黄灯串与顶部积雪）、圆木垒墙人字顶对称双暖窗高脚木屋、中偏右山脊风车、左前扩大带缺口荷叶荷花池塘、西北角三簇灌木与条纹围巾笑脸雪人、四角三层深青叠雪松与樱花树（统一添加绘本深色 `outlineOf` 描边）及走廊化聚簇花丛。
  - `web/pig-level/3d/presets.mjs`、`web/pig-level/3d/environment.mjs`：升级春季纯樱粉花冠与柔和乳白晨雾天际、冬季粉紫暮雪天空（`#8c8ec4` / `#cdb9dc`）及深夜星月深靛夜空（`#0f1c47` / `#243875`）。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/{design,spec}/pig-game-3d.md`、`docs/task/20261124_场景丰富草地时变与462表盘.md`：统一升级 `?v=20261124j`，完整验证通过（`test:pig-web` `119 / 119`、`test:pig-animation` `1 / 1`、`test:pig-3d` `5 / 5`）。
- ✅ [2026-11-24] 丰富概念图场景细节、写实 24h 日光光谱、草地/小猪昼夜追光与 `462×462` 环境时钟表盘（`?v=20261124i`）
  - `web/pig-level/3d/scenery.mjs`：新增棋盘原木围边与冬季顶雪条、左前荷花池塘（卵石池沿、荷叶与荷花，冬转冰蓝、夜转深蓝）、路旁绿篱灌木丛与雪帽、冬季/夜晚栅栏暖黄串灯珠与高脚木屋双面暖黄发光窗户，并让未受光照的 `flowerMat` 同步随夜色与夕照压暗过渡。
  - `web/pig-level/3d/environment.mjs`、`web/pig-level/3d/grass.mjs`：新增 24 小时日光光谱关键帧表 `SOLAR_24H_STOPS` / `sampleSolarCycle(dayPhase)`（日出桃金 `#ffb36b` → 正午纯白 `#fffdf6` → 夕照橘红 `#ff7d3e` → 午夜银蓝月光 `#9ec2ff`），大幅收敛夜晚漫反射补光（`hemiLight ~0.44`、`moonLight ~0.24`），并由草叶着色器接入 `uTimeTint` / `uDirectTint` / `uNightMix` / `uSunDir`，使草地随早/中/晚/夜真实演变并在月夜呈现深靛暗调与叶尖清冷银辉。
  - `web/pig-level/3d/models.mjs`、`web/pig-level/3d/view.mjs`：通过 `models.setLightState(lightState)` 每帧将太阳/月亮实时方向 `uLightDir`、24h 光色 `uLightColor` 与 `uNightMix` 传入角色水粉着色器 `toonMat`，保持经典水粉双阶哑光与 `topRim` 柔和表现，仅在明暗交界线（`ndl ≈ 0.16` 附近）叠加高斯衰减暖桃粉次表面散射带（SSS）。
  - `web/pig-level/3d/holo-ui.mjs`：桌面端居中环境设置弹窗扩大至 `540×696`，中心外圈单指针 24h 时钟表盘放大至 `462×462`，手机竖屏与矮横屏同步自适应缩放。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/{design,spec}/pig-game-3d.md`、`docs/task/20261124_场景丰富草地时变与462表盘.md`、`tests/pig-level-3d.test.js`：统一升级 `?v=20261124i` 并通过完整验证（`test:pig-web` `119 / 119`、`test:pig-animation` `1 / 1`、`test:pig-3d` `5 / 5`）。
- ✅ [2026-11-24] 精简天气为晴阴雨三档、落地 SVG 矢量 UI 皮肤与天气换肤并修复夜间月光照明（`?v=20261124f`）
  - `web/pig-level/3d/presets.mjs`、`web/pig-level/3d/audio.mjs`：将 `WEATHERS` 精简为 `['sunny', 'cloudy', 'rain']`（晴/阴/雨，消除“雪”与冬季重叠）；`season === 'winter' && weather === 'rain'` 时降水自动呈现为冬雪飘落（`precip: 'snow'`、`snowCover >= 0.85`、无雷电），音频同步按冬季雪景氛围调度。
  - `web/pig-level/assets/ui/{panel-parchment,btn-close,dial-pointer,center-knob,btn-pill}.svg`、`scripts/serve-pig-level.js`、`web/pig-level/3d/holo-ui.mjs`：落地 5 个纯矢量 SVG 皮肤并开放 `image/svg+xml` 路由；居中环境弹窗改用羊皮纸 SVG 皮肤，时钟圆盘采用通用 `N` 等分公式（外圈 24h 时段仅保留 1 根沿刻度外环旋转的 `dial-pointer.svg` 三角指针、中环 120° 晴阴雨无指针、内环 90° 四季无指针，完全不压汉字），并新增 `WEATHER_UI_THEMES` + 同步着色让全息 UI 卡片与按钮随天气/冬雪/夜晚自动换肤。
  - `web/pig-level/3d/environment.mjs`：修复夜晚主平行光方向平滑转向天空月亮 `uMoonDir` 方位、压暗夜晚双光对冲过曝并保留柔和冷蓝夜空漫反射补光；天空着色器增加 `sunVis` 在夜晚彻底隐藏白天太阳光斑。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/20261124_SVG皮肤表盘精简天气与月光修复.md`、`tests/pig-level-3d.test.js`：统一升级 `?v=20261124f`、更新规格/任务文档与全部自测断言（`test:pig-web` 119/119、`test:pig-animation` 1/1、`test:pig-3d` 5/5 全部通过）。
- ✅ [2026-11-24] 将最新网页版 `web/pig-level/`（`?v=20261124e`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 9 个变更文件并核验全量 17 个 HTML/CSS/MJS 及 `level-1.json` 远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-24] 将环境设置面板升级为居中弹出的大号全息弹窗（`?v=20261124e`）
  - `web/pig-level/3d/holo-ui.mjs`：将 `settingsBg` 与控件提升至弹窗层（`z = 8..9`），点击 `⚙ 环境` 时配合全屏半透明遮罩 `modalBackdrop` 居中弹出（点击遮罩外缘或右上角 `settings-close` 按钮关闭，打开期间阻断底层棋盘点击穿透与滚轮缩放）；竖屏与桌面端卡片放大至 `348×454`（时钟圆盘放大至 `232×232`、按钮行高 `32px`），矮横屏自动切换居中双栏排版；`drawClockDial()`、`resolveClockSector()` 与 `getButtonScreen()` 统一按 `clockDial.w / DIAL_SIZE` 矢量缩放。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/20261124_环境设置居中大弹窗.md`、`tests/pig-level-3d.test.js`：统一升级 `?v=20261124e`、更新规格/任务记录，并校验环境弹窗居中、放大表盘点选与 `settings-close` 关闭交互。
  - 验证：`npm run test:pig-web`（`119 / 119`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-24] 将最新网页版 `web/pig-level/`（`?v=20261124d`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 9 个变更文件并核验全量 17 个 HTML/CSS/MJS 及 `level-1.json` 远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-24] 恢复在小猪身上拖动平移相机，并修复旋转视角后 3D 新手引导手指偏斜问题（`?v=20261124d`）
  - `web/pig-level/3d/models.mjs`、`web/pig-level/3d/view.mjs`：移除 `downOnPig` 平移拦截，恢复左键/单指在小猪身上拖动时正常平移相机（保持拖动 `>8px` 抬手不触发点击离场）；将 `handSprite.center` 设到白手套食指指尖 UV `(0.35, 0.84)`，并直接锚定在目标小猪背部中心上方 `(p.x, 0.62 + lift, p.z)` 随当前相机右向微抬轻按，使 360° 任意旋转视角下引导手指始终精准贴合目标小猪；暴露 `getGuideHandScreen()`。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/20261124_恢复猪身拖动与引导手势视角跟随.md`、`tests/pig-level-3d.test.js`：统一升级 `?v=20261124d`，同步更新规格/任务文档与端到端测试（第 1 关旋转视角后手势贴合校验、PC/移动端猪身拖动平移校验）。
  - 验证：`npm run test:pig-web`（`119 / 119`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-24] 将最新网页版 `web/pig-level/`（`?v=20261124c`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 9 个变更文件并核验全量 17 个 HTML/CSS/MJS 及 `level-1.json` 远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-24] 环境面板升级为 3 指针时钟圆盘（季节/天气/24h）、主光源随时间联动并缩短周期、限制第 1 关引导误点与猪身拖动平移，同时下调移动端草叶数量（`?v=20261124c`）
  - `web/pig-level/3d/environment.mjs`：新增 24h 时段 `TIME_SLOTS`（`morning`/`noon`/`evening`/`night`，对应 早/中/晚/夜），昼夜自动循环周期由 600 秒缩短至 90 秒；主平行光位置 `sunLight.position`、`uSunDir`、仰角/色温、月光与星空随 `dayPhase` 连续变化；新增 `setTimeSlot` / `getTimeSlot` / `getDayPhase` / `getSunPosition`（点击时段同步即时刷新光照）。
  - `web/pig-level/3d/holo-ui.mjs`：使用统一 `DIAL_RINGS` / `DIAL_SECTOR_MAP` 配置表将设置面板中的季节、天气与 24h 时段重绘为 3 指针同心时钟圆盘 `clock-dial`（外圈 24h 时段金橙细长针可随天光流动实时转动、中圈天气天蓝中针、内圈季节青绿短粗针，中心表冠切换天光流动/锁定），极坐标拾取同步兼容 `season-*` / `weather-*` / `time-*` 坐标定位。
  - `web/pig-level/3d/view.mjs`：新增 `downOnPig` 按下命中检测，左键/单指在小猪身上按下拖动时不触发相机平移（空白地面拖拽平移与右键/双指旋转缩放保持不变）；接入 `onTimeSlot` 与 `dayPhase` 实时驱动表盘指针，并在 `window.__pig3d` 暴露 `timeSlot` / `dayPhase` / `getSunPosition()` / `setTimeSlot()`。
  - `web/pig-level/app.mjs`：在第 1 关新手引导前两步期间拦截对非引导目标小猪的点击，保持当前步骤并提示“请先点击手势指引的高亮小猪”与触发轻摇提醒；统一升级资源版本号 `?v=20261124c`。
  - `web/pig-level/3d/grass.mjs`：将手机端 `MOBILE_GRASS_COUNTS` 三档草叶数量由 `36000 / 22000 / 12000` 调整为 `8000 / 4000 / 2000`。
  - `docs/spec/pig-game-3d.md`、`docs/task/20261124_时钟圆盘与引导限制及草叶调整.md`、`tests/pig-level-3d.test.js`：同步更新伪代码规格、任务文档、测试用例（验证第 1 关引导拦截、PC/移动端猪身拖动不平移、3 指针时钟圆盘冬雪及早/晚/夜主光源方向联动与移动端草叶数）。
  - 验证：`npm run test:pig-web`（`119 / 119`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-24] 为 3D 结算弹窗补充全屏暗色遮罩与模态点击拦截（`?v=20261124b`）
  - `web/pig-level/3d/holo-ui.mjs`、`web/pig-level/3d/view.mjs`：新增全屏半透明遮罩 `modalBackdrop`（`#2b140c`、`opacity: 0.56`、`renderOrder: 111`）覆盖背景 HUD 与棋盘，弹窗打开时拦截底层误触及滚轮缩放并随重开/切换自动关闭；暴露 `hasModalBackdrop()`。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/2026-11-24_结算弹窗遮罩.md`、`tests/pig-level-3d.test.js`：同步升级 `?v=20261124b`、更新规格/任务记录并校验遮罩显隐与穿透拦截。
  - 验证：`npm run test:pig-web`（`119 / 119`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-24] 将最新网页版 `web/pig-level/`（`?v=20261124a`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 11 个变更/新增文件（含 `level-1.json`）并核验全量 17 个 HTML/CSS/MJS 及 `level-1.json` 远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-24] 新增新手第 1 关默认入口并加入 3D/2D 新手点击引导提示（`?v=20261124a`）
  - `web/pig-level/level-1.json`、`web/pig-level/{index.html,app.mjs,style.css}`：新增依据实机截图记录重建的 `4 × 3` 第 1 关（6 只 2 格小猪，6 步通关顺序 `1→5→2→4→6→3`，`victory_verified`），并将首页默认关卡由第 48 关调整为第 1 关；2D 视图同步新增 `.hint-hand` 与 `.guide-banner` 新手提示条。
  - `web/pig-level/3d/{textures,models,holo-ui,view,scenery,environment,grass}.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/2026-11-24_新增第一关及新手引导提示.md`：新增 `handPointer()` 卡通白手套点击手势贴图与 `markers.handSprite` 轻按动画，全息 UI 新增棋盘下方不拦截点击的 `guide-banner` 呼吸提示条（第 1 关前两步及受阻引导），版本号统一升至 `?v=20261124a`。
  - 验证：`npm run test:pig-web`（`119 / 119`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-24] 将最新网页版 `web/pig-level/`（`?v=20261123h`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 10 个变更文件并核验全量 16 个 HTML/CSS/MJS 文件远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-24] 提高夏季草地、草坪地面与远景丘陵饱和度（`?v=20261123h`）
  - `web/pig-level/3d/presets.mjs`：`SEASON_BASE.summer` 调整为 `grassRoot: '#3ea824'`、`grassTip: '#8ee632'`、`lawn: '#62cb34'`、`ground: '#48ac26'`、`hillColor: '#52b832'`。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`：同步升级 `?v=20261123h` 与夏季预设伪代码规格。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-23] 将最新网页版 `web/pig-level/`（`?v=20261123g`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 10 个变更文件并核验全量 16 个 HTML/CSS/MJS 文件远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-23] 修复手机双指旋转视角后全息 UI 消失隐患并升级资源版本（`?v=20261123g`）
  - `web/pig-level/3d/holo-ui.mjs`：取消正交 HUD `root.rotation.y` 偏航倾斜（防止旋转视角后在移动端被裁剪或触发着色器异常），扩展 `uiCam` 纵深至 `[-1000, 1000]`、开启 `DoubleSide` 与 `frustumCulled = false`，将默认 `uClipRect` 收敛为 `[-32000, 32000]` 兼容移动端 GLSL ES `mediump float`，并在 `resize()` 时重绘当前状态纹理、对 `update(dt, time)` 做 `Number.isFinite` 守卫。
  - `web/pig-level/3d/post.mjs`、`web/pig-level/3d/view.mjs`：`applyTier()` 切档时同步调用 `renderer.setSize()`，`low` 档 `renderScene()` 渲染前显式 `renderer.clear()`；`fitCamera()` 保留 `panOffset`、补充 `orientationchange` / `visualViewport` 监听，并对双指捏合旋转 `dx/dAngle/ratio` 做有限值校验；同步更新 `?v=20261123g`、规格与测试。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-23] 将最新网页版 `web/pig-level/`（`?v=20261123f`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；增量上传 9 个变更文件并核验全量 16 个 HTML/CSS/MJS 文件远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-23] 实现 PC 右键/滚轮鼠标地面射线点锚定及手机双指比例中心旋转缩放并优化惯性手感、取消双击地面复位（`?v=20261123f`）
  - `web/pig-level/3d/view.mjs`：新增独立探测相机 `probeCam`、`pivotMode`（`none`/`spin`/`wheel`）与 `pickGroundAt()` / `pickGroundTarget()` / `lockPivotToScreen()` 解析闭合反解辅助函数：PC 右键旋转围绕按下处地面射线交点，PC 滚轮缩放锁定光标下方地面交点并清空残余自转速度；手机双指旋转与捏合缩放实时围绕两指比例中心对应地面点；渲染帧 `frame()` 按当前姿态同步反解 `panOffset`（放宽至 `[-28, 28]`）消除过渡弦线漂移，大幅收紧旋转惯性（最大角速度 `7.5 -> 2.6 rad/s`、阻尼 `3.8 -> 8.5/s`、松手停顿 `>45ms` 清零），并移除 `dblclick` 监听以取消点击地面复位（保留 `V` 键与全息复位按钮）。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/2026-11-23_鼠标及双指中心旋转缩放.md`、`tests/pig-level-3d.test.js`：同步升级 `?v=20261123f`、修复 `index.html` 多余闭合标签、更新规格文档、任务记录与 PC/移动端偏心锁点精准度校验。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-23] 将最新网页版 `web/pig-level/`（`?v=20261123d`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；核验全量 HTML/CSS/MJS 文件远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-23] 改为双指 360° 无极滑动/拧转旋转与缩放高度自动计算俯仰角（`?v=20261123d`）
  - `web/pig-level/3d/view.mjs`：去掉 `targetYaw` 的 `±0.62` 限制并加入 `applySpin()` / `yawVel` 指数阻尼惯性滑行（按下或复位立即刹停，`resetCamera()` 按 `[-π, π]` 就近回正）；`pinchInfo()` 记录两指角度，双指仅控制垂直轴无极旋转（扭转 `dAngle` 解卷绕 + 纯平行横滑补充）与捏合缩放，不再由 `dy` 手动拉俯仰；新增 `autoPitchForZoom(z)` 让缩放高度自动计算俯仰角（`0.58~1.24 rad`）；双指先后抬指回 1 指时同步残余手指坐标防止镜头瞬移与误点。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/2026-11-23_双指无极旋转与自动俯仰.md`、`tests/pig-level-3d.test.js`：同步升级 `?v=20261123d`、伪代码规格、任务文档与双指无极拧转/惯性/自动俯仰测试。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过。
- ✅ [2026-11-23] 将最新网页版 `web/pig-level/`（`?v=20261123c`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；核验全量 HTML/CSS/MJS 文件远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-23] 优化默认镜头内圈棋盘填满适配并将手机端草叶每档降一档（`?v=20261123c`）
  - `web/pig-level/3d/view.mjs`：`fitCamera()` 贴合内圈棋盘实际边界（`hw = cols/2 + 0.15`、`hh = rows/2 + 0.15`、`y = 0..0.92`），横屏以安全区高度 `safeH * 0.96`、竖屏以透视前边宽度 `safeW * 0.96` 为基准填满并迭代精准居中 `baseLookTarget`；暴露 `getBoardScreenBounds()` 与 `getGrassCount()`。
  - `web/pig-level/3d/grass.mjs`：新增 `grassCountForTier()` 查表映射，桌面端维持 `140000 / 36000 / 22000`，手机端每档往下降一档为 `36000 / 22000 / 12000`（软光栅 `1500`）。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/2026-11-23_镜头填满适配与手机草叶降档.md`、`tests/pig-level-3d.test.js`：统一升级 `?v=20261123c`、同步伪代码与任务记录，并补充镜头占满率与手机草叶数量校验。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`5 / 5`）全部通过，横/竖屏实景截图居中填满。
- ✅ [2026-11-23] 将最新网页版 `web/pig-level/`（`?v=20261123b`）同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 目标路径：`c.aasc.us:/home/as/a/game/pig-game/`；核验全量 HTML/CSS/MJS 文件远端与公网 HTTPS SHA-256 与本地逐字节一致，HTTP 状态码 `200`。
- ✅ [2026-11-23] 反转 PC/移动端镜头拖拽交互并修复局域网 HTTP 桌面端高画质默认判定（`?v=20261123b`）
  - `web/pig-level/3d/view.mjs`：将 PC 左键/手机单指拖拽改为 `applyPan` 平移视角（`<= 8px` 轻点仍正常选中 UI/小猪），PC 右键与手机双指中心拖动改为旋转视角（`targetYaw` / `targetPitch`），同时保留双指捏合缩放与右键弹窗拦截；新增 `window.__pig3d.getCameraState()`。
  - `web/pig-level/3d/post.mjs`：`detectInitialTier()` 对非移动端多核（`cores > 4`）且浏览器在非 HTTPS 下隐藏 `navigator.deviceMemory` 的情况按 `8GB` 回退，避免 `http://192.168.x.x` 桌面端默认误降至 `medium`。
  - `web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`、`docs/spec/pig-game-3d.md`、`docs/task/2026-11-23_反转镜头拖拽与局域网高画质适配.md`、`tests/pig-level-3d.test.js`：同步升级 `?v=20261123b`、伪代码规格、任务文档与 PC/手机拖拽手势校验。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`4 / 4`）全部通过。
- ✅ [2026-11-23] 修复 3D 结算弹窗按钮与文字重叠，并为关卡滑动列表增加像素级遮罩（`?v=20261123a`）
  - `web/pig-level/3d/holo-ui.mjs`：`modalBg` 改为自适应宽高并划分上下文字/按钮分区与分隔线，消除按钮顶部压住副标题的问题；`h <= 34` 双行徽章（如 `第 118 关 / 自由试玩`）拉开上下行距，`settingsBg` 增加矮屏防溢出约束；在 `CARTOON_VERT` / `CARTOON_FRAG` 新增 `uSelfRect`、`uClipRect` 与 `uClipFeather`（`6px` 渐隐），配合 `pickerBg` 圆角凹槽底板、5 行平滑缓冲及 `hitWidget` 遮罩区间命中限制，解决滑动穿帮并支持平滑裁剪进出。
  - `web/pig-level/style.css`、`web/pig-level/{index.html,app.mjs}`、`web/pig-level/3d/*.mjs`：补充窄屏 `.win-card` 弹性间距，静态资源版本号统一升至 `?v=20261123a`。
  - `docs/spec/pig-game-3d.md`、`docs/task/2026-11-23_修复弹窗按钮重叠与关卡列表遮罩.md`、`tests/pig-level-3d.test.js`：同步伪代码规格、任务记录与第 46 关胜利弹窗间距/关卡列表半行滚动遮罩验收测试。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`4 / 4`）全部通过；PC `1280×720` 与手机 `390×844@2x` 实景截图 `0` 报错，弹窗图文分离、列表遮罩滑动自然。
- ✅ [2026-11-22] 基于外网原版底座叠加远景雾化、5 瓣星形花、鲜艳红提示贴花与切窗防误降档（`?v=20261122o`）
  - `web/pig-level/3d/{environment,scenery,grass}.mjs`：`environment.mjs` 暴露 `getHorizonColor()`；`scenery.mjs`（`groundMat`/`lawnMat`）与 `grass.mjs` 在 `20.0~36.0` 范围按 `uHorizonColor` 做柔和低饱和空气透视雾化；`scenery.mjs` 保留外网花朵数量上限（`1800 / 900 / 420`）与山丘正弦聚簇分布，并将 `high/medium` 升级为 8 顶点交叉双面 5 瓣星形花面片（`high` 带微风摆动、`low` 保持圆片），同步贴合丘陵高度。
  - `web/pig-level/3d/{textures,models}.mjs`：新增手绘 `flowerSprite()`；`hintDecal()` 改为高饱和鲜艳红（`#ff2432` / `#ff5454`）环形光晕与角标，`models.mjs` `bodyDecalMat` 补全 `#include <tonemapping_fragment>` 与 `#include <colorspace_fragment>`。
  - `web/pig-level/3d/{post,view,holo-ui}.mjs`、`web/pig-level/{app.mjs,index.html}`：`post.mjs` 改为跳过首轮窗口并需连续 2 个统计周期（约 5 秒）`< 38fps` 才降档，`view.mjs` 在 `visibilitychange` / `focus` / `blur` 时调用 `resetFpsMonitor()` 防切换窗口误降档，所有静态资源版本号统一升至 `?v=20261122o`。
  - `tests/pig-level-3d.test.js`、`docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md`、`docs/task/2026-11-22_猪了个猪3D场景画面美化.md`：同步伪代码规格、设计/任务记录与连续两周期降档单测。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`4 / 4`）全部通过，零控制台/页面报错；独立 GPU Chromium 实景截图核验 PC `1360×820` `high` 档与手机竖屏 `390×844@2x` `medium` 档渲染正常。
- ✅ [2026-11-22] 将 3D 场景及网页代码完全还原为外网版本（`?v=20261122c`）
  - `web/pig-level/{index.html,app.mjs,style.css,engine.mjs}` 与 `web/pig-level/3d/*.mjs`：全部恢复至与外网 `https://c.aasc.us/mnt/game/pig-game/` 完全一致（逐文件 `diff -q` 零差异），取消前述雾化、池塘、星形花面片、夏天改色、去掉底椭圆、默认 78° 俯角与取消双击复位等改动。
  - `tests/pig-level-3d.test.js`、`docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md`、`docs/task/2026-11-22_猪了个猪3D场景画面美化.md`：同步回退测试断言与文档记录。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过，零控制台/页面报错。
- ✅ [2026-11-22] 3D 场景整体回归外网原版为主并保留雾化、池塘、当前花朵模型与夏天草色，同步最俯视默认视角与取消双击地板复位（`?v=20261122n`）
  - `web/pig-level/3d/{presets,textures,models,scenery,grass,environment,post}.mjs`：整体回退为外网版本光照、天气、后期、草地不均匀分布（`140k / 36k / 22k`、棋盘内 `28%`、叶宽 `0.072`）与卵石/栅栏/树木构图，保留并融合：① `scenery.mjs` 与 `grass.mjs` 20～36 格远景雾化（`aerial`）；② 左下角渐变荷花池塘及环境抽屉「池塘」本地开关；③ 花采用外网分布（`1800 / 900 / 420` 环形聚集并避开池塘）搭配现在的 5 瓣星形交叉面片模型（`high` 档风摆、`low` 档圆片）；④ 保持去掉猪底部暗椭圆且猪体受光跟随真实 `sunDir`；⑤ `SEASON_BASE.summer` 保留当前草地与草叶配色（`grassRoot: #61a843`、`grassTip: #94cc56`、`lawn: #94d762`、`ground: #64ab46`、`hillColor: #6bb44d`）。
  - `web/pig-level/3d/{view,holo-ui}.mjs`、`app.mjs`、`index.html`：`DEFAULT_PITCH` 调整为最俯视 `1.36`（约 `78°`）并改进 `fitCamera()` 按 `holoUI` 安全边距校验全棋盘角点完整入镜；移除画布 `dblclick` 监听以去掉点击/双击地板触发的相机复位（保留「视角复位」按钮与 `V` 键）；环境设置抽屉精简为只保留「池塘」开关；统一递增模块版本号至 `?v=20261122n`。
  - `tests/pig-level-3d.test.js`、`docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md`、`docs/task/2026-11-22_猪了个猪3D场景画面美化.md`：同步更新预设/池塘开关/双击不复位校验及设计实现文档。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；`DISPLAY=:0` 独立硬件 GPU Chromium 实景截图核验第 48 关春晴、第 48 关夏晴、第 70 关秋晴、第 100 关冬雪竖屏（`390×844`）与第 61 关铁笼关卡（全部 `medium` 档 `60fps`，`0` 报错，全内棋盘完整入画）。
- ✅ [2026-11-22] 精准还原外网春晴草地与草叶色度并新增草叶菲涅尔天光边缘反光（`?v=20261122m`）
  - `web/pig-level/3d/post.mjs`、`environment.mjs`、`scenery.mjs`：将后期 `uSaturation` 调回 `1.0`、`uSplitStrength` 设为 `0.0`；晴天 `hemiLight` 恢复纯净 `#fff7e8` 且不叠加 `rimLight` 洗亮平地（仅阴雨/黄昏轻度介入）；统一将云影区间收拢至 `mix(0.82, 1.02, ...)`。
  - `web/pig-level/3d/grass.mjs`：移除 `hueShift` 还原外网草叶原色与 `vTint > 0.87` 麦草比率，叶片晴天保持 `1.0` 原色基准、阴雨/冬雪/笼夜随 `uGroundLight` 等比联动而草根（`vY<=0.05`）仍严格对齐地面；在 `vY > 0.18` 叠加菲涅尔天光边缘反光 `rim`（`pow(1 - ndv, 3)`，雨湿增强、阴影削弱）。同步更新 `docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md`、`docs/task/2026-11-22_猪了个猪3D场景画面美化.md` 及入口 `?v=20261122m`。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；独立硬件 GPU Chromium（`DISPLAY=:0`）实景对比第 48 关春晴与外网右侧草区均值基本重合（`HSV 85.3° / S 47.0%` vs 外网 `HSV 85.5° / S 46.1%`），并核验春阴、春雨、秋晴、冬雪与第 61 关铁笼月夜（均为 `medium` 档 `60fps`，`0` 报错）。
- ✅ [2026-11-22] 恢复外网春天草色并统一全季节×全天气草根与地面无缝过渡（`?v=20261122l`）
  - `web/pig-level/3d/presets.mjs`：恢复 `SEASON_BASE.spring` 外网草地与地面原色（`grassRoot: #74bf54`、`grassTip: #b4e36e`、`lawn / lawnLit: #96d462`、`ground: #78c252`、`hillColor: #7cc458`）。
  - `web/pig-level/3d/environment.mjs`：按 Three.js `MeshToonMaterial` 水平地表（`N=(0,1,0)`）受光公式累加太阳、月光、轮廓光与半球天光生成权威 `groundLight`，随 `getAtmosphere()` 下发至草地着色器。
  - `web/pig-level/3d/scenery.mjs` & `grass.mjs`：统一 `scCloud` 区间为 `0.72..1.10`；草根（`vY<=0.05`）直接匹配地面/草坪线性纹理均值与占格 AO，在 `vY=0.05..0.35` 渐入单株色相、15% 麦穗、亮斑、湿润反光与雪尖，消除阴雨/冬雪/笼夜下的草根接缝与亮斑断层。
  - `web/pig-level/3d/post.mjs`：减弱冷暖分离强度（`uSplitStrength: 0.12 → 0.06`）并仅作用于暗部，同步更新 `docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md`、`docs/task/2026-11-22_猪了个猪3D场景画面美化.md` 与 `?v=20261122l`。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；独立硬件 GPU Chromium（`DISPLAY=:0`）实景截图核验第 48 关春晴/春阴/春雨、第 70 关秋晴、第 100 关冬雪及第 61 关铁笼月夜（均为 `medium` 档 `60fps`，`0` 报错）。
- ✅ [2026-11-22] 猪了个猪 3D 场景美化设计稿补充阴天/雨天降光设定（仍只做设计，未改代码）
  - `docs/design/pig-game-3d-scene-polish.md` 与任务文档：下调 `WEATHER_BASE` 阴天（`sunIntensity 1.4→1.05`、`hemiIntensity 1.06→0.88`）与雨天（`sunIntensity 1.08→0.78`、`hemiIntensity 1.02→0.82`）光照强度，拉开晴/阴/雨明暗氛围并突出雨天暖窗与闪电对比。
- ✅ [2026-11-22] 移除猪底部暗椭圆接触阴影贴片（`?v=20261122k`）
  - `web/pig-level/3d/models.mjs`：移除 `shadowGeo`、`shadowMat` 与 `createActor()` 中的 `shadowMesh`，统一由实时太阳阴影贴图和棋盘占格 AO 表现接触暗部，画面更清爽且减少约百个 draw call；同步更新 `docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md` 与 `?v=20261122k`。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；独立硬件 GPU Chromium 实景核验第 48 关春晴截图（`medium` 档 `60fps`，`0` 报错）。
- ✅ [2026-11-22] 提高春天草地与地面明度（`?v=20261122j`）
  - `web/pig-level/3d/presets.mjs`、`grass.mjs`、`scenery.mjs`：将 `SEASON_BASE.spring` 提亮至 `grassRoot: #84cf62`、`grassTip: '#c5ee7f'`、`ground: '#86ce60'`、`lawn / lawnLit: '#a6df74'`、`hillColor: '#8ad066'`，保持草根与地面无缝衔接；同步更新 `docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md` 与 `?v=20261122j`。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；独立硬件 GPU Chromium 实景核验第 48 关春晴截图（`medium` 档 `60fps`，`0` 报错）。
- ✅ [2026-11-22] 春、秋、冬三季草色恢复外网原版配色（`?v=20261122i`）
  - `web/pig-level/3d/presets.mjs`、`grass.mjs`、`scenery.mjs`：恢复外网版本春（`#74bf54 → #b4e36e` / `lawnLit #96d462` / `ground #78c252`）、秋（`#c8a85a → #f0cf72` / `lawnLit #dfc274` / `ground #c6a65c`）、冬（`#9cb5aa → #f6fafc` / `lawnLit #ebf3f7` / `ground #e2ecf2`）三季草色与地面/草坪配色，保留 54k 草叶密度、根部无缝融合与阴雨降亮效果；同步更新 `docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md` 与 `?v=20261122i`。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；独立硬件 GPU Chromium 实景核验第 48 关春晴、第 70 关秋晴与第 100 关冬雪竖屏（`medium` 档 `60fps`，`0` 报错）。
- ✅ [2026-11-22] 调低春天草地饱和度至柔和水粉嫩绿（`?v=20261122h`）
  - `web/pig-level/3d/presets.mjs`、`grass.mjs`：将 `SEASON_BASE.spring` 调整为 `grassRoot: #72a85f`、`grassTip: #a1c776`、`ground: #72a75e`、`lawn / lawnLit: #a0cb7d / #a2cc80`、`hillColor: #78ac65`，去掉偏荧光感同时保持草根与地面无缝衔接；同步更新 `docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md` 与 `?v=20261122h`。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；独立硬件 GPU Chromium 实景核验第 48 关春晴截图（`medium` 档 `60fps`，`0` 报错）。
- ✅ [2026-11-22] 提升草地密度、根部融合度与色彩层次（`?v=20261122g`）
  - `web/pig-level/3d/grass.mjs`、`presets.mjs`：`medium` 档草叶增至 `54,000`、`low` 档增至 `28,000`（`high` `140,000`），棋盘内占草比例收至 `16%` 并将草叶基底加宽至 `0.082`；移除草叶整体 `* 0.82` 压暗，改为草根（`vY=0`）直接衔接 `uGroundColor` / `uLawnColor` 实现与地面/草坪无缝融合；中上段加入青翠 ↔ 暖嫩绿单株色相变化与 15% 金色麦草秆，并在不过曝前提下恢复大尺度暖阳/冷荫斑块对比；同步更新 `docs/spec/pig-game-3d.md` 与 `?v=20261122g`。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；独立硬件 GPU Chromium 实景核验第 48 关春晴与春雨截图（`medium` 档 `60fps`，`0` 报错），草根自然融入地面、草丛饱满且色差丰富。
- ✅ [2026-11-22] 下调草地整体亮度并修正猪受光面与投影方向一致（`?v=20261122f`）
  - `web/pig-level/3d/models.mjs`、`environment.mjs`、`view.mjs`：修复 `models.mjs` 中 `uLightDir` 硬编码为 `(-0.74, 0.44, 0.50)` 与太阳方向 `+X` 相反的问题，改为通过 `environment.getAtmosphere().sunDir` 实时同步主太阳方向，使猪体受光面与地面/树木投影方向一致。
  - `web/pig-level/3d/grass.mjs`、`presets.mjs`：草叶整体乘以 `0.82` 降亮、收拢 `patchTint`/`cloud` 亮斑上限（`1.05`/`1.04`）并随阴雨天 `uAmbientScale` 自动减弱晒亮斑块；同步微调四季 `grassRoot`/`grassTip` 色阶并更新 `docs/spec/pig-game-3d.md`、递增 `?v=20261122f`。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；独立 Chromium 实景截图核验第 48 关春晴/春阴/春雨，草地亮度柔和、猪亮面与投影方向一致且 `0` 报错。
- ✅ [2026-11-22] 下调阴雨天环境光与着色器同步（`?v=20261122e`）
  - `web/pig-level/3d/presets.mjs`、`environment.mjs`：阴天调整为 `sunIntensity: 0.85 / hemiIntensity: 0.54 / ambientScale: 0.80`，雨天调整为 `0.58 / 0.44 / 0.68`（晴天 `1.0`、雪天 `0.94`），并在天气过渡时平滑插值 `ambientScale`。
  - `web/pig-level/3d/grass.mjs`、`models.mjs`、`scenery.mjs`、`view.mjs`、`app.mjs`、`index.html`：草叶、小猪材质与花朵同步接入 `ambientScale`（猪体保留轮廓光确保可读），并同步更新 `docs/spec/pig-game-3d.md`、`docs/design/pig-game-3d-scene-polish.md`、`tests/pig-level-3d.test.js`。
  - 验证：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过，独立 Chromium 实景截图核验第 48 关春阴与春雨亮度渐变自然、`0` 报错。
- ✅ [2026-11-22] 完成猪了个猪 3D 场景画面美化实现与验收
  - 先更新 `docs/spec/pig-game-3d.md` 伪代码，随后完成 `web/pig-level/3d/{presets,textures,models,scenery,grass,environment,post,holo-ui,view}.mjs` 及 `app.mjs`、`index.html`、`tests/pig-level-3d.test.js` 修改，并统一递增入口与更新模块版本号至 `?v=20261122d`。
  - 主要改动：棋盘贴地圆角原木框 + 冬季雪檐 + 下沉暖土带与碎卵石；棋盘淡格线与动态猪间占格 AO；6 组微调色差猪材质 + 暖白 Fresnel 轮廓光 + 接触软阴影放大加深；花按画质分档（high 摆动花带 1100 / medium 静止花带 560 / low 收紧散花 420）+ 近环灌木团；加粗栅栏 + 冬/夜暖色灯串；左下渐变荷花池塘；平滑树冠内收与树下季节贴花；木屋暖窗自发光与地面光斑；远景剪影林线与距离色彩透视；阴天（`sun 1.05 / hemi 0.88`）与雨天（`sun 0.78 / hemi 0.82`）降光；铁笼关月夜蓝紫基调、加粗笼杆与 `steelGlow` 发光计数牌；逆光轮廓灯与后期有效饱和度（`1.08`）/冷暖分色/中档柔光（`0.10`）/高档水粉纸纹；环境抽屉新增 4 个本地 `localStorage` 装饰开关。
  - 验证结果：`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）、`npm run test:pig-3d`（`3 / 3`）全部通过；并在 `DISPLAY=:0` 独立硬件 GPU Chromium 下核验第 48 关春晴/雨天、第 70 关秋晴、第 61 关铁笼月夜、第 100 关冬雪竖屏实景截图（`medium` 档 `60fps`，`0` 报错）；已从 `docs/todo.md` 移除已完成条目。
- ✅ [2026-11-22] 猪了个猪 3D 场景美化设计稿完成定稿（只做设计，未改代码）
  - 确认最终一项待定项：默认镜头俯角先不降（保持现状约 52°，仅预留 `DEFAULT_PITCH` 常量便于后续调整）。4 项需求已全部落盘至 `docs/design/pig-game-3d-scene-polish.md`、`docs/task/2026-11-22_猪了个猪3D场景画面美化.md`、`docs/design.md` 与 `docs/todo.md`（标记为待实现）。
- ✅ [2026-11-22] 猪了个猪 3D 场景美化设计稿补充需求确认（仍只做设计）
  - `docs/design/pig-game-3d-scene-polish.md`：棋盘改为不抬高，用贴地木框和下沉土带区分边界；花按画质分档（high/medium 用花带，low 用收紧散花）；新增“装饰”开关（池塘/灯串/花带灌木/远景林线，存 `localStorage`，不走远端配置）；默认俯角仍待确认。同步更新 task 文档与 `docs/todo.md`。
- ✅ [2026-11-22] 完成猪了个猪 3D 场景画面美化设计稿（只做设计，未改代码）
  - 新增 `docs/design/pig-game-3d-scene-polish.md`（8 项现状问题诊断、季节色板、L0～L4 分层构图、光照与后期、季节/天气/铁笼月夜专项、档位性能预算、验收标准）和 `docs/task/2026-11-22_猪了个猪3D场景画面美化.md`；`docs/design.md` 增加索引，`docs/todo.md` 增加待确认实现项。
  - 依据：本地 Chromium 截取第 48/70/61/100 关现状画面，并生成春季晴天与冬季黄昏概念参考图。
- ✅ [2026-11-22] 修复冬季积雪草叶未参与阴影计算的问题
  - 修复 `web/pig-level/3d/grass.mjs` 片元着色器执行顺序：此前冬季草尖积雪（`uSnow`）在方向光与云影之后覆盖为纯白导致约 85% 阴影被抵消；现将 `uSnow` 与 `uWet` 移至 `shadowK` 云影和 5 点 PCF 太阳阴影之前融合，使冬季雪草同样清晰呈现树影、木屋与栅栏冷青投影，并同步递增 `?v=20261122c` 模块版本参数。
  - 验证与发布：`npm run test:pig-3d`（`3 / 3`）、`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）全部通过；已在 `DISPLAY=:0` 独立 Chromium 核验第 113 关冬季雪草投影截图与公网 `https://c.aasc.us/mnt/game/pig-game/?level=113&weather=sunny` 3D 加载（`0` 报错，SHA-256 一致）。
- ✅ [2026-11-22] 深化草地阴影线性压暗与丘陵贴合，并统一 ES 模块版本参数彻底消除外网缓存错配
  - 草地阴影深化与地形贴合（`web/pig-level/3d/geometry.mjs`、`scenery.mjs`、`grass.mjs`）：抽出共享地形高度函数 `groundHeight()`，为草地增加 `aBaseY` 使外围丘陵草叶与树木贴合坡面不再埋地；草地阴影片元改用 `bias=0.0009`、5 点 PCF 采样与匹配地面的线性阴影倍率 `vec3(0.22, 0.30, 0.38)`，实测树影内草叶均色压暗至 `[55, 116, 53]`（受光草叶 `[150, 183, 103]`）。
  - 修复外网 ES 模块旧缓存报错（`index.html`、`app.mjs`、`3d/*.mjs`）：为入口与全部内部 `.mjs` 导入统一附加 `?v=20261122b` 版本号，解决浏览器旧缓存 `geometry.mjs` 缺少 `shadeGradient` 导出导致回退 2D 的问题。
  - 验证与发布：`npm run test:pig-3d`（`3 / 3`）、`npm run test:pig-web`（`118 / 118`）、`npm run test:pig-animation`（`1 / 1`）全部通过；已同步至 `https://c.aasc.us/mnt/game/pig-game/` 核验 SHA-256 一致，且独立 Chromium 实测公网与局域网 `192.168.1.39` 3D 加载均 `0` 报错。
- ✅ [2026-11-22] 强化猪头渐变与饱和度、修复手机端 HiDPI 分辨率模糊，并为草地接入实时阴影采样
  - 猪头渐变与饱和度（`web/pig-level/3d/geometry.mjs`、`models.mjs`）：新增 `shadeGradient()` 并在 `mergeParts()` 中保留部件顶点色，将猪头着色由单色升级为下颌深珊瑚红（`#d9635e`）→ 额顶暖蜜桃（`#faafa6`）渐变，同步加深躯干/鼻筒/腮红/双耳饱和度，并在 `toonMat` 叠加 `wrapGrad` 曲率渐变。
  - 手机端高分屏清晰度（`web/pig-level/3d/post.mjs`、`holo-ui.mjs`）：移除高像素手机降为 `low` 的限制，并通过 `computePixelRatio()` 在 `high`/`medium`/`low` 档分别保持 `2.5x`/`2.0x`/`1.75x` DPR 上限；`holo-ui.mjs` 文本画布最高采用 `3x` 采样，消除手机端退化为 `1x` 的模糊感。
  - 草地实时阴影采样（`web/pig-level/3d/environment.mjs`、`grass.mjs`、`view.mjs`）：`environment.mjs` 暴露主太阳方向光阴影贴图与矩阵，草地着色器通过 4 点 PCF 采样 `uShadowMap`，使树木、木屋、栅栏与小猪阴影直接投射并压暗草叶（冷青阴影 `mix(1.0, [0.54,0.64,0.72])`）。
  - 验证与发布：`npm run test:pig-3d` `3 / 3`、`npm run test:pig-web` `118 / 118`、`npm run test:pig-animation` `1 / 1` 全部通过（含移动端 `390×844@2x` 画布 `780×1688` 与实景截图核验）；已 `rsync` 发布至 `https://c.aasc.us/mnt/game/pig-game/` 并核对核心文件 SHA-256 一致。
- ✅ [2026-11-22] 拉开晴天光照亮暗反差、修复眨眼眼球定位与列表背景 Hover、增强关卡列表惯性、新增小鸭逃出动画与计时炸弹实时倒计时
  - 光照亮暗反差（`web/pig-level/3d/{models,textures,presets,environment,scenery,grass}.mjs`）：`toonMat` 改为侧前斜射双阶水粉着色（亮部 `1.16` + 高光阶、暗部暖玫瑰可可 `vec3(0.48, 0.38, 0.45)`、接触阴影 `0.38`），压深 `gradient3` 四阶暗部，晴天 `sunIntensity=2.55`、`hemiIntensity=0.58`（`groundColor #5a7d3e`），`camBound` 扩至 `22` 并为全部树冠开启 `castShadow/receiveShadow`，草地增加大尺度暖光区（`1.16`）与云影冷区（`0.72`）层次。
  - 细节与机制完善：
    - `web/pig-level/3d/models.mjs`：猪眼改为以眼窝中心 `Y=0` 为局部原点构建并整体偏移 `eyeMesh.position.y`，彻底修复眨眼压扁时眼球掉出头部的问题。
    - `web/pig-level/3d/holo-ui.mjs`：关卡列表拖动启用指数平滑初速度累加（`×52`）与低阻尼长惯性衰减（`pow(0.24, dt)`），滚轮叠加惯性；禁用 `pickerBg` 与 `card` 类底板的 hover 变色与缩放。
    - `web/pig-level/3d/view.mjs`：小鸭离场时通过空格 BFS 寻路生成至棋盘边缘外路径，播放蹦跳摇摆跑出、压草与尾迹粒子动画；炸弹归零爆炸准确落位在对应炸弹小猪位置。
    - `web/pig-level/app.mjs`：新增计时炸弹每秒倒计时（`1000ms` tick），归零触爆失败，撤回保底恢复至少 15 秒；最后 10 秒炸弹球体脉冲闪烁提示。
  - 验证与发布：`npm run test:pig-3d` `3 / 3`、`npm run test:pig-web` `118 / 118`、`npm run test:pig-animation` `1 / 1` 全部通过（在 `DISPLAY=:0` 独立 Chromium 实测第 48 关晴天明暗对比、第 113 关冬晴倒计时 `79->77`、第 63 关小鸭逃出动画及眼位偏移）；已 `rsync` 同步至 `https://c.aasc.us/mnt/game/pig-game/` 并核对 12 个核心文件 SHA-256 一致。
- ✅ [2026-11-21] 修复 3D 后期渲染色彩空间过饱和与草叶根部偏暗，并切换至 `DISPLAY=:0` 独立硬件 GPU Chromium（DebugPort `9333`）验证发布
  - 修复 `web/pig-level/3d/post.mjs` 的 `quadMat` 缺少 `#include <tonemapping_fragment>` 与 `#include <colorspace_fragment>` 导致的线性颜色直出过饱和与暗部压深；将饱和度倍增回归 `1.0`、对比度微调柔和化为 `0.08`，并调整桌面端硬件 GPU 2 核设备默认运行于 `medium`（阴影 + 后期、`pixelRatio=1`）。
  - 同步调整 `web/pig-level/3d/presets.mjs`、`web/pig-level/3d/grass.mjs` 与 `web/pig-level/3d/view.mjs`：提亮草叶根部 `grassRoot`（春 `#74bf54` / 夏 `#68b84c` / 秋 `#c8a85a` / 冬 `#9cb5aa`）、着色器渐变从 `0.25` 起跳并提高云影/色块暗部下限至 `0.93~0.94`，曝光调为 `1.04`、`sunny` 主光 `1.85`、`medium` 草叶数调优为 `36000`。
  - 更新 `tests/pig-level-3d.test.js`：禁用 SwiftShader 软光栅且不复用 `9222`，自动检索 `/tmp/xauth_*` 在 `DISPLAY=:0` 启动独立 `/usr/bin/chromium`（DebugPort `9333`）验证硬件 GPU 渲染。
  - 验证与发布：`npm run test:pig-3d` `3 / 3`、`npm run test:pig-web` `118 / 118`、`npm run test:pig-animation` `1 / 1` 全部通过；独立 Chromium 实测为 `ANGLE (Intel, Mesa Intel(R) HD Graphics 610 (KBL GT1), OpenGL 4.6)`、`medium` 档 `60 fps`；已 `rsync` 发布至 `https://c.aasc.us/mnt/game/pig-game/` 并核对核心文件 SHA-256 一致。
- ✅ [2026-11-21] 完成猪了个猪网页 3D 化改造（手绘水粉风格、可交互草地、四季×四天气、3D 卡通浮动 UI、程序音乐音效）并发布外网 `https://c.aasc.us/mnt/game/pig-game/`
  - 新增 `web/pig-level/3d/` 全部 12 个模块与 `vendor/three.module.min.js`，更新 `index.html`、`style.css`、`app.mjs`、`scripts/serve-pig-level.js`、`package.json`、`tests/pig-level-animation.test.js`（固定 `?view=2d`）及新增 `tests/pig-level-3d.test.js`。
  - 画面与交互：参考 Painted Valley 实现高饱和水粉草地与短阶明暗对比、金色麦草秆与花丛漂带；草地支持鼠标/手指拨草、点击溅起草屑花瓣与小猪踩踏痕迹；支持春夏秋冬 × 晴雨阴雪 16 种环境平滑过渡、昼夜流转与月夜月亮月光；支持小猪滑行撞障、蓄力冲刺离场（离场未结束即可继续点下一只猪）、受阻撞击与摆动身体、地面+猪背双重表面贴花提示环；支持 PC 右键平移（全局拦截浏览器右键弹窗）与移动端双指平移缩放；内置居中平滑滑动关卡列表（不循环）、“简洁 2D 控件”切换、WebAudio 四季音乐与 14 种程序音效、`?view=2d`/无 WebGL 自动回退 2D。
  - 验证与发布：`npm run test:pig-web` `118 / 118`、`npm run test:pig-animation` `1 / 1`、`npm run test:pig-3d` `3 / 3` 全部通过；已同步 124 个静态文件至服务器 `/home/as/a/game/pig-game/`（备份旧版至 `pig-game.bak-3d`），公网 SHA-256 校验一致且 Chromium 公网 3D/`?view=2d` 核验 `0` 报错。
- ✅ [2026-11-21] 将横竖屏自适应一屏布局同步发布至外网 `https://c.aasc.us/mnt/game/pig-game/`（服务器 `/home/as/a/game/pig-game/`，旧版保留服务器备份）
  - 公网逐文件校验：全部 `111 / 111` 个静态文件（包含更新后的 `index.html`、`style.css`、`app.mjs`、`engine.mjs` 及 107 份 `level-*.json`）公网 HTTPS 200 且 SHA-256 与本地一致。
  - 公网 Chromium 多视口核验：`https://c.aasc.us/mnt/game/pig-game/?level=117` 在 `390×844`、`844×390` 与 `1280×720` 下均满足一屏无滚动（`docH == winH`、`appSH == appCH`）、棋盘比例 `0.706`、横屏左棋右控双栏且第 54 步顶行 `.hint-arrow` 未裁剪；`?level=118` 渲染 91 只猪与自由试玩徽章，全程 `0` 报错。
- ✅ [2026-11-21] 实现猪了个猪网页横竖屏自适应一屏布局（横竖屏与手机矮屏均不超出一屏）
  - 布局与样式（`web/pig-level/index.html`、`style.css`、`app.mjs`）：`.app` 固定 `100dvh` 视口高并禁止整页溢出；新增 `.board-stage`（`container-type: size`）配合 `width: min(100cqw, calc(100cqh * var(--cols, 12) / var(--rows, 17)), 560px)` 实现棋盘等比自适应缩放且继续保留顶行 `.hint-arrow` 未裁剪。竖屏保持四段流式一屏排布；横屏（`orientation: landscape` 且 `min-width: 560px`）自动切换为左棋盘满高 + 右标题/控制/规则说明双栏，并对手机矮横屏（`max-height: 520px`）与矮竖屏（`max-height: 700px`）收紧间距。
  - 验证结果：`npm run test:pig-web` `118 / 118` 通过；`npm run test:pig-animation` 在 Chromium 中通过（同步将方向动画等待从固定 120ms 改为 `waitForFunction` 实际位移判断），覆盖 `390×844`、`360×640`、`844×390`、`1280×720` 视口的一屏无滚动与 `12:17` 棋盘比例校验；外网同步待用户确认后覆盖发布。
- ✅ [2026-11-21] 发布新版猪了个猪独立网页至外网 `https://c.aasc.us/mnt/game/pig-game/`（服务器 `/home/as/a/game/pig-game/`，覆盖 `2～91、94～95、97～104、112～118` 共 107 关与界面美化版本，旧版保留服务器备份）
  - 公网逐文件校验：全部 `111 / 111` 个静态文件（`index.html`、`app.mjs`、`engine.mjs`、`style.css` 及 107 个 `level-*.json`）公网 HTTPS 200 且 SHA-256 与本地一致。
  - 公网 Chromium 加载核验：`https://c.aasc.us/mnt/game/pig-game/?level=117` 显示正常且第 54 步顶行 `.hint-arrow` 位于棋盘上方（`arrowTop=171 < boardTop=193`、`overflow=visible`）、`#modeBadge` 隐藏；`?level=118` 显示 91 只猪与自由试玩徽章、禁用参考下一步按钮，全程 `0` 控制台/页面报错。
- ✅ [2026-11-21] 第 115～117 关实机无道具通关，第 118 关暂停记录与第 71～118 关网页批量接入暨界面交互美化
  - 实机进度：第 115（107 步）、116（89 步）、117（112 步）关实机无道具通关，第 118 关在剩余 30 只时经 7448 状态 BFS 与实机探针确认无道具死锁（剩余金币 11005、零道具消耗，实机窗口保持暂停）。
  - 网页数据与规则引擎：新增并校验接入 37 关（`71～81、83～91、94～95、97～104、112～117` 共 36 个带完整参考步骤通关关卡，以及无步骤自由试玩的第 `118` 关），现网页共支持 `107` 关（`2～91、94～95、97～104、112～118`）；`web/pig-level/engine.mjs` 补充了弹簧猪遇阻回弹、`shape` 大象计入离场解锁计数、带鸭子时限制离场、`timer_bomb` 场内滑停及空步骤计划兼容；同步更新 `scripts/serve-pig-level.js`、`tests/pig-level-web.test.js`、`tests/pig-level-animation.test.js`、`docs/design/pig-game.md`、`docs/spec/pig-game.md` 与 `docs/task/2026-11-21_补全第71至118关网页接入与界面交互美化.md`。
  - 界面与交互优化：`web/pig-level/style.css`、`index.html`、`app.mjs` 将草地底纹、网格与圆角拆分为独立 `.board-backdrop`（`overflow: hidden`），使 `.board` 改为 `overflow: visible` 彻底修复顶部/边缘猪 `.hint-arrow` 被棋盘裁剪问题；补强小猪耳朵/猪鼻/弹簧圈/倒计时炸弹视觉、新增「上一关 / 下一关」导航、自由试玩徽章、键盘快捷键、错误震动反馈，并修复 `.mode-badge[hidden]` 显示冲突与 `<link rel="icon">` 404。
  - 测试结果：`npm run test:pig-web` 118 项全部通过（0 失败、0 跳过）；`npm run test:pig-animation` 在 390×844 Chromium 中验证通过（覆盖第 48/40/82 关动画、取消、撤回、`#modeBadge` 显隐、第 117 关第 54 步顶行 `.hint-arrow` 未裁剪及第 118 关自由试玩态）。
- ✅ [2026-11-15] 第 59 关实机通关并发布网页：首屏与开笼后画面还原 86 猪、四把锁和铁笼，105 步独立重放及实机核对；`web/pig-level/level-59.json`、网页入口和测试清单已更新。`npm run test:pig-cage` 17 项、`npm run test:pig-web` 66 项通过；公网五个核心资源 HTTP 200 且 SHA-256 一致，Chromium 显示 86 猪且无页面错误。胜利截图底部有隐私提示，成功标题可见。
- ✅ [2026-11-15] 铁笼与锁猪联合核对：`scripts/pig_cage_stage.py` 保守停止未建模锁标，`scripts/pig_level_auto.py` 补充粘连候选，`scripts/play-pig-locked.py` 同时核对笼体与锁标；自动识别样式仍需扩充。
- 🔄 [2026-11-14] 设计独立静态网页首批关卡集成与外网发布边界：只接收具备完整布局、有效步骤、独立重放和胜利证据且兼容当前网页引擎的关卡；鸭子、小象、动态铁笼和第59关阶段性采集暂不发布。已更新 `docs/design/pig-game.md`、`docs/spec/pig-game.md`、`docs/task/2026-11-14_网页关卡集成与外网发布.md` 和 `docs/todo.md`，代码与外网发布待执行。

### 局域网五子棋

- ✅ [2026-11-12] 完成局域网五子棋原型：APK 提供房主服务和网页分发，网页与 APK 共用界面，支持双人对局、二维码邀请、断线和房主服务重启恢复。
  - `RoomServer.java`、`MainActivity.java`、`client.js`、网页资源、设计与伪代码；`npm run test` 2/2 通过，覆盖真实服务、Chromium 页面和图片扫码；`npm run build:apk` 调试构建成功。实际 Android 双设备验收尚未执行；热更新和公网中转尚未实现。
- 🔄 [2026-11-12] 记录独立游戏网页包和 APK 更新的待确认方案：复用 Offline 更新源与签名体系，独立游戏清单和制品；当前尚未实现或发布。
- 🔄 [2026-11-12] 记录 Node.js 公网中转及网页本地房主的待确认方案，保留 APK 局域网房主；当前尚未实现。
- ✅ [2026-11-12] 实现 Node.js 内网中转及网页本地房主；默认只监听本机，可显式绑定内网地址，保留原 APK 局域网房主。
  - `server/relay.js`、`game-host.js`、`client.js` 与网页入口；`npm run test` 4/4 通过，覆盖中转身份、房间隔离、真实网页开房和对局、房主刷新及关闭重连，并回归原 APK 服务和扫码；新增双方落子定向测试 2/2、调试 APK 构建成功，真实 Android 设备尚待验收。
- 🔄 [2026-11-12] 记录多游戏扩展待确认方案，包含注册表、按游戏绑定房间、人数与版本契约、五子棋迁移及旧数据兼容；尚未修改代码。
- ✅ [2026-11-12] 完成多游戏基础模块与五子棋迁移。共享注册表绑定游戏、版本、人数和操作，内网中转按游戏隔离并分配座位，网页加载对应规则和界面；APK 原生房主提供注册接口并保持旧五子棋兼容。
  - `games/catalog.js`、`games/modules.js`、`games/gomoku/`、`server/relay.js`、`client.js`、`NativeRoom.java`、`GomokuRoomServer.java`；`npm run test` 6/6、调试 APK 构建成功，本机 30 个房间握手抽样 454 毫秒。三人游戏仅用于测试；真实 Android 多设备与独立游戏热更新仍待完成。
- 🔄 [2026-11-12] 开始采集“猪了个猪”关卡：已保存第 1 关原始布局及首步状态，逐关保留截图；玩法还原和代码尚未开始。
- 🔄 [2026-11-12] 记录基于 X11 截图和 OpenCV 的关卡提取方案：首关 6 个大斜向轮廓、第二关首图 61 个候选及洗牌后 40 个候选；脚本和方向准确率验证尚待确认后实现。

- ✅ [2026-11-12] 完成猪关卡屏幕提取工具：`scripts/extract-pig-level.py` 根据截图识别小猪候选位置和朝向，支持指定 X11 窗口及标题校验、可选网格映射和不覆盖输出；`docs/references/pig-game/extractions/` 保存首两关候选图与数据。`npm run test:pig-extract` 5/5、`npm test` 6/6 通过，实时游戏窗口截图及逐只方向待验收。
- 🔄 [2026-11-12] 审核猪关卡提取器：确认现有图像含编号和箭头、JSON 含坐标朝向，手指遮挡导致首关一只方向未知；引导手指识别与文字叠加方案待确认。`npm run test:pig-extract` 5/5 通过；第 2 关两份候选记录的 61 只位置、网格与方向一致，但两份记录来源相同，不能视为独立真值。
- ✅ [2026-11-12] 猪关卡提取器增加游戏内引导手指模板检测与遮挡提示，标注图增加逐猪坐标和方向表；`scripts/extract-pig-level.py`、`gesture-template.png`、`tests/pig_level_extractor_test.py`。`npm run test:pig-extract` 6/6，首关模板缩放与第二关无手指检查通过；模板样式之外可能误检或漏检。

- ✅ [2026-11-12] 猪关卡提取图为八个方向增加不同颜色、描边箭头和图例，重新输出两关图片；`npm run test:pig-extract` 7/7。第一关被手指遮挡的小猪另存人工左上方向候选及原始自动未知值，未宣称自动识别成功。

- 🔄 [2026-11-12] 记录猪关卡自动游玩方案：复用屏幕识别和 X11 输入，先保存关卡再自动尝试并记录结果；具体实现和实机测试待确认，未承诺所有关卡均可自动通过。

- ✅ [2026-11-12] 实现当前猪关卡自动游玩：`scripts/play-pig-level.py` 通过 X11 截图与输入选择目标，先保存当前状态，记录逐步画面，通关后停止，不点击道具或切换关卡；`tests/pig_level_player_test.py`、npm 脚本及使用文档。`npm run test:pig-play` 6/6、`npm run test:pig-extract` 7/7；游戏窗口不在前台，实机 X11 点击与通关尚待验收。

- 🔄 [2026-11-12] 记录猪关卡自动游玩实测缺陷：第 2 关出现无畅通目标时仍尝试阻挡小猪，动画坐标漂移会导致重复点击；保留当前局面与过程记录，已停止脚本。逐步重算阻挡、仅点可移动目标与关键截图方案待确认。

- ✅ [2026-11-12] 修复猪关卡脚本的重复点击和错误尝试：每步重新识别并计算阻挡，只点击无遮挡目标，容忍坐标漂移，方向不稳定标为未知；未找到可靠目标标为卡关。默认只保存开始和结束画面，`--save-steps` 可额外保存逐步画面；`npm run test:pig-play` 9/9、`npm run test:pig-extract` 7/7。

- 🔄 [2026-11-12] 根据用户要求改为先保存初始布局、搜索完整解再操作；第 2 关离线网格候选的静态阻挡假设存在 42→49→50→46→42 阻挡环、剩 40 只。该结果只说明当前模型存在疑点，尚不能判定原关卡无解；新搜索与规则校验方案待确认。

- 🔄 [2026-11-12] 根据用户反馈复核猪关卡识别：当前 bbox 仅为腐蚀后身体区域、可能缺少头尾；第 2 关两帧候选位置可对应但两只方向不稳定。外接框内缩 6 像素仅作为未验证的离线碰撞假设，得到两条 61 步候选，不执行；识别与搜索修正方案待确认。

- 🔄 [2026-11-12] 根据用户提示及截图识别记录发现，小猪可在不消失时向前移动；第 2 关一只向左移动约 30 像素、猪数保持 23。离线按假设滑动规则找到初始布局 73 步和已记录 40 只局面 52 步候选，规则和计划尚未验证，未执行。

- ✅ [2026-11-12] 猪关卡脚本改为先搜索完整解再逐步执行：`scripts/pig_level_solver.py` 建模棋盘内移动和离开，有界遍历；`scripts/play-pig-level.py` 保存初始布局及计划、每步校验并在偏差时停止，不点击道具或下一关。`npm run test:pig-solve` 8/8、`npm run test:pig-play` 9/9、`npm run test:pig-extract` 7/7；第 2 关实机验证中，轮廓完整性和真实碰撞规则继续核对。

- ✅ [2026-11-12] 第 2 关实机验证完整搜索和执行：从 61 只初始候选搜索 73 步，其中 12 次为棋盘内滑动；逐步核对后挑战成功，保存初始图、计划和成功图，未使用底部三个道具或切换关卡。

- ✅ [2026-11-13] 第 3 关按完整计划通关，保存初始布局、82 个有效步骤的顺序图、通关画面以及奖励/排名弹窗；一次暂停干预产生的未生效点击不计入。
- 🔄 [2026-11-13] 增加连续关卡采集与顺序图：`scripts/auto-pig-levels.py`、`scripts/pig_level_auto.py`、UI 模板及 `npm run auto:pig`，第 4 关实机执行中。

- ✅ [2026-11-13] 第 4 关完成自动通关与采集，保存 94 个确认步骤、初始布局、顺序图和通关画面；第 5 关保存新动物说明、初始布局及小黄鸭实验画面，未知规则自动停止，未使用关内三个道具。`scripts/auto-pig-levels.py` 双模板确认并留证后关闭新动物说明；`npm run test:pig-auto` 10/10、`test:pig-extract` 8/8、`test:pig-solve` 8/8、`test:pig-play` 9/9 通过。第 5 关一次实验因变量复用误点一只猪，已记录实际移动，鸭子规则尚未确认。
- ✅ [2026-11-13] 实机运行 `auto:pig` 验证第 5 关识别到小黄鸭后以 `unsupported_entity` 停止并留存当前截图，未自动点击棋盘；鸭子固定障碍假设的离线搜索达到时限，不作为无解结论。
- ✅ [2026-11-13] 依据用户说明和画面对比，实现小黄鸭占格、出口可达及连锁离开的假设搜索，`auto:pig --reviewed-layout` 校验完整布局并逐步核对猪鸭状态；第 5 关用户操作后的局面执行 97 步通关，保留计划、步骤图和通关画面，鸭子两次各四只自动离开符合预测。新物件先留证、尝试点击再建模；第 6 关保存初始 91 猪、9 鸭布局并继续搜索。第 5 至 6 关标题差异实测修正切关阈值；未点击底部道具。
- ✅ [2026-11-13] 第 6 关 136 步通关，第 75 步九鸭离开与计划一致；第 99 步后失焦，新增 `resume:pig` 核对待确认动作前后状态并接续原计划，保留完整顺序图。新增可选 `--duck-auto`、新动物说明停机取证及回归测试；第 7 关初始布局已留存，首轮搜索超时但未点击棋盘。`npm run test:pig-auto` 15/15、`test:pig-solve` 9/9、`test:pig-play` 9/9、`test:pig-extract` 8/8。
- ✅ [2026-11-13] 修复相邻鸭子动画使黄色连通区域合并导致漏检：拆分并校验每只候选；复核布局和续跑多帧重试，搜索超时时尝试固定顺序重排。第 7 关找到 110 步计划并从中断处继续；`npm run test:pig-auto` 17/17，覆盖实机相邻鸭子截图与续跑前后状态。
- ✅ [2026-11-13] 第 7 关完成 110 步通关与完整顺序图；修复最后一步奖励弹窗等待及通关后续跑确认。第 8 关入场动画暴露过早保存问题，切关后增加界面载入模板与连续三帧稳定校验；重新保存完整初始画面并开始执行 106 步计划。`npm run test:pig-auto` 18/18。
- ✅ [2026-11-13] 第 8 关 106 步通关，保存首屏、计划、顺序图与通关画面；第 9 关已保存 86 猪、35 鸭候选布局，首轮多个搜索顺序达时限后安全停止且未点击，继续试算。
- ✅ [2026-11-13] 鸭子连锁离开按边界可达性优化，100 组随机棋盘与逐只搜索参考算法一致；第 9 关重排候选后找到 108 步计划并开始实机核对执行。后续关卡使用多种短预算顺序及有限次完整预算重试；`npm run test:pig-solve` 10/10。
- ✅ [2026-11-13] 第 9 关以 108 个确认步骤通关，35 只鸭子按计划离开，保存首屏、步骤图和通关画面；第 10 关保存 73 猪、49 鸭候选，首轮搜索超时后未点击，继续多顺序搜索。
- ✅ [2026-11-13] 第 10 关 97 个确认步骤通关并保存顺序图；第 11 关出现大长猪，保存说明和首屏，按用户要求先直接点击受阻长猪，稳定画面未移动。增加二格/三格猪候选网格、阻挡、滑动和逐帧长度校验；三格规则仍需实机验证，首轮搜索达时限后继续试算。
- ✅ [2026-11-13] 第 11 关搜索到 130 步候选并实机执行，已确认三格长猪离场及棋盘内滑动两格；`npm run test:pig-auto` 19/19、`test:pig-solve` 11/11、`test:pig-play` 9/9、`test:pig-extract` 8/8。
- ✅ [2026-11-13] 第 11 关按 130 个确认步骤通关，保存长猪说明、原始布局、步骤图及通关画面；第 12 关已保存 94 猪、9 鸭初始布局并开始执行 120 步计划。
- ✅ [2026-11-13] 第 12 关以 120 个确认步骤通关，保存初始布局、顺序图与通关画面；第 13 关自动保存 78 猪初始布局，含 6 只长猪，106 步计划执行中。
- ✅ [2026-11-13] 第 13 关以 106 个确认步骤通关，保存初始布局、顺序图和通关画面；切关按钮首次未生效，重新确认成功画面后进入第 14 关，保存 95 猪、9 鸭初始布局并开始执行 139 步计划。
- ✅ [2026-11-13] 修复下一关按钮首次点击未生效导致连续流程停止：连续八帧仍确认成功浮层时最多重试一次，非成功帧重置计数，仍不能确认新关时保留现场；`npm run test:pig-auto` 20/20。
- ✅ [2026-11-13] 第 14 关按 139 个确认步骤通关并保存首屏、顺序图和通关画面。第 15 关常规搜索超时后补充确定性动作排序，求解器独立复算并逐步验证 132 步模型计划，保存首屏并开始实机执行；`npm run test:pig-auto` 22/22、`test:pig-solve` 12/12。
- ✅ [2026-11-13] 第 15 关按 132 个确认步骤通关，保存首屏、顺序图与通关画面；第 16 关保存 85 猪、25 鸭初始布局，首轮搜索超时后未点击，继续离线遍历。
- ✅ [2026-11-13] 第 16 关更大规模离线遍历找到 157 步候选；新增 `--candidate-plan`，必须配合复核布局，使用现有规则逐步独立检查合法动作、长猪占格、鸭子变化及全部离场后才允许执行。非法或不完整计划会拒绝，`npm run test:pig-solve` 13/13、`test:pig-auto` 23/23；第 16 关正在实机逐步核对。
- ✅ [2026-11-13] 将快速离线遍历整理为 `scripts/pig_fast_solver.cpp` 与 `scripts/pig_fast_candidate.py`，常规搜索超时后可在本机有 `g++` 时自动尝试，所有候选经 Python 独立重放；编译器缺失、超限和非法结果安全停止。`npm run test:pig-auto` 24/24、`test:pig-solve` 13/13。
- ✅ [2026-11-13] 第 16 关按独立校验的 157 步计划通关并保存顺序图与通关画面；切关时出现延迟排名弹窗，流程现会先留证、关闭并等待成功浮层。第 17 关保存 94 猪、19 鸭初始布局并开始执行 137 步计划；`npm run test:pig-auto` 25/25。
- ✅ [2026-11-13] 第 17 关第 109 步多次点击未生效时保留现场，用指定 X11 窗口高速截图确认后续点击滑动两格与计划一致；续跑依据动作后全局状态计入一次有效步骤，不重复计数。
- ✅ [2026-11-13] 第 17 关按 137 个确认步骤通关，合并中断前后顺序图并保存成功画面；第 18 关保存 89 猪初始布局并开始执行 148 步计划。
- ✅ [2026-11-13] 第 18 关按 148 个确认步骤通关并保存初始布局、顺序图和通关画面；第 19 关保存 90 猪、21 鸭首屏，多顺序搜索找到 132 步计划并执行。
- ✅ [2026-11-13] 第 19 关以 132 个确认步骤通关，保存首屏、顺序图和通关画面；第 20 关保存 90 猪、16 鸭初始布局并开始执行 144 步计划。
- ✅ [2026-11-13] 第 20 关按 144 步通关并保存步骤图及成功画面；第 21 关留存新动物说明与首屏，直接点击小象一次后未见移动，阻挡范围待验证。
- ✅ [2026-11-13] `extract-pig-level.py` 分别输出视觉框与青色网格估计框并在 JSON 标示估计来源；`pig_level_auto.py`、`auto-pig-levels.py` 对已观察蓝色小象候选保存紫色视觉框并停止自动输入。第 21 关扩大棋盘范围后得到 80 个小猪占格候选，自动流程默认区域仍待适配。
  - 验证：`npm run test:pig-extract` 9 项、`test:pig-auto` 27 项、`test:pig-play` 9 项和 `test:pig-solve` 13 项通过。
- ✅ [2026-11-13] 按用户说明记录小象因前方受阻未移动，未知物件默认作为障碍；`pig_level_solver.py` 对暂定阻挡格验证并计入猪移动、鸭子逃离和候选复算，固定障碍模型结果不宣称实际通关；未知范围仍需确认后才能用于完整计划。
  - 验证：`npm run test:pig-solve` 15 项、`test:pig-play` 9 项、`test:pig-auto` 27 项通过。
- ✅ [2026-11-13] 按用户授权，`pig_level_auto.py` 将未知物件图像框投影为暂定阻挡格并记录与猪鸭重叠的冲突；`auto-pig-levels.py` 在确认阶段计划后按阻挡模型继续、逐帧核对并在未知物件改变时停止；`pig_fast_solver.cpp` 与 `pig_fast_candidate.py` 支持同一障碍集合和独立复算。第 21 关识别 80 猪、6 个小象阻挡格，阶段搜索进行中。
  - 验证：`npm run test:pig-auto` 28 项、`test:pig-solve` 15 项通过；自动流程已包含较高棋盘区域，单次提取默认范围仍可用 `--board` 调整。
- ✅ [2026-11-13] 根据用户澄清，新增 `unlock:pig` 阶段目标搜索：不要求整关计划，但每阶段仍先遍历并保存计划，再核对执行；第 21 关首阶段移猪后实测小象向下移动一格，第二阶段搜索到 49 步并执行。求解器与快速搜索支持矩形物件全宽阻挡；`test:pig-stage` 2 项、`test:pig-solve` 16 项及快速搜索专项测试通过。
- ✅ [2026-11-13] 第 21 关分阶段通关；新增 `merge:pig` 按阶段位置和方向唯一追踪小猪并合并 102 个确认步骤（含两次小象动作）到首屏顺序图，保存胜利截图。`test:pig-merge` 1 项、`test:pig-stage` 2 项通过；第 22 关保存初始画面并执行 68 步阶段计划。
  - 完整回归：`test:pig-auto` 28 项、`test:pig-solve` 16 项、`test:pig-extract` 9 项和 `test:pig-play` 9 项均通过。
- ✅ [2026-11-13] 第 22 关确认首阶段 68 步及两次小象移动并继续搜索；修复已核对网格外黄色装饰造成鸭子误检，`auto:pig --filter-outside-yellow` 显式启用并保留被排除候选，默认保守；新增实机截图回归通过。
- ✅ [2026-11-13] 第 22 关通关并保存初始布局、通关画面与合并后的 103 个确认步骤；第 23 关开始采集。
- ✅ [2026-11-13] 第 23 关九鸭与沙地颜色连通导致漏检，`pig_level_auto.py` 加入实机画面模板并与颜色候选去重；显式复核模式排除与已识别猪占格重叠的黄色候选并留证。现场连续五帧九个鸭格一致，重新采集后继续搜索。
  - 验证：`npm run test:pig-auto` 30 项通过，含九鸭实机截图、误判过滤和旧关卡兼容回归。
- ✅ [2026-11-13] 第 23 关按 126 个确认步骤通关，保存初始布局、步骤图及成功画面；第 24 关开始采集。
- ✅ [2026-11-13] 第 24 关朝左小象取证后，`unlock:pig --direction` 支持上下左右阶段目标及位移核对，找到 27 步阶段计划并执行；`test:pig-stage` 3 项通过。
- ✅ [2026-11-13] 第 24 关完成通关并合并 98 个确认步骤、初始布局与成功画面；第 25 关开始采集。
- ✅ [2026-11-13] 第 25 关紧邻猪身体的分散小鸭存在漏检；`pig_level_auto.py` 增加三种现场外观模板并去重，六帧均识别 11 鸭；第 25、23、5 关截图专项回归通过，已记录 93 猪、11 鸭初始布局并开始搜索。
  - 验证：`npm run test:pig-auto` 31 项通过。
- ✅ [2026-11-13] 第 25 关按 143 个确认步骤通关，小鸭均按计划离场，保存首屏、顺序图和成功画面；第 26 关开始采集。
- ✅ [2026-11-13] 第 26 关留存初始布局；固定小象障碍的整关搜索达到时限后，阶段目标搜索找到 69 步计划并开始逐步执行。
- ✅ [2026-11-13] 修复阶段脚本动画帧长度映射失败直接中断：`unlock-pig-object.py` 有限重试，`merge-pig-stages.py` 独立校验中断待确认动作；第 26 关第 7 步经稳定画面确认已生效，保留中断及核对记录并重搜 62 步。`test:pig-merge` 2 项、`test:pig-stage` 3 项通过。
- ✅ [2026-11-13] 第 26 关小象点击两秒内未移动、后续稳定画面确认离场且金币加一；`unlock-pig-object.py` 有限等待物件移动或连续消失，避免重复点击，`merge-pig-stages.py` 支持带截图的独立延迟离场复核。`test:pig-merge` 3 项、`test:pig-stage` 3 项通过；剩余 29 猪搜索中。
- ✅ [2026-11-13] 修复复核续跑仍用剩余猪重新推算网格的问题：`auto-pig-levels.py` 在复核模式沿用首屏网格并对初始帧应用显式黄色候选过滤；第 26 关重新映射到原 12×19 网格，稀疏棋盘专项回归通过。
- ✅ [2026-11-13] 第 26 关有限进展后当前模型穷举 2,184 状态最多再消除 4 猪，保留卡关证据并按授权重开；小象加入矩形移动搜索后得到独立复核的 132 步完整候选，新增 `elephant:pig` 逐步核对执行。`test:pig-elephant` 1 项、`test:pig-solve` 16 项通过。
- ✅ [2026-11-13] 第 26 关按 132 个确认步骤通关，第 109 步小象按矩形模型离场，保存重开首屏、完整顺序图及成功画面；第 27 关开始采集。
- ✅ [2026-11-13] 第 27 关补充两种紧邻猪体的小鸭画面模板，保存 91 猪、13 鸭完整帧复核布局；部分动画帧漏检时等待完整匹配。第 27、25、23、5 关鸭子专项回归通过，继续搜索。
  - 验证：`npm run test:pig-auto` 33 项通过。
- ✅ [2026-11-13] `resume-pig-level.py` 续跑继承计划中的黄色候选复核过滤，旧计划可显式指定；第 27 关完整帧和待确认动作专项回归通过。
  - 验证：`npm run test:pig-auto` 33 项通过。
- ✅ [2026-11-13] 第 27 关按 139 个确认步骤通关，保存初始布局、完整顺序图及通关画面；第 28 关开始采集。
- ✅ [2026-11-13] 第 28 关初始动画导致帧组偶发不一致；`auto-pig-levels.py` 对整组稳定采样有限重试，不拼接冲突帧。十帧均见 94 猪候选，重新采集并搜索；初始采样重试专项测试通过。
- ✅ [2026-11-13] `play-pig-level.py` 的 X11 适配器优先以 `XGetImage` 获取指定活动窗口画面，像素格式不兼容时回退原方式；现场尺寸与标题像素一致，单次样本约 0.11 秒对 1.42 秒。`test:pig-play` 10 项通过，覆盖行填充、复制及不兼容格式。
- ✅ [2026-11-13] 第 28 关按 134 个确认步骤通关，保存首屏、顺序图与成功画面；第 29 关开始采集。
- ✅ [2026-11-13] 第 29 关保存首屏并复核五个黄色误候选，识别 79 猪、无鸭，找到 112 步计划并开始执行；X11 窗口直读用于实时核对。

- ✅ [2026-11-13] 第 29 关通关，保存 112 步及通关画面。第 30 关补充密集鸭子模板并保存 24 鸭复核布局；旧自动游玩回归 34 项通过，新增第 30 关截图回归通过。窗口验证超时后保留待确认动作并启动续跑。

- ✅ [2026-11-13] 第 30 关通关；第 31 关保存首屏和锁猪说明，实测普通猪离场后两个锁计数均减 1。`progress-pig-level.py` 支持复核棋盘、固定阻挡格和锁区域外观检查，用于解锁前阶段搜索。

- ✅ [2026-11-13] 第 31 关锁猪第一阶段确认 18 只离场；实测第 20 只普通猪离场后第一把锁消失、第二把计数变为 15，解锁猪已重新识别并校验。锁区域回归与既有阶段测试共 6 项通过。

- ✅ [2026-11-13] 第 31 关第二把锁在第 35 只普通猪离场后打开；解锁布局完整匹配后恢复连续搜索。`auto-pig-levels.py` 支持复核布局中的棋盘范围，边缘猪专项测试通过。

- ✅ [2026-11-13] 修复第 31 关蓝色背景整片误判为大象，蓝色棋盘和真实大象样本专项测试通过，恢复剩余布局搜索。

- ✅ [2026-11-13] 新增 `merge-pig-lock-stages.py`，按锁解开阈值重放多阶段实际步骤并在胜利后生成首屏完整顺序图；第 31 关前 36 步验证通过，`test:pig-lock-merge` 通过。

- ✅ [2026-11-13] 第 31 关通关；多阶段 117 步独立重放通过，已保存原始布局、完整顺序图及胜利图，第 32 关开始采集。

- ✅ [2026-11-13] 第 32 关通关并保存记录；第 33 关保留首屏并复核两只计数锁猪，完整搜索达到上限后启动保守阶段搜索。窗口查询超时前未发送点击，已复核后重新尝试。

- ✅ [2026-11-13] 新增 `play-pig-locked.py` 锁猪完整计划执行与 `test:pig-locked`；第 33 关首屏候选解经 Python 独立重放 115 步并核验锁阈值，实机逐步执行中。4 号猪向上离场已通过点击前后画面确认；界面红色高亮是可移动提示，模型搜索失败不代表实际无解。阶段搜索、锁猪合并和完整计划校验测试通过。

- ✅ [2026-11-13] 第 33 关按锁猪完整计划确认 115 步并通关，保存初始布局、动作顺序图及胜利画面；已启动第 34 关采集。

- ✅ [2026-11-13] 猪方向增加八个单位向量的候选分数，方向交界分数接近时输出未知；黄色候选新增第 33、34 关锁模板匹配，识别疑似锁时保存并停止通用游玩。提取 10 项、自动游玩 37 项通过，锁样本及 23、25、30 关鸭子交叉测试通过；锁模板保存在忽略的本地 references 中，其他外观尚未充分验证。

- ✅ [2026-11-13] 第 34 关按 163 个确认步骤通关，已保存初始布局、顺序图和胜利画面；第 35 关复核两只锁猪（30、50）及遮挡猪方向，133 步候选独立重放通过并开始执行。
- ✅ [2026-11-13] 通用游玩增加锁猪完整搜索：锁未解开时仍占格但不能点击，达到计数后允许搜索；新增 `pig_locked_candidate.py`、`pig_fast_locked_solver.cpp` 和锁约束测试。模板仅覆盖已验证样本，识别不确定或与其他物件混合时保留现场。

- ✅ [2026-11-13] 第 35 关按 133 个确认步骤通关，保存初始布局、步骤顺序图和胜利画面，进入第 36 关。

- ✅ [2026-11-13] 第 36 关按 118 个确认步骤通关，保存初始布局、步骤顺序图和胜利画面，继续下一关。

- ✅ [2026-11-13] 第 37 关蓝灰小象与蓝色背景连通导致漏检，新增局部外观模板补充识别；受阻动作修正为实际移动 6 格，续跑通关后将 135 步独立重放合并为首屏顺序图。蓝色背景小象及普通关卡负样本测试通过。

- ✅ [2026-11-13] 第 38 关按 132 个确认步骤通关，保存初始布局、步骤顺序图和胜利画面，继续下一关。

- ✅ [2026-11-13] 锁猪搜索与执行支持鸭子混合关卡；第 39 关复核 16 鸭及两只锁猪，135 步计划经 Python 独立重放并开始逐步执行。锁约束及鸭子后状态回归 3 项通过。

- ✅ [2026-11-13] 第 39 关现场确认锁计数同时包含猪与鸭离场：25 猪 + 14 鸭使 50 锁剩 11。搜索和执行均计入鸭离场，待确认动作及剩余计划已按实况校验续跑。

- ✅ [2026-11-13] 第 39 关混合锁猪和鸭子通关；中断前后 135 步逐项核对并重放，已合并首屏顺序图及胜利记录。

- ✅ [2026-11-13] 对用户提供的第 48 关截图离线提取并补录遮挡猪，按三只剪刀猪离场后才可移动绳猪求得 176 步；独立重放通过，已生成首屏顺序图和逐步棋盘图，未操作游戏界面。

- ✅ [2026-11-13] 第 48 关离线步骤总览图按步骤顺序将数字背景由蓝色渐变为红色，同猪多次操作分别着色；保留 176 步及原布局。

- ✅ [2026-11-13] 放大第 48 关步骤总览图的布局标注和步骤列表文字，保留蓝到红的顺序渐变。

- ✅ [2026-11-13] 第 48 关步骤总览图按小猪分组避让编号，偏移标注用连线指向原位置，校验 95 组标签互不重叠。

- ✅ [2026-11-13] 新增第 48 关独立静态网页 `web/pig-level/` 和预览脚本，支持 `/?level=48`、碰撞滑行、剪刀逐根解绳、绳未解完不可点击、步骤验证回放、进度条、提示开关、自由游玩、撤回及通关界面。`npm run test:pig-web` 3 项通过；Chromium 验证进度、解绳、撤回、提示、自由操作和通关。截图布局尚需真实游戏验证。

- ✅ [2026-11-13] 第 48 关增加小猪离场动画，沿朝向滑出棋盘后再更新进度和解绳；进度跳转或重置可取消动画，棋盘内移动保持即时。`npm run test:pig-animation` 和 `npm run test:pig-web` 通过。

- ✅ [2026-11-13] 发布第 48 关静态网页至 `https://c.aasc.us/mnt/game/pig-game/?level=48`（服务器 `/home/as/a/game/pig-game/`）；5 个网页文件公网 HTTP 200、SHA-256 与本地一致，Chromium 验证关卡加载、绳猪锁定、下一步和撤回。

- ✅ [2026-11-13] 静态网页加入第40关与顶部关卡选择，支持30计数锁及撤回；第48关重排可交换步骤以提高相邻操作空间连贯性。第40关145步、第48关176步均完整重放通过；`test:pig-web` 4项及 Chromium 动画、切关与锁计数测试通过。第40关后半步骤尚未实机验证。

- ✅ [2026-11-13] 发布第40、48关更新至 `https://c.aasc.us/mnt/game/pig-game/`；6个静态文件公网 HTTP 200 且 SHA-256 与本地一致，Chromium 验证第40关锁计数、切换第48关及完整回放。旧版本保留为服务器备份。

- ✅ [2026-11-13] 第 40 关实际通关；四阶段 145 步与首屏完整计划逐项核对，已合并初始布局顺序图与胜利画面。

- ✅ [2026-11-13] 连续采集默认接入 AASC 局部 OCR，可通过 `--no-ocr` 关闭；标题与疑似锁先裁剪，识别结果和置信度留证，异常回退，关卡或锁计数冲突停止。`scripts/pig_ocr.py`、`auto-pig-levels.py`、`test:pig-ocr`；第 40 关标题与锁计数、第 41 关标题经实际显示端验证。

- ✅ [2026-11-13] 红色高亮识别为唯一游戏可点提示，单关选点优先采用；第 41 关实机截图确认高亮猪朝上。`extract-pig-level.py`、`play-pig-level.py` 与提取、选点测试。
- ✅ [2026-11-13] 复核布局支持剪刀猪离场后解除捆绑猪限制，包含鸭子联合搜索、独立重放及执行前逐帧匹配；`pig_fast_locked_solver.cpp`、`pig_locked_candidate.py`、`play-pig-locked.py`、`auto-pig-levels.py`。第 41 关特殊外观仍需人工复核，完整搜索和通关实机验收未完成。
- ✅ [2026-11-13] 第 41 关红色高亮的朝上猪已按游戏提示操作，离场后的整盘与模型一致；保留首屏、动作、后续画面和更新布局，继续搜索后续步骤。

- ✅ [2026-11-13] 第 41 关剪刀猪与捆绑猪实机通关；失焦后核对并续跑，129 步从初始布局独立重放，合并保存顺序图与通关画面。

- ✅ [2026-11-13] 第 42 关过滤重叠的黄色误候选，失焦后核对并续跑，共 143 步通关，保存完整步骤图和胜利截图；普通连续流程对未复核蓝色特殊标记留证停止。

- ✅ [2026-11-13] 第 43 关修复计数锁与背景相连导致的漏检，高饱和金色定位后局部 OCR 识别 25、20；扩展锁与固定未知物件联合搜索和实时外观核对。旧关卡定向回归 3 项、锁猪测试 6 项通过。
- ✅ [2026-11-13] 增加计数锁关卡红框续跑脚本，搜索预算耗尽时核对游戏红框并确认状态后重搜；第 43 关已确认 1 步，后续仍在验证。

- ✅ [2026-11-13] 修正红框只用于每关首次点击；搜索上限返回已探索的有效阶段，独立重放并确认阶段终态后重搜。三项定向测试通过，阶段不能误报通关。
- ✅ [2026-11-13] 阶段计划在小象通路打开时提前结束，核对并尝试让已复核方向的小象离场，成功后清除阻挡继续搜索；第 43 关手动核对通路开放并确认离场，自动流程重新实机验证中。搜索上限仅保留尚有未探索分支的阶段，避免把已经证实的死路作为阶段目标。

- ✅ [2026-11-13] 第 43 关实机自动检测并送走小象，127 步含小象离场从重开首屏独立重放，合并顺序图与通关截图；第 44 关复核剪刀和捆绑布局，阶段续跑支持解绳状态更新。

- ✅ [2026-11-13] 根据用户确认恢复通用动作排序，不再额外优先剪刀猪；第 44 关此前阶段导致死局，已留证并重开后重新搜索。

- ✅ [2026-11-13] 第 44 关普通动作排序下 98 步完整计划实机通关，保存初始布局步骤图与通关截图；第 45 关复核含两只捆绑猪的初始布局。

- ✅ [2026-11-13] 第 45 关复核三只剪刀猪与两只捆绑猪布局，106 步实机通关并保存初始布局、步骤图及胜利画面。

- ✅ [2026-11-13] 第 46 关残局核对 5 步实机执行通关，保存初始布局、步骤图及胜利画面。

- ✅ [2026-11-13] 第 47 关 122 步完整计划实机通关，逐帧核对动作与离场，保存初始布局、步骤顺序图及胜利画面。

- ✅ [2026-11-14] 第 48 关实机通关：根据 X11 实际窗口换算复核布局（95 猪、3 剪刀、1 捆绑猪），176 步候选计划独立重放校验并通过 `play-pig-locked.py` 逐步核对执行，176 个有效步骤全部确认并通关，保存初始布局、步骤顺序图与胜利截图。

- ✅ [2026-11-14] 第 49 关首屏采集与障碍识别：从第 48 关通关界面成功切入第 49 关，保存初始画面；检测到 3 把剪刀与 2 处捆绑绳索（蓝色特殊标记），红框高亮唯一提示位于左侧朝西 43 号猪；未复核特殊标记前按规则留证停止。

- ✅ [2026-11-14] `pig_special.py` 自动定位剪刀手柄与绳索条纹，结合刀刃和猪头确定方向，连续采集多帧核验后搜索并执行；同关历史首屏可为动画遮挡提供证据。第 50 关自动生成 91 猪布局并开始实机执行；特殊识别、OCR、锁猪与阶段测试通过，通关验收进行中。
- ✅ [2026-11-14] 第 47、48、49 关已实机通关并保存原始布局、有效步骤与胜利画面。

- ✅ [2026-11-14] 第 50 关实际通关：自动识别 91 猪、3 剪刀及 1 绳猪；完整计划执行中有一次点击延迟，核实后续跑，保存 126 步原布局顺序图和通关截图。
- ✅ [2026-11-14] 第 51 关新铁笼玩法留证：笼内点击未移动；笼外一只离场后计数由 50 降到 49，已按固定障碍进行阶段搜索与实机核对。
- ✅ [2026-11-14] 第 51 关铁笼计数归零后自动消失；开笼前 73 步、开笼后 61 步实机通关，匹配 10 只笼内猪并合并 134 步与通关截图。铁笼暂使用该关取证后的阶段处理，尚未接入通用自动识别。
- ✅ [2026-11-14] 第 52 关取证两个重叠铁笼：25、40 分别递减，先后归零后自动打开；第二笼呈 L 形。两次分阶段执行分别进入模型死局，保留截图并扩大完整搜索预算，尚未通关。
- ✅ [2026-11-14] 修复显式黄色候选过滤中的重复检测：同格且外框高度重叠时只保留一个候选；第 30 关密集鸭样本与歧义保护测试通过，`test:pig-auto` 41 项、`test:pig-lock-hints` 3 项通过。
- ✅ [2026-11-14] 第 52 关按动态铁笼模型整关搜索得到 164 步；不优先开笼，独立重放并实机通关，失焦后核对状态续接，保存完整步骤图和胜利画面。
- ✅ [2026-11-14] 进入第 53 关并保存首屏；自动识别将 70 计数铁笼误判为未知蓝色物件，未点击并留证停止，待处理。
- ✅ [2026-11-14] 铁笼笼外阶段接入通用连续流程：`pig_cage.py` 提取非矩形和重叠笼体，`pig_cage_stage.py` 局部 OCR、方向多帧核对、解锁目标搜索、未生效动作恢复和开笼后重识别；`pig_fast_locked_solver.cpp` 与 `play-pig-locked.py` 独立支持动态笼格验证。第 53 关已自动识别、执行笼外阶段并确认开笼；阶段路线未保证通关，完整搜索继续。`test:pig-cage` 14 项、`test:pig-locked` 8 项、`test:pig-special` 4 项、`test:pig-ocr` 4 项通过。
- ✅ [2026-11-14] 第 53 关通用流程识别 L 形铁笼、先执行笼外动作并自动核对开笼；修复数字遮挡形成的占格空洞、单数字 OCR 局部误读和仅需达到解锁目标的阶段搜索。两次完整搜索达到预算，开笼后 27 猪的通关仍待验证，保留现场。

- ✅ [2026-11-14] 第 53 关继续执行经验证的阶段动作，余猪从 27 减至 20；后续阶段未找到离场路径，保存 `level-53-continuation-stuck.png`，并独立重放验证 99 步历史前缀，以此前缀为参考的整关回溯达到 180 秒、3679088 个状态，未找到完整解，仍待寻找。

- ✅ [2026-11-14] 整理第 53 关求解交接包：包含首屏及还原标注图、97 猪初始布局、动态笼规则、99 步独立重放验证的历史前缀及当前卡关截图；交接材料位于被忽略的参考目录。

- ✅ [2026-11-14] 第 53 关外部路线经独立重放和逐步实机核对，109 步清除 97 只并通关；保存胜利截图及步骤顺序图。第 54 关锁计数 OCR 为 40，因方向未确认而暂停。

- ✅ [2026-11-14] 第 54 关人工核对锁猪向下，局部 OCR 计数 40；输出 88 猪初始 JSON 并实机确认阶段路线，剩余 19 猪时当前模型无进一步离场路径，保留现场待续。

- ✅ [2026-11-14] 第 54 关按外部提供的 114 步路线实机通关并保存步骤图、胜利图；进入第 55 关，采集两个铁笼关卡的初始识别候选，遮挡与方向尚需核对。

- ✅ [2026-11-14] 完成临时通用启发式求解实验：第 53 关以 2545 个状态复现 109 步，项目验证器通过；第 55 关候选布局 60 秒未找到完整解。实验代码未接入项目。

### 猪了个猪

- ✅ [2026-11-14] 接入可选通用启发式求解策略。
  - 新增 `pig_heuristic_solver.py`、`solve:heuristic-pig` 和自测入口，保留原生求解默认行为；候选路线转换后由现有规则独立重放，搜索超限不等于无解。
  - 第 53 关生成并独立验证 112 步，第 55 关生成并独立验证 117 步；动态笼、非法候选及不支持对象通过针对性检查。

### 猪了个猪

- ✅ [2026-11-14] 第 56 关实机通关：初次分阶段进入死局，利用两次开笼画面还原 93 猪及双笼，独立重放 110 步并在重开后逐步核对执行，保存初始布局、步骤图和通关截图。

### 猪了个猪

- ✅ [2026-11-14] 第 57 关实机通关：根据首屏与开笼画面还原 97 猪布局，搜索并独立验证 114 步，重开后逐步核对执行并保存步骤图和胜利截图。

### 猪了个猪

- ✅ [2026-11-14] 第 58 关实机通关：处理双笼计数 1 漏识别，结合开笼画面还原 91 猪并验证 124 步；窗口遮挡时确认待处理动作未生效后续接，合并首屏步骤图与胜利截图。

### 猪了个猪网页

- ✅ [2026-11-15] 初步接入动态铁笼及第 56、57 关：更新网页引擎、关卡数据和选择入口；`npm run test:pig-web` 通过。动画浏览器测试存在时间断言失败，特殊机制扩展及发布仍在进行中。

- ✅ [2026-11-15] 扩充猪了个猪网页关卡：新增第 5、6、7、9、10、12、17、19～25、27、30、58 关，其中第 58 关包含两个动态铁笼；更新网页选择、静态服务及测试清单，45 项网页测试通过。第 2～58 关的其余接入及公网发布仍未完成。

- ✅ [2026-11-15] 根据胜利记录接入第 53、54、55 关，含锁猪和动态铁笼；网页关卡与规则测试 48 项通过。其余缺失关卡及公网发布仍在进行中。

- ✅ [2026-11-15] 网页引擎增加鸭子连通离场、小象矩形占格，接入第 11、14、16、26、37、38、39 关；`npm run test:pig-web` 57 项通过。其余关卡和发布仍在进行中。

- ✅ [2026-11-15] 拼接并接入网页第 2、3、41 关，覆盖鸭子、剪刀和绳索；网页规则测试 60 项通过。第 43、50、51、52 关尚待还原完整机制。

- ✅ [2026-11-15] 核对第 52 关首屏与开笼画面，按网格还原矩形及 L 形双笼并接入网页；164 步重放与网页规则测试 61 项通过。

- ✅ [2026-11-15] 拼接第 50 关首屏与 126 步通关记录并接入网页；网页规则测试 62 项通过。核对线上和本地均仅对离场播放动画。

- ✅ [2026-11-15] 完成第 2～58 关网页接入及公网发布：第 43 关按首屏还原小象不规则占格，第 51 关对齐开笼前后网格与编号；57 关完整重放、64 项规则测试通过，Chromium 抽查七个关卡加载，公网 61 个资源 SHA-256 与本地一致。

- ✅ [2026-11-15] 修复网页铁笼上缺少倒计时数字：在每个未开笼的笼体内显示独立计数；第 52 关浏览器验证初始、递减、开笼和回退，64 项规则测试通过，公网脚本与样式 SHA-256 核对一致。

- ✅ [2026-11-15] 修复绳猪绑绳方向：横向猪显示竖直绑绳，纵向猪显示水平绑绳并随数量居中；Chromium 验证四个朝向，公网脚本 SHA-256 与本地一致。

### 猪了个猪

- ✅ [2026-11-15] 实机通关第 60、61 关：第 60 关完整路线 124 步；第 61 关人工复核蓝底铁笼与开笼画面，还原 94 猪并执行独立验证的 116 步。各关首屏、步骤图和胜利截图保存在 `docs/references/pig-game/play-runs/`；蓝底铁笼自动识别待改进。

### 猪了个猪

- ✅ [2026-11-15] 第 63 关实机通关：首屏及开笼后画面还原 95 猪与两鸭，确认三猪两鸭离场使铁笼计数从 35 降至 30；完整 132 步分段独立重放并与实机动作核对，首屏顺序图和胜利截图保存在 `docs/references/pig-game/play-runs/level-63-run-20261115-114159-030312/`。蓝底铁笼与鸭子的通用自动流程待完善。

### 猪了个猪

- ✅ [2026-11-15] 实机通关第 64、65、66 关：分别独立重放并核对 106、105、119 步，保留首屏、顺序图与胜利截图；第 64 关人工复核蓝底 L 形铁笼，第 66 关包含 20 鸭和计数 96 锁猪。第 67 关已开笼，完整路线待搜索。

### 猪了个猪

- ✅ [2026-11-16] 实机通关第 67、68、69、70 关：
  - 第 67 关：重开后分段执行已独立重放验证的 121 步完整路线（78 步前置 + 1 步开笼 + 42 步开笼后，93 只猪），保存初始布局、顺序图和胜利截图于 `docs/references/pig-game/play-runs/level-67-run-20261115-221312-792782/`。
  - 第 68 关：分阶段开 30 计数铁笼并结合开笼画面还原 94 只猪与动态笼，启发式搜索并独立重放验证 132 步完整路线（38 步前置 + 1 步开笼 + 93 步开笼后），重开后实机通关并保存完整证据于 `docs/references/pig-game/play-runs/level-68-run-20261116-215323-766300/`。
  - 第 69 关：复核 97 只猪及 45、50、70 三只计数锁猪，延后 40/90 号猪避开死锁环后求得并独立重放验证 130 步完整路线，实机通关并保存完整证据于 `docs/references/pig-game/play-runs/level-69-locked-20261116-224909-599846/`。
  - 第 70 关：提取 91 只猪并由原生 C++ 求解器计算且独立重放验证 125 步完整路线，实机通关并保存完整证据于 `docs/references/pig-game/play-runs/level-70-locked-20261116-230023-093387/`。

- ✅ [2026-11-16] 接入第 60～70 关至网页 `web/pig-level/` 并优化通用求解与执行脚本：
  - 新增 `web/pig-level/level-60.json` ～ `level-70.json`，更新 `app.mjs`、`index.html`、`scripts/serve-pig-level.js`、`tests/pig-level-web.test.js`；修复 `web/pig-level/engine.mjs` 鸭子离场未计入 `exitCount` 的问题；`npm run test:pig-web` 77 项全部通过。
  - `scripts/pig_locked_candidate.py` 新增 `profile_level` / `select_solver_profiles` 机制识别路由及 `strategy='auto'`，并支持多档启发式策略自动回退；`scripts/play-pig-locked.py` 优化 `match_cage_frame` 在蓝底漏检笼体时回退至已复核 `expected_cells` 边界过滤笼内猪；`npm run test:pig-locked`（8 项）与 `npm run test:pig-heuristic`（4 项）通过。
  - 在 `/mnt/AASC/goal/pig-game.md` 记录可复用开局提示词与已完成阶段目标。

- ✅ [2026-11-17] 实机通关第 71、72 关：
  - 第 71 关：复核 106 只猪与 2 只新机制“炸弹猪”（碰撞 3 次引爆），使用 `strategy='auto'` 求得并独立验证 140 步安全路线（炸弹猪碰撞均 ≤ 2 次），实机通关并保存证据于 `docs/references/pig-game/play-runs/level-71-locked-20261117-005010-115675/`。
  - 第 72 关：复核 93 只猪、3 只剪刀猪与 2 只捆绑猪，启发式求解并独立重放验证 135 步完整路线，实机通关并保存证据于 `docs/references/pig-game/play-runs/level-72-locked-20261117-011443-567073/`。
  - 第 73 关：复核 104 只猪与 5 只炸弹猪，使用 `strategy='auto'` 求得 129 步安全路线（每只炸弹猪碰撞均 ≤ 2 次），中断后从第 90 步续跑实机通关并合并保存证据于 `docs/references/pig-game/play-runs/level-73-run-20261117-081902-190190/`。
  - 第 74 关：复核 99 只猪与 3 只炸弹猪（修正 98 号炸弹猪朝向为 `west`），延后 53 号猪重算后半段将 100 号炸弹猪碰撞从 3 次降至 1 次，124 步安全路线实机通关并保存证据于 `docs/references/pig-game/play-runs/level-74-locked-20261117-084100-561849/`。
  - 第 75 关：复核 97 只猪与 2 只炸弹猪，使用 `strategy='auto'` 求得 112 步安全路线（炸弹猪总碰撞均 ≤ 2 次），实机通关并保存证据于 `docs/references/pig-game/play-runs/level-75-locked-20261117-094536-189387/`。
  - 第 76 关：还原 90 只猪与 52 计数 L 形动态铁笼，独立重放验证 131 步完整路线（65 步前置 + 1 步开笼 + 65 步开笼后），重开后分段实机通关并保存完整证据于 `docs/references/pig-game/play-runs/level-76-run-20261117-101408-194944/`。
  - 第 77 关：复核 92 只猪与 4 只炸弹猪（修正 17 号猪朝向为 `east`），延后 44/50 号猪确保炸弹猪总碰撞/滑动次数均 < 3，101 步安全路线实机通关并保存完整证据于 `docs/references/pig-game/play-runs/level-77-run/`。
  - 第 78 关：复核 89 只猪与 4 只炸弹猪，延后 89 号炸弹猪求得 124 步安全路线（炸弹猪总碰撞/滑动次数均 ≤ 2 次），一次实机通关并保存完整证据于 `docs/references/pig-game/play-runs/level-78-run/`。
  - 第 79 关：复核 87 只猪、16 只鸭子、5 把计数锁（87/87/93/93/93）、4 只剪刀猪、1 只捆绑猪与 3 只炸弹猪（80/81/82 碰撞均 ≤ 1 次），通过 88 号先滑动挡住 89 号避免形成死锁环，120 步完整路线一次实机通关并保存完整证据于 `docs/references/pig-game/play-runs/level-79-run/`。

### 窗前折纸工作台

- ✅ [2026-11-23] 完成网页版折纸模拟器首版设计。
  - 在 `goal/gami.md` 记录可复用的会话目标，补充设计、伪代码和实施任务。几何、光照与触控验收均列为开发阶段任务。
- ✅ [2026-11-23] 扩展折纸设计，增加多角向心折、整边翻折以及参考 Pig-game 的程序合成音效与音乐；同步目标、交互、伪代码和验收任务。
- ✅ [2026-11-23] 裁纸设计增加手动行列、方格联动和分区数量预览，同步规格与验收用例。
- ✅ [2026-11-23] 完成《鸢一折纸》游戏首页设计，明确新建、继续、导入、浏览的横竖屏布局、本机存档语义与发布验收目标。
- ✅ [2026-11-23] 发布《鸢一折纸》可玩首版。
  - 新增 `web/gami/`、几何自测与运行入口，支持折纸、分区裁切、陈列、本机存档和合成音乐音效。
  - 通过 `npm run test:gami`，SDDM 实体显示器硬件 WebGL 验证首页与工作台，公网 HTTPS 七个资源摘要与本地一致。

- ✅ [2026-11-23] 记录《鸢一折纸》悬空观察设计修订与在线参考，记录编辑与陈列场景的观察目标。
- ✅ [2026-11-23] 发布悬空折纸与角点吸附。
  - 编辑与陈列可从背面观察；单角和多角拖折支持屏幕空间吸附及释放。DISPLAY=:0 实测背面拖角、释放再吸附、提交后的坐标对齐；3 项几何与吸附自测通过。

- ✅ [2026-11-23] 记录手工拖折手势提案与提交、取消规则，供下一次交互改版确认。
- ✅ [2026-11-23] 默认使用手工拖折，按住角或边缘翻起纸瓣，松手压平并保存。
  - 更新折叠几何、页面手势与输入面板；保留精确折角和多角操作，四项自测及 DISPLAY=:0 硬件拖折验收通过。

- ✅ [2026-11-23] 记录手工折纸松手保持形状的设计修订，补充继续调整与主动压平的规格。
- ✅ [2026-11-23] 手工拖折松手保持纸瓣，支持再次拖动、自动存档、显式压平和逐步撤销。
  - 更新 `web/gami/app.mjs`、`scene.mjs`、`held-fold.mjs` 与页面工具栏，保持旧存档兼容；同步设计、伪代码、任务和使用文档。
  - `npm run test:gami` 验证几何与存档；`DISPLAY=:0 npm run test:gami` 在 SDDM 图形会话与 Intel HD 610 硬件 WebGL 上验证拖折、刷新、取消、压平和撤销。真实移动设备验收待完成。
- ✅ [2026-11-23] 发布手工拖折保持功能至外网 `https://c.aasc.us/mnt/game/gami/`。
  - 8 个网页资源公网 HTTP 200、大小及 SHA-256 均与本地一致；`DISPLAY=:0` 硬件 Chromium 验证首页、新建、拖折保持、继续和压平，页面错误为 0。
  - 外网切换前版本保留在 `/home/as/a/game/gami.backup-1795421769064-136036`。
- ✅ [2026-11-23] 修复手工折角提示已吸附但松手后纸尖未贴合目标的问题。
  - 更新 `web/gami/app.mjs` 与 `held-fold.mjs`：吸附时预览和存档均保持纸尖贴合，重新拖离后恢复弯曲；同步设计、伪代码、任务、使用说明和自测。
  - `DISPLAY=:0 npm run test:gami` 6 项通过；公网鼠标吸附及继续、压平验收通过，8 个资源 HTTP 200 且大小、SHA-256 与本地一致。外网旧版保留于 `/home/as/a/game/gami.backup-1795422429899-615176`。
- ✅ [2026-11-23] 记录有厚度纸张、持久折痕及折痕交点和边可直接操作的待确认方案；补充设计、伪代码、任务和待办，尚未实现。
- ✅ [2026-11-23] 实现并发布有厚度的点边折纸、持久折痕及直接拖动折痕展开。
  - 新增 `web/gami/paper-topology.mjs`、`paper-contact.mjs`，更新 `app.mjs`、`fold.mjs`、`held-fold.mjs`、`scene.mjs`；材料交点和分割边可拾取，纸面具备正背表面与侧壁，折痕及物理层位移随存档保存。
  - 接触扫描阻止纸瓣穿透，接缝按屏幕容差拾取；独立旧纸角可展开，受外层阻挡时保持安全位置。当前新折线需从公共平面建立，复杂弯折轴与移动设备性能保留为后续项。
  - `DISPLAY=:0 npm run test:gami` 13 项全部通过；公网鼠标验收压平留痕、边展开和刷新恢复，页面错误 0，10 个资源 HTTP 200 且大小、SHA-256 一致。
  - 外网旧版保留于 `/home/as/a/game/gami.backup-1795427938377-299768`；同步设计、伪代码、任务、使用说明、目标与待办。
- ✅ [2026-11-23] 记录纸张厚度设置提案，尚未实现。
  - 在 `docs/design/gami.md`、`docs/spec/gami.md`、`docs/task/2026-11-23_纸张厚度设置.md` 与 `docs/todo.md` 记录每纸厚度输入、统一几何及接触参数、存档兼容与穿透校验；待确认后修改代码和验证。
- ✅ [2026-11-23] 增加并发布每张纸独立的厚度设置。
  - `web/gami/index.html`、`style.css`、`app.mjs`：新建/添纸可填写厚度，工作台左上方提供滑块与数值输入；范围为原纸边长 0.1%～1%，默认 0.4%，随每纸存档、撤销、刷新及导入导出保存。控件移出底部面板，避免遮住待压平纸角。
  - `paper-topology.mjs`、`paper-contact.mjs`、`scene.mjs`：统一读取材料厚度用于正背表面、侧壁、折痕、可见拾取、层间距及折痕接触；变更时扫描层位移过渡，穿透或超出预算保留原值，旧存档默认值兼容。
  - `DISPLAY=:0 npm run test:gami` 15 项全部通过（SDDM / Intel HD 610），覆盖厚度输入、独立添纸、撤销、已折纸调整、刷新和真实 JSON 导出再导入，以及原有吸附、折痕、交点与展开。
  - 公网 `https://c.aasc.us/mnt/game/gami/` 10 个资源 HTTP 200，大小及 SHA-256 与测试版本一致；旧版备份 `/home/as/a/game/gami.backup-1795429294592`。同步设计、伪代码、任务、目标、使用说明与待办，完成任务已从待办移除。
  - 公网硬件浏览器实际操作验证新建厚度、滑块、已折纸增厚、撤销、折痕展开及刷新恢复，页面错误 0；390×844 窄屏模拟布局检查通过，真实移动触控性能仍待设备实测。
- ✅ [2026-11-23] 定位层间净间隙为零和吸附标记使用零高度投影的问题，记录修复方案，尚未修改功能代码。
  - 在设计、伪代码、任务及待办记录纸厚 25% 的净间隙、统一可见表面锚点与吸附投影、旧层位移兼容及回归用例，待用户确认。
- ✅ [2026-11-23] 修复重叠纸面无净间隙及吸附提示与可见位置不一致，发布外网。
  - `web/gami/paper-topology.mjs`、`paper-contact.mjs`：层中心距为纸厚的 1.25 倍，表面净间隙为纸厚 25%，接触与厚度调整使用统一包络；旧层位移安全迁移一次，失败保留原形并按旧距离展开。
  - `scene.mjs`、`app.mjs`、`held-fold.mjs`：拾取、拖动反投影、操作点与橙色标记使用实际表面锚点；保存吸附目标材料坐标，预览及再次拖动保持同一目标。修正边中点零高度投影导致的折线偏移。
  - `fold.mjs` 及共面分层：在既有容差检查后恢复精确公共平面，平折输出精确零高度；使用线性投影识别细小重叠片，避免漏分层导致改厚度被拒绝。
  - `DISPLAY=:0 npm run test:gami` 19 项通过，SDDM / Intel HD 610 硬件 WebGL；截图中正面、斜视及背面标记中心误差为 0.093 / 0.114 / 0.108 px。同步设计、伪代码、任务、使用说明、目标和待办，完成项已移出待办。
  - 公网 10 个资源 HTTP 200，大小与 SHA-256 均与测试版本一致；旧版备份 `/home/as/a/game/gami.backup-1795433100636`。
  - 公网硬件浏览器鼠标验收净间隙、材料吸附目标、厚度调整、撤销、折痕展开和刷新恢复，页面错误 0；390×844 窄屏模拟布局检查通过。

- ✅ [2026-11-23] 增加并发布独立「分开」工具，沿已有折痕从点边展开压平纸瓣。
  - 新增 `web/gami/separate.mjs`，更新 `app.mjs`、`scene.mjs`、`index.html`、`style.css`：按所选材料面关联已有折轴，交点分段可选轴，青色折痕及橙色展开轴，拖动角点、边界或折痕实际展开；小角度安全试转投影支持斜视和背面方向。
  - 松手保持、自动存档、撤销、取消及切换工具沿用版本 1；无折痕和待压平纸张提示操作条件，保留厚度、层间净间隙与碰撞约束。同步设计、伪代码、任务、目标、使用说明和待办；完成条目已移除，真实移动设备手感与性能仍待验收。
  - `DISPLAY=:0 npm run test:gami` 21/21 通过（SDDM / Intel HD 610），新增角点、边界、折痕、选轴、取消、撤销、刷新及 390×844 CDP 触控用例，页面错误 0；原有吸附、厚度与真实导入导出回归通过。
  - 公网 `https://c.aasc.us/mnt/game/gami/` 的 11 个资源 HTTP 200，大小与 SHA-256 和测试版本一致；旧版备份 `/home/as/a/game/gami.backup-1795439566166`。
  - 公网 SDDM Chromium 实测角点抬起、边界完全展开、撤销、折痕保留与 390×844 触控通过，页面错误 0。

### 鸢一折纸

- ✅ [2026-11-23] 改善分开手感并发布外网：抓取点沿真实投影轨迹跟随鼠标或手指，支持连续展开、回拖和活动纸瓣高亮。
  - `web/gami/app.mjs`、`separate.mjs`、`scene.mjs`：透视校正边上抓取位置，三维折轴轨迹求角，端点贴合与原接触扫描共同限制展开；取消、松手保持和撤销沿用原存档格式。
  - `tests/gami.test.js`：新增含材料坐标的旋转对照、不同投影及回拖求角；SDDM / DISPLAY=:0 / Intel HD 610 下回拖误差小于 4px，角点抬起、边界完全展开、折痕拖动、取消、切换、撤销、刷新和 390×844 触控通过，页面错误 0。修正导入回归匹配旧确认框的时序。
  - `DISPLAY=:0 npm run test:gami` 22/22 通过；补充材料坐标旋转对照测试通过。旧功能浏览器回归通过，正面/斜视/背面吸附标记误差 0.093/0.114/0.108px。设计、伪代码、任务、目标、使用说明和待办同步；真实移动设备手感仍待验收。
  - 公网 11 个资源 HTTP 200，大小与 SHA-256 均一致；旧版备份 `/home/as/a/game/gami.backup-1795446795121`。

### 鸢一折纸

- ✅ [2026-11-23] 调研手工折纸的点边对齐、预折痕、展开及多折痕协同，记录对向抓取交互草案。
  - 更新 `docs/design/gami.md`、`docs/spec/gami.md`、`docs/todo.md` 及任务文档；当前实现只支持单抓取/单轴，双指仅环视，已记录差距。待确认“对向平行角点”的材料层语义，未修改功能代码或发布。

### 鸢一折纸

- ✅ [2026-11-23] 记录双模式预折痕补充方案：折后保持与压痕后还原起折前姿态分离。
  - 更新 `docs/design/gami.md`、`docs/spec/gami.md`、`docs/todo.md` 和任务文档；明确恢复原位置/纸形/纸层、保留旧折痕及新增交点边，尚未修改功能代码或发布。

### 鸢一折纸

- ✅ [2026-11-23] 定位弯折时角点球被隐藏的条件，记录持续显示角点及取消未完成弯折方案。
  - `scene.mjs` 当前在预览或 heldFold 存在时跳过普通标记；拟按材料拓扑映射弯曲表面。同步设计、伪代码、待办及双模式任务文档，尚未修改功能代码。

### 鸢一折纸

- ✅ [2026-11-24] 实现折痕/预折痕双模式、双角对向分开、弯折角点球及取消整轮弯折。
  - `web/gami/held-fold.mjs`、`paper-topology.mjs`：预折痕细分原材料面并继承原姿态与层位移，保留旧折痕和可操作交点；重复共线压痕去重，取消不新增折痕。
  - `pair-controls.mjs`、`separate.mjs`、`paper-contact.mjs`：编号显式选层，鼠标先固定再拖另一角，双指共轴对向拉开；相对角使用原接触扫描，整体刚性旋转保留材料长度及层间净间隙。
  - `app.mjs`、`scene.mjs`、`index.html`、`style.css`：弯折预览和待压平状态持续显示真实材料角点；左上取消入口终止整轮操作，迟到松手不会重存。模式刷新恢复、撤销和旧存档兼容；预折痕纸不进入原纸裁切路径。
  - `tests/gami.test.js` 新增几何及浏览器用例；专项验证预折痕还原、整轮取消、鼠标固定角与 390×844 CDP 双指分开通过，页面错误 0。完整回归发现并修复底部按钮遮挡纸角；取消按钮移至左上材料参数下方。最终 `DISPLAY=:0 npm run test:gami` 25/25 通过，SDDM / Intel HD 610，未跳过用例。
  - 同步设计、伪代码、任务、目标、使用说明与待办；完成条目已移除，真实移动设备手感及多折轴耦合仍列为后续工作。
  - 公网 `https://c.aasc.us/mnt/game/gami/` 的 12 个资源 HTTP 200，大小及 SHA-256 与测试版本一致；旧版备份 `/home/as/a/game/gami.backup-1795449557943`。
  - 公网硬件浏览器确认预折痕还原、取消入口及双角编号加载正常，页面错误 0。

### 鸢一折纸

- ✅ [2026-11-24] 检查工作台操作 UI，记录游戏化界面方案，待用户确认。
  - 更新 `docs/design/gami.md`、`docs/spec/gami.md`、`docs/todo.md` 及 `docs/task/2026-11-24_折纸游戏化操作界面.md`：建议图标工具栏、模式分段按钮、上下文动作、设置收纳和 HUD 边界避让；尚未修改功能代码或发布。

### 鸢一折纸

- ✅ [2026-11-24] 实现游戏式工作台 UI：悬浮图标工具栏、折痕/预折痕分段按钮、固定确认取消区，以及按需展开的厚度与声音设置。
  - `web/gami/index.html`、`style.css`、`hud.mjs`、`app.mjs`：米白/青绿/暖橙控件、按压与选中反馈、44px 触控目标、横竖屏适配、Escape 关闭设置和焦点恢复；保留已有折纸/存档动作契约。
  - `pair-controls.mjs` 按实际 HUD 边界避让编号；修复工具容器与按钮状态属性冲突，固定提示栏高度，避免第一指抓角后第二编号跳位。
  - `tests/gami.test.js` 更新真实入口，增加桌面/竖屏/横屏的按钮尺寸、点击可达性、设置避让与 UI 不改变存档验证；旧厚度/吸附/待压平/撤销浏览器回归通过，单点分开及 HUD 用例复跑通过；定位双指测试在切换视口后读到桌面旧坐标，增加真实重绘等待后双指专项通过，完整双模式复跑通过。26 项用例分组验证通过（22 项几何/状态 + 4 组浏览器），DISPLAY=:0 / SDDM / Intel HD 610；首轮异常退出不计通过，修正后的用例已重跑。
  - 用户补充角点不跟手和弯折抬高反馈，已记录原因、拟修正文件及实际表面投影求解方案，等待补充确认；本次尚未改动几何算法。
  - 已切换公网 `https://c.aasc.us/mnt/game/gami/`，13 个资源 HTTP 200、大小和 SHA-256 均一致；旧版备份 `/home/as/a/game/gami.backup-1795489841318`。
  - 公网硬件浏览器实测设置开关、预折痕还原、取消入口及双角编号加载通过，页面错误 0。完成 UI 任务已从待办移除，角点跟手/抬高补充方案仍待确认。

### 鸢一折纸

- ✅ [2026-11-24] 修复角点拖动偏离鼠标，降低手工弯折抬高幅度。
  - `web/gami/drag-projection.mjs`、`app.mjs`：根据弯曲后的实际材料表面投影逆解拖动目标，保留按下球心偏移，最多六轮阻尼迭代，不在求解中重建场景；吸附仍使用精确材料目标。
  - `held-fold.mjs`：新弯曲宽度上限 0.42 → 0.14，增益 0.45 → 0.16；继续拖动采用较低增益，旧存档保持原形与原合法范围。
  - `tests/gami.test.js` 新增投影逆解、退化/非法候选和实际浏览器连续跟手验证，支持通过 GAMI_TEST_URL 验证公网。23 项几何/状态 + 3 组受影响浏览器测试通过；正面/斜视/再次抓取误差 <2px，抬高不超过纸边长 4.5%，吸附像素标记误差 <0.12px。厚度、刷新、压平、撤销、预折痕还原、整轮取消及双角鼠标/触控回归均通过。
  - 同步 design/spec/task/usage/goal 文档，已完成事项从 todo 移除；真实移动设备手感与复杂分区性能保留为待办。
  - 已发布公网 `https://c.aasc.us/mnt/game/gami/`，14 个资源 HTTP 200、大小及 SHA-256 一致；旧版备份 `/home/as/a/game/gami.backup-1795495640159`。
  - 公网 DISPLAY=:0 硬件浏览器跟手专项复测通过，页面错误 0。
