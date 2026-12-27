# 独立 MMD AR 变更记录

### 雨天花房光影通透感与冷暖氛围对比

- ✅ [2026-12-27] 对照参考图优化雨天花房的彩窗/穹顶通透度、窗外冷色水光与室内暖金灯火对比，零新增光源、贴图或渲染通道，保持 PMX 材质与前景花叶亮度基准。
  - `web-greenhouse-pbr.mjs` 扩展 `glazing()` 透光掩码以覆盖粉紫、暖金、奶油和浅青彩玻璃片并保留铅条石框层次，同时在 `roomEnvironment()` 中拉开侧窗青蓝水光、穹顶透光与吊灯/壁灯/边几暖灯反射带的色温对比。
  - `web-greenhouse-glass.mjs` 将窗面和穹顶底色及自发光调整为暖白浅香槟基调，提亮窗外上层水景与青蓝丁达尔光束并将 `addOcean()` 深度响应调整至 0.52；`web-greenhouse-lighting.mjs` 柔化远景压暗并增强清透青白散射光。
  - `web-greenhouse-lights.mjs` 复用 3 盏点光，调暖吊灯金琥珀照度并显著增强右下边几提灯/蜡烛区的暖橙溢光，微调半球光为暖顶光配清冷青蓝下反射；`web-greenhouse-kit.mjs` 优化灯光晕为清晰外圈与暖白亮芯双层衰减；`web-greenhouse-floor.mjs` 拉大湿地积水光滑度反差并强化冷窗与暖灯反射。
  - 验证：10 个花房模块通过 `node --check`，`npm run build:web:mmd-ar-test` 构建成功，花房单测 21/21 通过（95 可绘制对象、489,361 三角形、13 纹理预算不变）；SwiftShader 浏览器回归 4 组全过（黄铜与湿地反射差值分别升至 30.36 与 33.66，PMX 差值 0.0029，花叶阴面/向阳亮度 43.99 / 119.36，中央粉花饱和度 57.91%，1344×756 横屏正/偏角无 WebGL 错误）。详见[光影通透与冷暖对比任务](task/20261227_MMDAR花房光影通透与冷暖对比.md)。

### 雨天花房实体 PBR 材质

- ✅ [2026-12-27] 雨天花房的 89 个实体网格默认采用 Three.js 标准或物理材质。黄铜、瓷沿、石地、木料、织物、彩玻璃、水体和花叶分别响应光照。保留 PMX、叶片明度、逆光透射、暖灯、雨效、第三人称跟随和自然遮挡。
  - 新增 `web-greenhouse-pbr.mjs`，调整 `web-greenhouse-kit.mjs`、`web-greenhouse-lighting.mjs` 和 `web-rainy-greenhouse.mjs`。合批后仍保留表面参数，环境反射仅绑定布景材质。先绘制不透明花叶，跳过照射范围外的灯光计算。
  - 更新 `web-greenhouse-bath.mjs`、`web-greenhouse-floor.mjs`、`web-greenhouse-glass.mjs`、`web-greenhouse-garden.mjs` 和 `web-greenhouse-lights.mjs`。修正龙头金边、水柱落点、木纹走向和毛巾穿杆。玻璃和水使用菲涅耳反射与透明叠放。窗外远景、光晕和雨粒保留特效。
  - 更新 `web-rainy-greenhouse.test.js` 与 `web-rainy-greenhouse.browser.test.js`。33 份脚本通过语法检查，独立网页构建和 12 处版本指纹检查通过。花房 21 项与相关回归合计 80 项通过，另有 7 组 Puppeteer 与 SwiftShader 检查通过。核对 28 组同机位原图，切换反射时人物面部取样无变化。旧法线状态、光影、操作和相机接管复验未见页面或 WebGL 错误。
  - Intel HD Graphics 610 在 1344×756 下默认环绕由 4.97 降至 4.51 FPS，均衡和轻量为 9.79 和 13.62 FPS。详见[材质、实拍及两轮帧时记录](task/20261227_MMDAR花房实体PBR材质.md)。

### 雨天花房叶片整体提亮

- ✅ [2026-12-27] 按首轮提亮效果再亮一倍。阔叶、小叶、细长叶和蕨叶的阴面与向阳面同步提亮，保留花瓣原色、叶脉、透光、阴影和全局曝光。
  - `web-greenhouse-lighting.mjs` 在叠加透光和高光前，将叶片线性漫反射由首轮试拍的 1.20 倍调至 2.40 倍。核显同机位的阴面和向阳叶亮度由 24.08、74.18 升至 43.27、119.24。中央粉花饱和度维持 60.51%。
  - `web-rainy-greenhouse.browser.test.js` 增加两处日光叶面取样。31 个文件通过语法检查，网页构建成功。花房 17 项单测和相关回归合计 75 项通过，Puppeteer 与 SwiftShader 另 3 项通过。花叶逆光与投影、旧法线开关、横屏和偏转机位复测未见页面或 WebGL 错误。
  - 已更新子项目设计、实现伪代码和待办。详见[叶片对照与验证结果](task/20261227_MMDAR叶片整体提亮.md)。

### 雨天花房原版花型与局部透光

- ✅ [2026-12-27] 恢复日光下的花型、深粉花色和叠瓣阴影。上一版把外瓣收圆、向浅色混合，环境光也参与了背面透射，导致花丛变淡。
  - `web-greenhouse-garden.mjs` 恢复四种花瓣的曲面、折面和顶点原色，保留花心封口及叶片避让。`web-greenhouse-lighting.mjs` 保留叶脉和柔和反光，只让来自背后的光穿过叶肉与花瓣薄边，按实际照明和投影衰减。未改全局曝光、PMX 材质、相机或预设。
  - 同机位中央粉花的原版、上一版及本版饱和度分别为 60.40%、50.54%、60.51%。与原版同位置的 RGB 通道平均绝对差由 17.887 降到 0.714。原花瓣的坐标、法线、颜料、索引与实例变换比对一致。场景三角形减少 6,750 个，仍使用 12 张布景纹理。
  - `web-rainy-greenhouse.test.js` 和 `web-rainy-greenhouse.browser.test.js` 增加轮廓、颜料、花心、日光色彩和透光对照。换灯后先固定光照再读基线。顺光、环境光和无光下透光开关的像素差均为 0。逆光增量随主光投影从 16.02 降至 1.41。
  - `node --check` 通过 31 个文件，`npm run build:web:mmd-ar-test` 成功。花房单测 17 项通过，连同相关回归共 75 项通过。Puppeteer 与 SwiftShader 另 7 项通过，覆盖旧法线预览、首帧恢复、横竖屏、光影、跟随、自然遮挡和相机接管。核显 360 帧实拍雨粒持续移动，无页面或 WebGL 错误。Intel HD 610 默认环绕复测约 5.1 FPS，手机实机待验。
  - 已同步设计、伪代码、使用说明和待办。见[原版花型与局部透光的三版对照和验证记录](task/20261226_MMDAR原版花型与局部透光.md)。

### 雨天花房花叶透光、光照层次与自然遮挡

- ✅ [2026-12-26] 优化近景花瓣和叶片的逆光质感。原有花叶与硬质物件共用着色，合并几何时丢失了局部纹理坐标。
  - `web-greenhouse-garden.mjs`、`web-greenhouse-kit.mjs` 和 `web-greenhouse-lighting.mjs` 保留每片花叶的坐标和厚度变化，在 Three.js 中生成两张 256×256 细节纹理。叶脉、花瓣褶皱、高光和背面透光随灯位、观察方向及投影变化。花叶保留深度写入和投影，不增加全屏通道与阴影贴图。合并同类蕨叶后，布景共 106 个可绘制对象、5,043 个实例和 493,431 个三角形。
  - 同机位逐灯测试中，开启主光阴影后花叶透光增量从 23.45 降至 1.44，关闭所有灯后为 0。近景、逆光、灯位变化和第三人称操作见[花叶实拍与性能记录](task/20261226_MMDAR花叶透光与质感.md)。
- ✅ [2026-12-26] 拉开前景花叶、中景人物与浴缸、远处窗景的[光照层次](task/20261226_MMDAR花房自然光照层次.md)。
  - `web-rainy-greenhouse.mjs` 与 `web-greenhouse-lighting.mjs`、`web-greenhouse-lights.mjs`、`web-greenhouse-glass.mjs`、`web-greenhouse-floor.mjs`、`web-greenhouse-bath.mjs` 按当前视角和人物深度连续过渡。压低前景底色，保留薄边高光，入口柔光提亮中景，远窗稍冷且反差更低。保留日光预设、全局曝光和 PMX 材质。
- ✅ [2026-12-26] 取消切换机位时隐藏布景的逻辑，允许[自然遮挡](task/20261226_MMDAR花房物件自然遮挡.md)。
  - `web-greenhouse-follow.mjs`、`web-greenhouse-build.js` 与布景模块移除镜头避挡判定、分组隐藏和顶点遮罩。正面、左右、背面及回正时都保留花丛、家具、浴具、窗墙、屋顶和灯具。侧面或背面可能看不到完整人物，可滚轮拉近或调整角度。
  - `npm run build:web:mmd-ar-test` 成功，31 个文件通过 `node --check`，从 `display-mmd.js` 至场景子模块的 10 处引用均匹配文件内容指纹。定向回归共 74 项通过，含 `web-rainy-greenhouse.test.js` 的 16 项。另以 Puppeteer + SwiftShader 通过 `web-rainy-greenhouse.browser.test.js` 的 6 组实拍及 `web-ao-texel.test.js`。复验旧法线值隔离、取消预览首帧、浅色缸沿、暖灯、雨效、光影、鼠标和触摸、编辑器及模拟 AR 接管。未发现页面异常、着色器编译或 WebGL 错误。
  - 核显另实拍 20 张 1344×756 画布和 552 帧动态画面。验收包的 50 张 PNG 均通过数据块校验，压缩包 53 个文件完整，23 秒无声视频通过全片解码。Intel HD Graphics 610 默认日光环绕约 4.7 FPS，三档选配预设约 8.6、11.8 和 15.6 FPS，使用方法见[花房说明](usage/mmd-ar-greenhouse.md)。手机 WebView 与实体摄像头尚未实测。

### 雨天花房室内重建、实时光影与第三人称跟随

- ✅ [2026-12-26] 按用户参考图调整室内初始机位，保留米娅 PMX、动作与雨效。横屏人物约占画高 54.6%，偏左站立，右侧保留浅瓷金边玻璃浴缸。
  - `web-rainy-greenhouse.mjs` 与 `web-greenhouse-kit.mjs`、`web-greenhouse-glass.mjs`、`web-greenhouse-garden.mjs`、`web-greenhouse-floor.mjs`、`web-greenhouse-bath.mjs`、`web-greenhouse-lights.mjs` 在同一 Three.js 场景内生成拱顶彩窗、花架、前景花丛、暖灯、水景与拼花地面。参考图只用于比对。详见[室内重建记录](task/20261226_MMDAR参考图花房重建.md)。
- ✅ [2026-12-26] 修复布景明暗不随灯光面板变化、阴影只覆盖人物附近的问题，显示花房时启用第三人称跟随。
  - 原布景部分材质直接输出颜色，原阴影相机仅拟合 PMX。`web-greenhouse-lighting.mjs` 让实体接收主光、补光、局部暖灯和方向光阴影，按布景及人物范围调整阴影相机。玻璃、水、雨滴和灯芯不投射实心阴影。关闭主光与补光投影后，地砖取样区约 44.74% 的像素明显变亮。
  - `web-greenhouse-follow.mjs`、`web-greenhouse-build.js` 和 `build.js` 只在独立生成页接入跟随。左键或单指环绕，右键沿地面移人，滚轮或双指调整距离，近侧窗墙与挡住人物的物件整组隐藏。关闭花房恢复原操作。编辑器、AR 和相机动作优先。
  - 复验原有偏色修复。固定 7～22 的雾距未随 PMX 比例放大，旧存储与 v1 预设还可能开启诊断。更新取景后雾距随镜头和布景比例变化，旧开关不生效，法线预览只由手动勾选开启。取消首帧可见红蝴蝶结、蓝裙与浅色玻璃缸，刷新保持正常，SSGI、TAA 和雨效正常。
  - `npm run build:web:mmd-ar-test` 成功，25 个文件通过 `node --check`。`web-rainy-greenhouse.test.js` 13 项、旧法线对照修复后的 `web-ao-texel.test.js` 等 74 项定向回归均通过。`web-rainy-greenhouse.browser.test.js` 另以 Puppeteer + SwiftShader 通过 5 组真实 PMX 网页测试，覆盖横竖屏、遮挡、光影开关、触控、预览、刷新、编辑器及模拟 AR 接管。未发现页面或 WebGL 渲染错误。
  - Intel HD Graphics 610 在 1344×756 默认日光下环绕约 5.3 FPS。三档选配预设经导入和复位验证，环绕约 10.0、14.4 和 17.3 FPS。未改默认日光，未在手机或实体摄像头上测试。见[操作说明](usage/mmd-ar-greenhouse.md)及[截图、采样与验证记录](task/20261226_MMDAR花房光影与第三人称跟随.md)。

### 雨天花房与 AO 法线预览

- ✅ [2026-12-26] 修复默认画面整屏青蓝、远处彩窗消失和旧设置自动开启法线诊断。
  - 空存储也能复现偏色。花房随 PMX 放大后，原来的雾距仍为 7～22，角色与浴缸全部落在浓雾区。相机每帧按角色范围更新远裁面，又裁掉了后墙。
  - `web-rainy-greenhouse.mjs` 让雾距跟随相机和场景比例，调整局部灯与雨粒尺寸、布景位置、水平缸沿和水面。`build.js` 在相机声明后注入 Three.js 场景，取景与裁剪共用联合包围盒，AO 半径和阴影继续按角色计算。
  - `web-panel-groups.js`、`web-lighting-presets-build.js`、`web-lighting-defaults.mjs` 和 `web-lighting-presets.mjs` 停止恢复旧诊断键，兼容 v1 预设。预览只由本页手动勾选开启，其他灯光偏好保留。
  - `node --check` 检查 16 个文件，`npm run build:web:mmd-ar-test` 构建成功。`web-rainy-greenhouse.test.js` 等 40 项定向测试和 `web-rainy-greenhouse.browser.test.js` 真实网页回归均通过。
  - Puppeteer + SwiftShader 截图确认角色发色和服装、浅色瓷面、蓝绿彩窗、暖灯和动态雨效。取消预览首帧瓷面 RGB 即恢复为 194,186,183，刷新保持正常，无页面或 WebGL 错误。详见[复现数据和验收记录](task/20261226_MMDAR花房偏色与法线预览.md)。

### 历史记录

- ✅ [2026-12-15] 补齐 MD 丝袜脚底封口扇面并保留脚底三角面，同步外网 https://c.aasc.us/mnt/mmd-ar/：md-body-collider.mjs 跳过脚底 12% 区域及近似水平面（|ny|>0.55）避免误剔除脚底三角面；md-siwa-hosiery.mjs 无独立鞋材质时底边下探贴近脚底并为每只脚第 0 圈补齐闭合脚底扇面（含绑定脚底锚点随骨骼同步变形）。8/8 单测通过，重建 web-dist 并同步校验外网。
- ✅ [2026-12-15] 修复雪初音等弯曲腿型丝袜腿部露皮与底圈扭曲并同步外网 https://c.aasc.us/mnt/mmd-ar/：md-body-collider.mjs 的 detectInwardLegTriangles 改为 16 段局部高度中心判定（dot < -0.35），雪初音 y=1.87~11.41 整段腿皮误剔除归零；md-siwa-hosiery.mjs 钳位腿轴切线水平倾角（<=0.35*ay），雪初音第 0 圈由 [1.10, 3.29] 收敛为 [1.16, 1.37] 贴合脚背。8/8 单测通过，重建 web-dist 并校验外网 3/3 文件 HTTP 200 且 SHA-256 一致。
- ✅ [2026-12-15] 优化雪初音与西施原皮丝袜贴合并同步外网 https://c.aasc.us/mnt/mmd-ar/：md-body-collider.mjs 将装饰件（毛球/水晶/脚饰等）优先于 in-shoe 归入 hidden-garment，且存在独立皮肤/身体材质时自动排除 clothes/pants/腰带 合并材质，使丝袜穿在鞋面装饰与腿部水晶内侧；md-siwa-hosiery.mjs 脚踝兜底改为 nkleY - 0.05*legHeight 并支持 shoeOffsetRatio；md-cloth-ui.mjs 新增「鞋口微调」滑块。	ests/mmd-ar-md-cloth-shoe-sock.test.js 3/3 通过，重建 web-dist 并同步外网。
- ✅ [2026-12-15] 解决 MD 丝袜包住鞋子、脚饰与原袜子问题并同步外网 https://c.aasc.us/mnt/mmd-ar/：md-body-collider.mjs 将脚饰/下环归入 hidden-garment 并计算左右 ootInfo（shoeTopY 与脚踝骨骼 nkleY）；md-siwa-hosiery.mjs 新增 voidShoe（默认开启）按鞋口或脚踝自动收口底边，兼容米娅与未拆鞋材质的西施原皮；md-hosiery-extras.mjs 新增 createOriginalSockController 穿丝袜时安全肤色化原袜子（不露小腿空洞）并隐藏脚饰、脱下 100% 还原；md-cloth-ui.mjs 增加「鞋口自动收口」「原袜肤色化/隐藏脚饰」持久化开关。	ests/mmd-ar-md-cloth-shoe-sock.test.js 2/2 通过，重建 web-dist 并同步外网校验 5/5 文件 HTTP 200 且 SHA-256 一致。
- ✅ [2026-12-15] 收敛西施原皮 Blender 头发专用着色器光照亮度并同步外网 https://c.aasc.us/mnt/mmd-ar/：display-pmx-hair-shader.mjs 直射漫反射补乘 RECIPROCAL_PI 对齐物理能量守恒，主/次各向异性高光降至  .055/0.028，间接光  .72、边缘光  .06、基色下限  .012；单测 2/2 通过，重建 web-dist 并校验外网 4/4 变更文件 HTTP 200 与 SHA-256 一致。
- ✅ [2026-12-15] 同步 web-dist 至外网 https://c.aasc.us/mnt/mmd-ar/（远端 /home/as/a/mmd-ar/，排除根 .htaccess 保持 COOP/COEP 生效）：包含西施原皮 Blender 头发专用着色器、眼睛高光与 WASM SIMD 默认物理修复；公网 9/9 核心文件 HTTP 200 且 SHA-256 与本地完全一致。
- ✅ [2026-12-15] 新增西施原皮 Blender 头发专用着色器（display-pmx-hair-shader.mjs）：实现 Mipmap 覆盖率补偿 + Blender EEVEE 同款 HASHED 蓝噪透明 + Kajiya-Kay 双层各向异性发丝高光与黑发边缘光衰减；由 display-pmx-material-profile.mjs 按材质名升级、display-pmx-lighting-mode.mjs 兼容灯光面板 uniform，uild.js 补齐 display-pmx-hair-shader.mjs 与 display-pmx-material-profile.mjs 的 SHA-256 缓存指纹；单测通过并重建 web-dist。
- ✅ [2026-12-15] 优化西施原皮头发 Mipmap 衰减导致的镂空：display-pmx-material-profile.mjs 为 Hair_01 开启 map.anisotropy = 16 并将 lphaTest / uniforms.alphaTest.value 调为  .03，补充单测断言并重建 web-dist。
- ✅ [2026-12-14] 修复西施原皮头发 MMDToonMaterial 的 lphaTest 未生效导致前层发片透明区写深度裁掉后层头发及半透明问题：display-pmx-material-profile.mjs 同时写入 material.alphaTest = 0.1 与 material.uniforms.alphaTest.value = 0.1 并关闭 lphaToCoverage；补充 	ests/mmd-pmx-material-profile.test.js 断言，已重建 web-dist。
- ✅ [2026-12-14] 修复独立测试页选择 WASM SIMD（高速 PGS） 报错 llocVector3 并将默认物理求解器改为 wasm-pgs：web-motion-switch.mjs 的 clearPmxPhysicsMotion 为 wasm-pgs 走 esetMotion() 不再访问不存在的 physics.manager；web-production-test-extras.js、web-physics-solver.js 与 web-panel-groups.js 将默认求解器与回退值由 mmo 改为 wasm-pgs 且保留 Hz 纠错基准显示。新增单测 	ests/mmd-ar-wasm-pgs-motion-switch.test.js，已重建 web-dist。
- ✅ [2026-12-14] 修复页面地址无结尾斜杠时 WASM PGS 内核 404、物理未运行：mmd-wasm-pgs-physics.mjs 的 wasm 地址改为相对模块 `import.meta.url` 解析；web-dist 中该文件 HTTP 200 已核对。
- ✅ [2026-12-14] 还原西施原皮头发不透明与眼睛高光（按 Blender 材质：头发 HASHED、眼球 Roughness 0/Emission）：export-xishi-origin-pmx.py 头发保留原始发丝 Alpha、眼球追加 EMIT 烘焙并生成 `xishi_eye_sphere.png` 加法 sphere 高光、新增 `MATERIAL_PROFILES` 查表写出 specular/power/sphere；运行时新增 `display-pmx-material-profile.mjs`（头发 alphaTest=0.01 + depthWrite + 非透明）并由 `display-pmx-lighting-mode.mjs` 调用，`build.js` 加入复制列表。	ests/mmd-pmx-material-profile.test.js 1/1 通过，远端 Blender 4.3 重新导出 PMX 成功（12 材质/11 贴图）。未在真机或浏览器目视验收，未发布外网；Blender 参考图渲染为全白，未用于对比。
- ✅ [2026-12-07] 网页右侧的灯光、角色、动作、全身 IK 和定位面板在点击画面时保持打开。已在实际网页上逐个验证打开、点击画面和使用 Escape 关闭。
- ✅ [2026-12-07] 独立网页模型视口取消浏览器右键菜单，原有右键拖动平移继续可用。
- ✅ [2026-12-07] 将浏览器右键菜单拦截扩展到独立网页的覆盖层和背景。Linux 版 Edge 158 已验证画布及舞台外覆盖层的菜单取消、右键拖动和面板输入控件。
- ✅ [2026-12-08] 修复 MMD-AR WASM SIMD（高速 PGS）物理在角色快速旋转时穿模的问题：在内核中增加预测性接触（Speculative Contact）、Kinematic 碰撞体角速度与表面速度耦合、OBB Box 内部最近面法线、积分后硬位置推出（Post-Step Depenetration）并放宽速度/穿透截断；两端 JS 封装增加快速旋转自适应子步细分（单帧转角 > 8° 时按每子步 ≤ 8° 自动细分，上限 8 步），并重新编译测试端与正式端 SIMD/Scalar 双版 WASM。
  - 改动文件：`3rd/mmd-ar-test/wasm-pgs/ammo_pgs_simd.cpp`、`3rd/mmd-ar-test/wasm-pgs/build.sh`、`3rd/mmd-ar-test/wasm-pgs/test-fast-rotation.mjs`、`3rd/mmd-ar-test/web-dist/js/web-wasm-pgs-physics.mjs`、`3rd/mmd-ar-test/web-dist/js/vendor/wasm-pgs/ammo-pgs-{simd,scalar}.wasm`、`src/apps/web-mediacenter/ui/public/js/mmd-wasm-pgs-physics.mjs`、`src/apps/web-mediacenter/ui/public/js/vendor/wasm-pgs/ammo-pgs-{simd,scalar}.wasm`，新增 `3rd/mmd-ar-test/docs/design/mmd-wasm-pgs-physics.md` 与 `3rd/mmd-ar-test/docs/spec/mmd-wasm-pgs-physics.md`。
  - 验证结果：`node 3rd/mmd-ar-test/wasm-pgs/test-fast-rotation.mjs` 4 个 WASM 二进制（测试端/正式端 × SIMD/Scalar）全部通过，45°/帧超高速旋转 24 帧最大穿透 `0.0000`，OBB 内部法线与高速预测拦截均通过，`node --check` 语法校验通过。

### 顶点模式安全启动

- ✅ [2026-12-12] web-panel-groups.js、web-physics-solver.js、web-human-ik.mjs 在首载采用共享 URL 选项，build.js 与 web-production-test-extras.js 保留求解器选择并统一 PGS 模块指纹。
  - Chromium 预存 vertex-cloth 后验证 safe=1、physics=0、physics=wasm&ik=0 和 safePhysics=1。安全模式模型就绪后物理未运行，IK 加载被拦截，保留原偏好。独立网页脚本在临时目录生成并通过语法检查，复用已构建的 Blender 模块。测试服务器提示 AR 定位图不可用，未验证定位。

### 独立页共用人体物理和内置动作

- ✅ [2026-12-12] web-human-build.js 和 web-shared-ik-build.js 按依赖复制正式动作、混合器、人体内核和 WASM。web-human-interface.mjs、web-human-model.mjs 和 web-human-ik.mjs 保留图片姿态及本地动作优先级，内置动作按需启用全身 IK。web-human-ik-ui.mjs 和 web-human-ik-mode.mjs 支持切换 WASM SIMD 与 Ammo。
  - web-mpl-ui.mjs、web-reply-ui.mjs 按实际格式预览及下载。独立页真实浏览器检查 28 个动作、点击挥手、比心、庆祝、脚部支撑、暂停、取消和双后端切换。比心、猫爪、猫咪撒娇、晚安、开心和赞同的自动动作与编辑器计划逐帧一致。
  - test:mmd-production:independent 独立运行通过。临时目录重新生成页面脚本并复用本机模型与 Blender 模块，mmd-builtin-ik-browser.test.js 的真实面板和依赖指纹两项通过。未做手机测帧或 APK 发布。

### 全身 IK 仅使用 WASM SIMD

- ✅ [2026-12-12] 独立网页全身 IK 固定使用共享 WASM SIMD，保留图片姿态与 28 个内置动作。
  - 更新 web-human-ik*.mjs、web-human-interface.mjs、web-human-build.js 和 web-shared-ik-build.js，移除人体旧驱动及后端选择。真实米娅动作和共享模块指纹校验 2 项通过。
  - 动作和交互等回归 48 项通过。两份旧版拖动和图片浏览器用例已更新并通过语法检查，未完整运行。牵引与固定分别验收，脚踝 On 稳态误差约 20.17 毫米，Hold 小于 20 毫米。速度检查改用连续帧可见质心和朝向，保留末段稳定性与释放检查。

### 通用 MD 布料与分层材质/液体设计

- ✅ [2026-12-14] 支持左右脚独立混搭不同材质与款式（含独立力学、毛绒、花纹投影与音色及本地持久化），同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - `md-siwa-hosiery.mjs`：`setMechanicsProfile(profile, side)` 升级为按 `left`/`right`/`both` 独立更新对应腿边柔度、最大拉距上限、回弹速率与抗撕裂韧性；
  - `md-cloth-ui.mjs`：新增「材质/款式目标（双脚同步 / 仅左脚 / 仅右脚）」切换与 `legPrefs: { left, right }` `localStorage` 持久化，切换单脚自动回显该脚外观并独立应用材质 ID、16 款款式、染色、丹数、哑光、光泽、毛绒档位/长度与摩擦音色；
  - 回归测试 **6/6 通过**，公网 SHA-256 全量校验一致。
- ✅ [2026-12-14] 实现材质与条纹/花纹差异化拉扯力学与视觉响应，同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - `md-material-layers.mjs`：为 8 槽内置材质补充专属 `mechanics`（黑丝/乳胶高弹快回弹、棉布/毛线/毛绒厚实低弹高韧、皮革极硬挺难拉动难撕破）及 `resolveClothMechanics(materialId, patternKind)`（竖条纹经向加硬 `0.55×`/纬向易撑开 `1.35×`，渔网对角剪切柔度 `1.6–1.75×`）；着色器联动 `vStretch` 呈现条纹缝隙撑透与浮雕拉平、皮革/乳胶绷紧高光增强、毛绒受拉稀疏倒伏；
  - `md-siwa-hosiery.mjs` 新增 `setMechanicsProfile` 动态调制经纬/剪切/弯曲边柔度、`maxPull` 与回弹速率，`md-cloth-ui.mjs` 实时同步材质与花纹韧性及摩擦音色（`nylon`/`cotton`/`heavy`）；
  - 回归测试 **5/5 通过**，公网 SHA-256 全量校验一致。
- ✅ [2026-12-14] 丝袜与毛绒接入灯光面板双边缘光、补齐条纹/花纹/卷边法线扰动及花纹镂空投射阴影，同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - `md-material-layers.mjs`：主 PBR 材质与毛绒外壳共享 `pmxRimColor1/2`、`pmxRimIntensity1/2`、`pmxRimDirection1/2`（自动响应灯光面板两盏边缘光并在 `syncSceneLighting` 首帧从宿主 PMX 同步）；光照前对 `uPatternMap` 做 UV 中心差分并叠加袜口滚边/150 针罗纹/卷边横褶解析导数扰动法线 `N`；
  - 新增 `createFabricDepthMaterial`（共享花纹/破洞/卷边 uniform + 4×4 Bayer 有序抖动 `packDepthToRGBA`），`md-cloth-solver.mjs` 为丝袜主网格开启 `castShadow = true` 并挂载 `customDepthMaterial`，实现竖条纹、渔网、蕾丝、破洞与卷边横条的真实阴影投射；
  - 回归测试 **9/9 通过**，公网 SHA-256 全量校验一致。
- ✅ [2026-12-14] 修复 HIE 生理层拉扯反射未生效、升级卷边 1:1 跟随当前视角鼠标位置并补齐原 `siwa` 袜口罗口横条与卷边横褶效果，同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - 修复 `md-cloth-ui.mjs` 宿主入口大小写（`window.DisplayMmd`）与 `web-human-physiology.mjs` / `web-human-interface.mjs` 腿骨在 `onHumanAfterIK` 阶段叠加（`applyPullReflexAfterIK` + `before()` 逐帧无损 `restoreAfterIK`），彻底避免腿部骨骼反射被 PMX `CCDIKSolver` 覆写；
  - `md-siwa-hosiery.mjs` 新增 `getLegSpineLocal(legSide)`、`md-hosiery-extras.mjs` 新增 `projectScreenPointToPolylineRatio`，将 3D 未卷起腿中轴投影至当前相机屏幕折线实现鼠标 1:1 跟手卷边；
  - `md-material-layers.mjs` 新增 `uCuffV`/`uRolled` per-leg uniform，完整移植原 `siwa` 未卷起双道罗口滚边横条与卷起后高频横向卷褶条纹及堆叠不透增厚；
  - 回归测试 **9/9 通过**，公网 SHA-256 全量校验一致。
- ✅ [2026-12-14] 接入骨骼关节肌肉衰减、上移对齐袜口压痕并经 `HumanInterfaceElement` 生理层实现原 `siwa` 骨骼拉扯反射，同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - `md-hosiery-extras.mjs`：基于 `mesh.skeleton.bones`（左右大腿/膝盖/脚踝骨骼坐标）与 `skinIndex`/`skinWeight` 混合权重预计算每顶点 `jointSoftness[i]`，膝盖/脚踝关节处衰减至 `0.18×`；袜口压痕峰值上移精准对齐 `targetY`（带宽 `0.011 H`、上方微鼓 `0.08`、默认 `25%`），松手回弹振幅收敛至 `0.0042 H`；
  - `web-human-physiology.mjs` & `web-human-interface.mjs`：在生理层新增 `setPullReflex` / `clearPullReflex`，以原 `siwa` 临界阻尼弹簧（`ω=18/8.7`）与撕裂脉冲输出腿/膝/踝/上半身骨骼增量贡献，由 `web-human-mixer.mjs` 统一混合并逐帧无损 `restore()`；
  - `md-cloth-ui.mjs`：通过 `window.displayMmd.getHumanInterface().physiology` 驱动拉扯反射并新增「骨骼拉扯反射」持久化开关；单测 **5/5 通过**，公网 SHA-256 全量校验一致。
- ✅ [2026-12-14] 修复毛绒方向歪斜并将丝袜交互音效替换为原 `siwa` 工程本地 WAV 真实采样，同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - 修复 `md-siwa-hosiery.mjs` 腿部正交切面基叉乘方向（`fx = rx × axis`），恢复标准右手系与朝外三角面绕序（顶点法线由反向 `-0.9996` 修复为严格朝外），并在 `md-material-layers.mjs` 的 `FUR_SHELL_VERTEX_SHADER` 中对法线显式归一化、按世界垂直方向施加 `h²` 重力垂坠，彻底消除毛绒凹陷与歪斜；
  - 将原 `siwa` 工程 5 组 24 kHz 16-bit 单声道真实采样预置为本地 WAV（`3rd/mmd-ar-test/md-cloth/audio/{nylon,cotton,heavy,rip,snap}.wav`，共 216 KB），重写 `md-cloth-audio.mjs` 完整还原 3-take 随机防重复、`lowpass` 滤波与摩擦/撕裂/弹回包络，并在 `md-cloth-ui.mjs` 按材质自动区分 `cotton`/`nylon`；
  - `tests/mmd-ar-md-siwa-hosiery.test.js` 新增朝外法线回归断言，回归测试 **10/10 通过**，公网 SHA-256 全量校验一致。
- ✅ [2026-12-14] 新增 MD 布料与表面液体 WASM SIMD / Scalar 双版本加速内核与实时丝袜运算耗时面板，并同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - 新增 `3rd/mmd-ar-test/md-cloth/wasm/md_cloth_simd.cpp`、`build.sh`（零 libc 依赖编译生成 `md-cloth-simd.wasm` 6.6 KB 与 `md-cloth-scalar.wasm` 4.1 KB）与 `md-cloth-wasm.mjs`；
  - 接入 `md-surface-flow.mjs`（96×144 液体三通道步进 + 蒸发 + RGBA 打包批量 SIMD 化，稳态 **3.8×** 提速，60 帧耗时 305 ms → 80 ms）、`md-siwa-hosiery.mjs`（Rest Surface 蒙皮同步与局部 XPBD 边约束）与 `md-cloth-solver.mjs`（通用 MD XPBD 约束组）；
  - `md-cloth-ui.mjs` 新增「物理加速后端」实时切换（`auto` / `wasm-simd` / `wasm-scalar` / `js-cpu`）并持久化，以及每 250ms 刷新的实时丝袜分段耗时栏（总计均值/峰值 + 物理/液体/碰撞/同步，面板隐藏时零 DOM 写入）；`build.js` 打包过滤 `.cpp`/`.sh` 仅输出 `.wasm`；
  - 新增 `tests/mmd-ar-md-cloth-wasm.test.js`，全套 MD 布料回归 **17/17 通过**（数值误差 `< 1e-4`，液体质量守恒误差 `< 0.5%`）；公网 5 个核心文件 SHA-256 全量校验一致。
- ✅ [2026-12-14] 收敛卷边穿脱顶部弧度斜率：`md-hosiery-extras.mjs` 将 `waveAmp` 上限降至 `0.026 × rows`、自然弧度与手推下压系数分别收敛至 `0.38 / 0.22 / 0.45`（总落差柔和控制在 `2.5%–3.5%` 腿长）；单测 5/5 通过，重建并同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/` 校验一致。
- ✅ [2026-12-14] 修正 2D MD 板片左右视觉顺序并将卷边穿脱升级为跟随腿部经纬走向，同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - `md-pattern-viewer.mjs`：左侧显示角色右脚板片、右侧显示角色左脚板片，与 3D 视口正面视角完全一致，且卷边黄虚线改为跟随每列实际经纬高度的自然曲线；
  - `md-siwa-hosiery.mjs` & `md-hosiery-extras.mjs`：环向投射改用垂直于每段腿骨切线的正交平面（纬线垂直腿轴、经线顺腿长走向），卷边升级为逐列连续浮点行（叠加腿部经纬弧度与手推方位角 `dragU` 下压斜率），彻底消除水平一刀切；单测 6/6 通过并校验公网 SHA-256 一致。
- ✅ [2026-12-14] 补齐原 `siwa` 丝袜体验全部剩余细节（WebAudio 交互音效与震动 + 破洞边缘二次撕裂与单步撤销 + 喷射水柱粒子与湿润拉丝液桥 + 连裤袜腰臀段），并同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - 新增 `3rd/mmd-ar-test/md-cloth/md-cloth-audio.mjs`（零外链 WebAudio 合成拉扯摩擦、撕裂与松手弹回音效 + 触觉震动，默认开启并持久化）、`3rd/mmd-ar-test/md-cloth/md-liquid-particles.mjs`（空中喷射水柱/水花粒子束 `InstancedMesh` + 湿润丝袜拉扯液丝桥 `LineSegments`）；
  - 更新 `md-hosiery-extras.mjs`（`sampleEdgeStress` 破洞边缘应力降阈值、`undoLastTear` 10 步撤销栈）、`md-pattern-editor.mjs` & `md-siwa-hosiery.mjs`（新增 `pantyhose` 连裤袜腰臀段 `waist` 独立 part）、`md-cloth-ui.mjs`、`docs/spec/mmd-ar-md-cloth.md` 与 `tests/mmd-ar-md-hosiery-extras.test.js`。
  - 验证结果：全量单测 14/14 通过，`npm run build:web:mmd-ar-test` 通过，公网核心文件 HTTP 200 且 SHA-256 全部一致。
- ✅ [2026-12-14] 优化丝袜拉扯手感与新增人物腿部软肉松手回弹，同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`：
  - **大拉扯防抖**：`md-siwa-hosiery.mjs` 拉扯按住期间改为纯准静态松弛（`decay = 0`、6 轮迭代），扩大补丁半径至 `0.18 H` 并对抓取目标施加 `0.165 H` 物理拉距上限，彻底消除大距离拉扯抖动；
  - **更贴皮肤与细卷边**：默认贴肤法向间隙 `layerGapRatio` 降至 `0.00045`（约 1/3 原间隙）；`md-hosiery-extras.mjs` 卷边环半径压缩至 `0.0018 + 0.0058√s`（上限 `0.0078 H`，缩减为约 38%）；
  - **腿部软肉回弹**：`createCuffSkinIndentController` 新增欠阻尼二阶弹簧脉冲 `triggerBounce()` 与 `step(dt)`，拉扯丝袜松手或拉破弹回瞬间在对应腿部触发柔和压陷→弹起→归零回弹，脱下/结束时 100% 无损还原顶点。
  - 验证结果：全量单测 13/13 通过（含超大幅度拉扯防抖、细卷边上限与软肉回弹无损归位），`npm run build:web:mmd-ar-test` 通过，公网核心文件 HTTP 200 且 SHA-256 全部一致。
- ✅ [2026-12-14] 新增「2D MD 板片展开图」实时查看面板（`md-pattern-viewer.mjs`）：基于真实量体网格提取左/右脚曲线裁片轮廓，彩色标注袜口松紧边、脚底锚定边与左右闭环缝合边，实时叠加各脚卷边高度线、破洞抽丝与液体湿润分布，并支持一键导出 2D 板片 PNG 模板；单测 4/4 通过，重建并同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/` 校验一致。
- ✅ [2026-12-14] 升级撕裂破碎为原 `siwa` 高精三通道 Canvas 撕裂图章（512×768 `darken` 叠印、12–22 条纵向脱针阶梯、跨轨残存纬丝、110 边形锯齿破口、洞内悬垂断丝与同经线双破口连通抽丝），新增拖动捏合手势浮标与实时力度条（`>= 72%` 橙红警示，卷边模式自动显示单脚卷边进度），并将默认丝袜配置设为「毛绒（ID=5）+ 短绒 + 长度 10%」，同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`。
  - 改动文件：`3rd/mmd-ar-test/md-cloth/md-hosiery-extras.mjs`、`md-material-layers.mjs`、`md-cloth-ui.mjs`、`docs/spec/mmd-ar-md-cloth.md`、`tests/mmd-ar-md-hosiery-extras.test.js`。
  - 验证结果：全量单测 13/13 通过，`npm run build:web:mmd-ar-test` 通过，公网核心文件 HTTP 200 且 SHA-256 全部一致。
- ✅ [2026-12-14] 新增丝袜选项 `localStorage` 本地持久化（`aasc.mmdArTest.mdClothPrefs.v1`）：自动记忆并恢复上次的穿戴状态、袜口高度、网格精度、16 款款式、材质 ID、分区贴图、染色/丹数/哑光/拉伸/光泽/阴影、毛绒档位与长度、韧性/手势及全部液体参数，并新增「恢复默认选项」按钮；单测 4/4 通过，重建并同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/` 校验一致。
- ✅ [2026-12-14] 实现原 `siwa` 风格「智能拖动（卷边穿脱 / 拉扯 / 拉破合一）」、左右脚 100% 独立运算与拖动零抖动修复，并同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`。
  - 改动文件：`3rd/mmd-ar-test/md-cloth/md-siwa-hosiery.mjs`、`md-hosiery-extras.mjs`、`md-cloth-solver.mjs`、`md-cloth-ui.mjs`、`docs/spec/mmd-ar-md-cloth.md`、`tests/mmd-ar-md-hosiery-extras.test.js`。
  - 核心改进：拉扯期间启用过阻尼协同求解 + 抓取目标低通平滑 + 运动学锚定 + 连续边缘 `invMass` 与碰撞推出速度同步，消除拖动高频抖动；左右脚独立实例化渲染网格、`damageMap`、`liquidSolver` 与 3D 液滴，彻底消除破洞/液体跨脚镜像；面板默认切为「智能拖动（袜口纵拖单脚卷边、袜身拉扯、超韧性自动撕裂破洞）」并新增丝袜韧性滑块。
  - 验证结果：全量单测通过（含 Miya 持续拉扯稳态防抖 `<= 0.05% H` 与右脚零位移隔离回归），`npm run build:web:mmd-ar-test` 构建通过，公网核心文件 HTTP 200 且 SHA-256 全部一致。
- ✅ [2026-12-14] 对齐 `fabric-tear.vercel.app` 液体流速与接触线表面张力滞留：`md-surface-flow.mjs` 下调基准流速（`water: 7.5` / `slime: 1.8` / `foam: 0.55`），引入 `viscosity^0.7 * (0.7 + 0.3 * tension)` 流阻与接触线滞留阈值（薄液膜挂壁不下滑）并放缓默认蒸发；单测 4/4 通过，重建并同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/` 校验一致。
- ✅ [2026-12-14] 参考 `fabric-tear.vercel.app` 全面升级丝袜液体系统：新增 3D 立体鼓起液膜壳层（`createLiquidFilmMaterial`，按液膜厚度法线外扩 + 弯月面梯度法线 + 双世界空间柔和面光源 + 破洞自动 `discard` + 原生软阴影）、48 颗 `InstancedMesh` 3D 自由坠落液滴，以及完整物理参数与 6 套液体预设（清水/牛奶/柔滑乳液/蜂蜜/透明黏液/沐浴泡沫、颜色/不透明度/水量/半径/黏度/表面张力/浸透/干燥/保持湿润），同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`。
  - 改动文件：`3rd/mmd-ar-test/md-cloth/md-surface-flow.mjs`、`md-material-layers.mjs`、`md-cloth-solver.mjs`、`md-cloth-ui.mjs`、`docs/design/mmd-ar-md-cloth.md`、`docs/spec/mmd-ar-md-cloth.md`、`tests/mmd-ar-md-surface-flow.test.js`。
  - 验证结果：单测 11/11 通过，`npm run build:web:mmd-ar-test` 通过，公网核心文件 HTTP 200 且 SHA-256 全部一致。
- ✅ [2026-12-14] 完成 Phase 5：将原 `subproject/siwa` 剩余全部丝袜能力合入 `3rd/mmd-ar-test/md-cloth/`（16 款原 `siwa` 丝袜款式与 5 套程序化花纹 + `96×144` 四储层表面液体与湿透水膜/泡沫/黏液光学 + 油亮光泽 + 默认丝袜阴影强度 `150%`），同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`。
  - 新增 `3rd/mmd-ar-test/md-cloth/md-hosiery-styles.mjs`、`3rd/mmd-ar-test/md-cloth/md-surface-flow.mjs`、`tests/mmd-ar-md-surface-flow.test.js`、`3rd/mmd-ar-test/docs/task/20261214_MMDAR通用MD布料Phase5合入原Siwa丝袜花纹与液体.md`，更新 `md-material-layers.mjs`、`md-cloth-ui.mjs`、`docs/design/mmd-ar-md-cloth.md`、`docs/spec/mmd-ar-md-cloth.md`、`docs/todo.md`。
  - 验证结果：全量 MD 布料单测 18/18 通过（16 款预设与花纹缓存、液体质量守恒残差 `<= 0.5%`、重力下滑与反转、泡沫/清水黏度差异、默认 `uShadowStrength=1.5`），`npm run build:web:mmd-ar-test` 通过，公网核心文件 HTTP 200 且 SHA-256 全部一致。
- ✅ [2026-12-14] 完成 MMD-AR 通用 MD 布料 Phase 4A（丝袜渐进卷边穿脱 + 袜口勒肉压痕 + 勾丝撕裂破洞 + 阴影强度控制）并发布外网 `https://c.aasc.us/mnt/mmd-ar/`。
  - 新增 `3rd/mmd-ar-test/md-cloth/md-hosiery-extras.mjs`、`tests/mmd-ar-md-hosiery-extras.test.js`、`3rd/mmd-ar-test/docs/task/20261214_MMDAR通用MD布料Phase4A丝袜卷边压痕撕裂.md`，更新 `md-siwa-hosiery.mjs`、`md-material-layers.mjs`、`md-cloth-solver.mjs`、`md-cloth-ui.mjs`、`docs/design/mmd-ar-md-cloth.md`、`docs/spec/mmd-ar-md-cloth.md`、`docs/todo.md`。
  - 验证结果：全量 MD 布料单测 15/15 通过（含 Miya 实模卷边单调增厚、皮肤压痕 `restore()` 逐顶点零误差还原、破洞抽丝写入/修复及 `uShadowStrength` 共享），`npm run build:web:mmd-ar-test` 构建通过，公网 6/6 核心文件 HTTP 200 且 SHA-256 一致。
- ✅ [2026-12-14] 毛绒外扩默认档位调整为短绒（`short`），长度倍率下限放宽至 `10%`（范围 `10%–200%`）：更新 `md-material-layers.mjs`、`md-cloth-solver.mjs`、`md-cloth-ui.mjs`、`docs/spec/mmd-ar-md-cloth.md` 与 `tests/mmd-ar-md-cloth-pbr.test.js`，单测 4/4 通过，重建并同步发布外网校验一致。
- ✅ [2026-12-14] 为 MD 丝袜与多 Pass 毛绒接入 Three.js 原生 ShadowMap 软阴影接收，并将毛绒壳层翻倍至 16/24/32 层（短/中/长绒）与掠射角抗分层填缝，同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`。
  - 改动文件：`3rd/mmd-ar-test/md-cloth/md-material-layers.mjs`、`md-cloth-solver.mjs`、`docs/design/mmd-ar-md-cloth.md`、`docs/spec/mmd-ar-md-cloth.md`、`tests/mmd-ar-md-cloth-pbr.test.js`。
  - 验证结果：主材质与毛绒壳层均开启 `lights: true` + `#include <shadowmap_vertex>` + `getShadow()` 衰减主/补直接光并开启 `receiveShadow = true`，单测 5/5 通过，`npm run build:web:mmd-ar-test` 通过并校验公网 SHA-256 一致。
- ✅ [2026-12-14] 调粗多 Pass 毛绒（Shell Fur）根部半径与收尖曲线：`md-material-layers.mjs` 提升短/中/长绒 `thickness`（`0.92/0.84/0.76`）与根部半径倍率（`0.72`），收尖曲线改为 `pow(normH, 1.35)`、收敛晶格偏移至 `0.26` 并增强边缘扎实度；单测 4/4 通过，重建并同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/` 校验通过。
- ✅ [2026-12-14] 优化毛绒材质渲染为多 Pass 顶点外扩（Shell Fur），自适应短绒（8 层珊瑚绒）/ 中绒（12 层羊羔绒）/ 长绒（16 层长毛绒），并修复西施原皮头发、眼球与泪膜材质渲染，同步发布外网 `https://c.aasc.us/mnt/mmd-ar/`。
  - 毛绒外扩：更新 `3rd/mmd-ar-test/md-cloth/md-material-layers.mjs`、`md-cloth-solver.mjs`、`md-cloth-ui.mjs`、`docs/design/mmd-ar-md-cloth.md`、`docs/spec/mmd-ar-md-cloth.md` 与 `tests/mmd-ar-md-cloth-pbr.test.js`；壳层共享动态 `BufferGeometry` 与主材质颜色/ID 贴图/灯光 uniform，支持法线外扩 + `h²` 重力垂坠、ID=5 区域过滤及「毛绒袜口 + 20D 薄丝袜身」内置分区，非毛绒材质零额外 draw call。
  - 西施材质修复：更新 `3rd/mmd-ar-test/export-xishi-origin-pmx.py`，对 `眼球` 多层节点树执行 Blender Cycles `DIFFUSE(COLOR)` 烘焙输出 `xishi_eye_baked.png`，对 `Hair_01` 合成黑发色 + 原始发丝透明贴图 `xishi_hair_albedo_alpha.png`，将 `Eyeline` 设为低透明水膜（`alpha=0.08`）并将透明材质排至 PMX 末尾。
  - 验证结果：全量单测 20/20 通过，`npm run build:web:mmd-ar-test` 构建通过，公网 `https://c.aasc.us/mnt/mmd-ar/` 8/8 核心文件 HTTP 200 且 SHA-256 匹配。
- ✅ [2026-12-14] 接入「西施原皮」PMX 角色（由 `/mnt/mmd/blender/西施原皮.blend` 经 `/usr/bin/blender-4.3` 后台只读导出为标准 PMX 2.0，合并 4 套 UE 骨架 861 根骨骼并映射为 MMD 标准骨骼名，导出 10 张 PNG 贴图），加入默认角色列表（`xishi-origin-default`，支持 `?character=xishi-origin`、VMD 动作、WASM 全身 IK 与 MD 丝袜/PBR），同步发布至外网 `https://c.aasc.us/mnt/mmd-ar/`。
  - 新增 `3rd/mmd-ar-test/export-xishi-origin-pmx.py`，更新 `3rd/mmd-ar-test/web-characters-build.js`、`3rd/mmd-ar-test/web-character-panel.mjs`；模型与贴图位于 `3rd/mmd-ar-test/output/xishi-origin/`（不提交 Git）。
  - 验证结果：西施原皮 PMX（`102,789` 顶点 / `132,361` 面 / `861` 骨骼）通用身体分区全命中（`chest=6693, torso=3817, pelvis=5135, leg-l=3853, leg-r=3853`），5,184 面 MD 过膝袜 `p95Pen=0`；`tests/mmd-ar-web-characters-build.test.js` 7/7 通过；独立网页构建与公网 HTTPS 校验全部通过。
- ✅ [2026-12-14] 完成 MMD-AR 通用 MD 布料 Phase 2（透视分层 PBR + 内置 8 槽材质表 + Material ID 贴图查表）并发布外网：新增 `md-material-layers.mjs`，内置 ID `0–7` 材质调色板（黑丝 20D / 白色尼龙 64D / 丝绸 / 棉布 / 毛线 / 毛绒 / 皮革 / 乳胶），支持 `uMaterialIdMap`（`NearestFilter` 逐像素切换材质 ID、局部丹数与织纹遮罩）、内置 2 套分区样例与本地 PNG 导入、丹数透肤、掠射角 Fresnel 加深、各向异性 GGX、Charlie Sheen、拉伸变透、哑光度、100% 不透锁定及场景主/补/环境光自动追踪。
  - 新增 `3rd/mmd-ar-test/md-cloth/md-material-layers.mjs`、`tests/mmd-ar-md-cloth-pbr.test.js`、`3rd/mmd-ar-test/docs/task/20261214_MMDAR通用MD布料Phase2透视分层PBR.md`，更新 `md-cloth-solver.mjs`、`md-cloth-ui.mjs`、`docs/design/mmd-ar-md-cloth.md`、`docs/spec/mmd-ar-md-cloth.md`、`docs/todo.md`。
  - 验证结果：全量 MD 布料单测 12/12 通过，`npm run build:web:mmd-ar-test` 通过，公网 `https://c.aasc.us/mnt/mmd-ar/` 4/4 核心文件 HTTP 200 且 SHA-256 匹配。
- ✅ [2026-12-13] 修复两只脚丝袜在大腿/小腿内侧互相相连的问题：`md-siwa-hosiery.mjs` 投射构建 `Rest Surface` 时改为按左右腿专属三角面集隔离查询（`leg-l` 仅匹配左腿、`leg-r` 仅匹配右腿）并限制内侧探测点不越过两腿中线 `midX`；补充跨腿隔离回归单测通过并同步发布外网。
- ✅ [2026-12-13] 新增贴身丝袜 `siwa` 特化计算引擎 `md-siwa-hosiery.mjs` 并接入「MD布料」面板：复用原 `siwa` 的随骨骼运动 `Rest Surface`（运行时从 `BodyCollider` `space: 'local'` 投射平滑生成无缝环形高密丝袜，支持低 2,304 / 中 5,184 / 高 12,544 面）+ `FabricDynamics` 局部抓取补丁 XPBD（经纬/对角/跨针弯曲 + 抓取点体表钳位 + 外法向单侧推出 + 自动休眠）。
  - 新增 `3rd/mmd-ar-test/md-cloth/md-siwa-hosiery.mjs`、`tests/mmd-ar-md-siwa-hosiery.test.js`，更新 `md-cloth-ui.mjs`、`docs/design/mmd-ar-md-cloth.md`、`docs/todo.md`。
  - 验证结果：全量单测 9/9 通过（Miya 与雪初音 5,184 面静止耗时 `0.29 ms/帧` 且位移严格 `0.00000`、外拉回弹归零 `0.00000`、向腿内强行拖动 `p95Pen=0.00000`），重建独立网页并发布外网校验通过。
- ✅ [2026-12-13] 修复旋转镜头（旋转 `currentRotationPivot`）引起丝袜变形并提升丝袜网格精度：`md-body-collider.mjs` 新增 `space: 'local'` 模式对齐 `SkinnedMesh.applyBoneTransform`，`md-cloth-ui.mjs` 切换至角色局部空间求解并直接挂载到 `mesh` 下，旋转镜头时丝袜局部坐标变化严格为 `0`；参考原 `siwa` 工程增加三档网格精度（低 `2,304` 面 / 中 `5,184` 面默认 / 高 `12,544` 面）。
  - 改动 `3rd/mmd-ar-test/md-cloth/{md-body-collider,md-cloth-ui}.mjs` 与 `tests/mmd-ar-md-cloth-solver.test.js`（新增旋转根节点 90° 零偏移回归测试），全量单测 8/8 通过，重建并同步外网校验通过。
- ✅ [2026-12-13] 根治丝袜抖动与拖动穿模问题：`md-body-collider.mjs` 剔除左右腿分区中法线指向腿轴内部的内翻面（描边/双面内衬）；`md-cloth-solver.mjs` 改用纯外法向增量推出（不再把三角面边缘顶点横向瞬移到 `closestPoint` 引发拉锯振荡）、接触状态剔除法向反弹速度并增加贴肤切向摩擦与静止低速死区，同时对抓取目标做全局 BVH 碰撞钳位、抓取顶点逐轮即时推出。
  - 验证结果：`tests/mmd-ar-md-cloth-collider.test.js` + `tests/mmd-ar-md-cloth-solver.test.js` 7/7 全部通过（含静止抖动 `maxCalmDisp <= 0.05% H` 与向腿内强行拖动不穿模对抗回归），已同步发布至外网并校验 HTTP 200 与 SHA-256 一致。
- ✅ [2026-12-13] 修复旋转角色时体表分区诊断层与过膝袜发生双重旋转偏移的问题：`md-cloth-adapter.mjs` 的 `getBindMatrix()` 严格返回 `mesh.bindMatrix`，不再用旋转后的 `mesh.matrixWorld` 覆盖，与 Three.js r160 `SkinnedMesh.applyBoneTransform` 保持一致；补充旋转 `matrixWorld` 回归单测并同步发布至外网。
- ✅ [2026-12-13] 修复体表分区诊断层与过膝袜和角色显示位置错位的问题：`md-cloth-adapter.mjs` 暴露 `getBindMatrix()` 与世界空间身高估算，`md-body-collider.mjs` 蒙皮公式补齐 `bindMatrix` 前置变换与 Three.js `SkinnedMesh` 逐像素对齐，`md-cloth-ui.mjs` 将世界空间布料与诊断层直接挂载到 `scene`（避免重复乘 `currentRotationPivot` 变换）。
  - 改动 `3rd/mmd-ar-test/md-cloth/{md-cloth-adapter,md-body-collider,md-cloth-ui}.mjs` 与 `tests/mmd-ar-md-cloth-collider.test.js`（新增非单位 `bindMatrix` 缩放平移回归断言），重建并同步外网校验通过。
- ✅ [2026-12-13] 修复独立网页「MD布料」按需动态导入路径被 `webAssetText` 重复替换为 `../js/md-cloth/md-cloth-ui.mjs` 的问题：在 `3rd/mmd-ar-test/build.js` 改为 `/js/md-cloth/md-cloth-ui.mjs`，重建并重新发布 `index.html` 至 `https://c.aasc.us/mnt/mmd-ar/`。
- ✅ [2026-12-13] 增量发布 Phase 1 独立网页（含 `js/md-cloth/` 6 个模块与按需加载「MD布料」面板）至外网 `https://c.aasc.us/mnt/mmd-ar/`（同步时排除根 `.htaccess` 保持 Apache COOP/COEP 生效）。
  - 公网校验 6/6 通过（HTTP 200、大小与 SHA-256 全部与本地一致）：`index.html`（`180,244` B，`148def739767`）、`js/md-cloth/{md-cloth-ui,md-cloth-solver,md-pattern-editor,md-body-collider,md-cloth-adapter}.mjs`。
- ✅ [2026-12-13] 完成 MMD-AR 通用 MD 布料 Phase 1（过膝袜 MD 裁片闭环与按需加载面板）：新增 `md-pattern-editor.mjs`（自动量体、预张力裁片、图着色边分组、按弧长缝线配对、撤销/重做）、`md-cloth-solver.mjs`（JS 基准 XPBD、`fitMode: 'tight'` O(1) 局部三角面爬山碰撞、鞋内锚定、拉扯与松手回弹）及 `md-cloth-ui.mjs`（独立网页按需加载「MD布料」面板），并在 `build.js` 挂载按需动态导入入口。
  - 新增 `3rd/mmd-ar-test/md-cloth/{md-pattern-editor,md-cloth-solver,md-cloth-ui}.mjs`、`tests/mmd-ar-md-cloth-solver.test.js`、`3rd/mmd-ar-test/docs/task/20261213_MMDAR通用MD布料Phase1过膝袜闭环.md`，更新 `3rd/mmd-ar-test/build.js`、`docs/design/mmd-ar-md-cloth.md`、`docs/spec/mmd-ar-md-cloth.md`、`docs/todo.md`。
  - 验证结果：`node --check` 通过；`node --test tests/mmd-ar-md-cloth-solver.test.js` 2/2 通过，Miya 与雪初音自动过膝袜预热后 `p95Pen=0.00000`、`maxSeamGap=0.0000`、`localWalk=100.0%`，拉扯离肤与松手回弹均通过；`npm run build:web:mmd-ar-test` 通过。
- ✅ [2026-12-13] 发布独立 MMD-AR 网页（含米娅与雪初音默认角色、移除西施静态入口）至外网 `https://c.aasc.us/mnt/mmd-ar/`（远端 `/home/as/a/mmd-ar/`），未覆盖根 Apache COOP/COEP 配置（移除同步产生的根 `.htaccess`）。
  - 公网全量校验 9/9 通过（HTTP 200、字节大小与 SHA-256 全部与本地 `web-dist` 一致）：`index.html`（`179,296` B，`221226bd534e`，COOP=`same-origin` / COEP=`credentialless`）、`mmd-resources.json`（`589` B，`672d7457d6c9`）、`js/web-character-panel.mjs`、`js/display-mmd.js`、`js/display-pmx-runtime.js`、`mmd/snowmiku/snowmiku-8d02bcfa228c.pmx`（`3,511,407` B）及 3 张 `.tga` 贴图（`16,777,260` / `4,194,348` / `10,275,919` B）。
- ✅ [2026-12-13] 默认角色清单加入雪初音 PMX（`/mnt/mmd/pmx/雪初音-全-次标准-调整骨.pmx` 及 3 张 TGA 贴图，同时支持独立网页与测试 APK 构建），并移除西施静态 GLB 角色入口与打包产物；角色面板保留「米娅」与「雪初音」（均支持动作、IK 与布料物理）及 `?character=snowmiku` 参数。
  - 改动 `3rd/mmd-ar-test/web-characters-build.js`、`3rd/mmd-ar-test/web-character-panel.mjs`、`tests/mmd-ar-md-cloth-collider.test.js`，同步更新 `docs/design/mmd-ar-md-cloth.md`、`docs/todo.md` 与 `docs/task/20261213_MMDAR通用MD布料Phase0体表代理.md`。
  - 验证结果：`tests/mmd-ar-web-characters-build.test.js` 7/7 通过、`tests/mmd-ar-md-cloth-collider.test.js` 3/3 通过（Miya 与雪初音通用身体分区全命中）、`npm run build:web:mmd-ar-test` 通过。
- ✅ [2026-12-13] 完成 MMD-AR 通用 MD 布料 Phase 0（宿主桥接、后端检测与通用体表碰撞代理）：新增纯 ESM 模块 `md-cloth-adapter.mjs`、`md-body-collider.mjs`、`md-collider-debug.mjs`，支持 `webgpu`/`wasm-simd`/`js-cpu` 能力探测、通用身体分区（`chest`/`torso`/`pelvis`/`leg-l`/`leg-r`/`in-shoe`/`hidden-garment`）、扁平 escape-index 线性 BVH 及面向 `fitMode: 'tight'` 的 `O(1)` 局部三角面爬山快路径。
  - 新增 `3rd/mmd-ar-test/md-cloth/md-cloth-adapter.mjs`、`3rd/mmd-ar-test/md-cloth/md-body-collider.mjs`、`3rd/mmd-ar-test/md-cloth/md-collider-debug.mjs`、`3rd/mmd-ar-test/docs/task/20261213_MMDAR通用MD布料Phase0体表代理.md`、`tests/mmd-ar-md-cloth-collider.test.js`，同步更新 `docs/design/mmd-ar-md-cloth.md`、`docs/spec/mmd-ar-md-cloth.md`、`docs/todo.md`。
  - 验证结果：`node --check` 全部通过；`node --test tests/mmd-ar-md-cloth-collider.test.js` 3/3 通过，本机 Miya（79,848 顶点 / 113,995 面）通用身体分区全部命中，400 次 BVH + 局部爬山混合查询耗时 85.6 ms，局部爬山命中率 95%（不接入 Rio 模型）。未修改 `build.js` 或正式端 `display.html`。
- ✅ [2026-12-13] 整理通用 MD 布料核心接入 `mmd-ar-test` 的架构设计与实现伪代码（v0.3），明确不搬运旧 `siwa` 静态页面与文本注入补丁，改以独立 ESM 模块接入；统一用 MD 裁片方式做丝袜（预张力筒片 + 袜口卷边/压痕轻量增强）并将 Miya 丝袜（含 PBR 质感）提前至 Phase 1–2，求解器采用 WebGPU Compute 优先加速（整帧合批 + 双缓冲异步回读，自动回退 WASM SIMD / JS CPU），并补充 `fitMode: 'tight'` 贴身特化加速路径（O(1) 局部三角面爬山、活跃区 ROI、按需自碰撞剔除、跳过弯曲约束与骨骼矩阵直传）。
  - 新增并更新 `3rd/mmd-ar-test/docs/design/mmd-ar-md-cloth.md`、`3rd/mmd-ar-test/docs/spec/mmd-ar-md-cloth.md`，同步更新 `docs/design.md`、`docs/spec.md` 与 `docs/todo.md`。仅文档设计，未修改运行代码。

### 通用 MD 布料

- ✅ [2026-12-13] 修复通用身体分区诊断随 PMX 平移、旋转、缩放和动画产生的偏移。保留原始绑定矩阵，按角色实际尺度量体，在主相机绘制前同步形变与碰撞体。
  - 更新 `md-cloth/md-cloth-adapter.mjs`、`md-body-collider.mjs`、`md-cloth-ui.mjs` 和 `tests/mmd-ar-md-cloth-collider.test.js`。独立网页构建成功，碰撞与诊断测试 5/5 通过，Miya 和雪初音浏览器采样最大误差均低于 0.001 像素。
  - 求解器测试 1/2 通过，Miya 拉扯距离不足在改动前后均可复现，见 `docs/task/20261213_MMDAR身体分区诊断对齐.md`。

### PMX 角色定位

- ✅ [2026-12-13] 修复独立网页复用旧脚底锚点脚本导致 `arFootAnchor.setHolographicOffset is not a function`，角色渲染中断的问题。
  - `build.js` 为锚点模块生成内容指纹并传递至入口。更新 `tests/mmd-ar-camera-motion.test.js`，全息相机及相机动作测试 8/8 通过，含网页 VMD 播放、AR 定位暂停与恢复。独立 Web 构建成功，Chromium 预置旧缓存后角色加载成功，未捕获脚本异常。详见 `docs/task/20261213_MMDAR脚底锚点缓存修复.md`。
