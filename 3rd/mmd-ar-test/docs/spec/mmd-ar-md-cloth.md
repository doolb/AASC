# MMD-AR 通用 MD 布料与分层材质/液体实现规范（伪代码）

参见设计文档 [mmd-ar-md-cloth.md](../design/mmd-ar-md-cloth.md)（v0.3）。本文定义模块接口、WebGPU Compute 调度、`fitMode: 'tight'` 贴身特化快路径、MD 丝袜裁片增强与模式隔离伪代码。下文区分当前体表实现与后续规划。

## 1. 宿主挂载与物理互斥

```text
function mountMdClothStudio(hostContext):
  // hostContext 由 mmd-ar-test 独立网页通过单一适配点传入，禁止文本注入
  校验 hostContext 提供 scene, camera(Perspective), renderer(WebGL2), getCurrentModel, inputRouter
  backend = detectClothBackend()  // 优先 'webgpu'（HTTPS/localhost + adapter），其次 'wasm-simd'，兜底 'js-cpu'
  初始化 bridge = createCharacterBridge(hostContext)
  初始化 studio = createStudioMode({ bridge, collider, solver(backend), materials, flow })

  onEnterStudioMode():
    释放宿主当前指针捕获与持续动作
    记录宿主原可见材质与物理后端状态
    若启用了 MD 服装对应的原 PMX 部件:
      隐藏对应原网格或停用其旧顶点布料组（保持躯干骨骼与非 MD 刚体正常）
    注册单一帧更新钩子到主渲染循环（不新建第二条 RAF）

  onExitStudioMode():
    销毁试玩临时状态、WebGPU Buffer 与指针监听
    恢复宿主原材质可见性与输入路由
```

## 2. 体表碰撞代理（BodyCollider）

```text
当前实现 createBodyCollider(bridge):
  同步父级、角色和骨骼矩阵
  H = 静止顶点本地 Y 极差 × 世界矩阵纵轴长度，轻量骨架缺少逆绑定矩阵时兼容绑定尺度
  初次量体与后续更新调用同一套顶点计算
  只累加有权重的相对或绝对顶点 Morph，再执行线性蒙皮
  普通网格直接应用 matrixWorld
  attached 网格应用原始 bindMatrix 和骨骼矩阵，世界矩阵与 bindMatrixInverse 相消
  detached 网格保留 matrixWorld × bindMatrixInverse 的后变换

当前实现 mountMdClothPanel:
  建立会话时记录当前角色并挂接 scene.onBeforeRender，保留宿主回调
  主相机在当前动画帧首次绘制时:
    校验角色身份，依次更新体表、求解器、衣物和分区网格
  释放会话时解除挂接并清理几何体，忽略过期异步装配

通用扩展 updateBodyCollider(bridge, dt):
  meshes = bridge.getSkinnedMeshes({ excludeTags: ['hidden-garment'] })
  对每个活跃网格:
    记录上一帧变形顶点 prevPositions
    按当前骨骼矩阵计算当前角色局部/世界顶点 currPositions
    计算表面速度 velocity = (currPositions - prevPositions) / max(dt, eps)
    按骨骼权重主导部位与材质名规则标注通用身体分区 zoneTag:
      'chest' | 'torso' | 'pelvis' | 'leg-l' | 'leg-r' | 'in-shoe' | 'hidden-garment' | 'other'
    构建三角面一环邻接表 triNeighbors（供 tight 模式 O(1) 局部爬山）与扁平 escape-index 线性 BVH

function queryBodyCollider(point, hintTriIndex = -1):
  if hintTriIndex >= 0:
    从 hintTriIndex 出发做 1~2 环局部三角面爬山求最近点
    若距离 <= bvhFallbackThreshold 则直接返回（O(1) 快路径）
  否则通过骨骼包围体与扁平线性 BVH 查询全局最近三角面 (closestPoint, triNormal, triIndex, barycentric, zoneTag)
  signedDistance = dot(point - closestPoint, triNormal)
  return { closestPoint, normal, signedDistance, surfaceVelocity, zoneTag, triIndex, barycentric, confidence }
```

## 3. MD 裁片与丝袜/服装装配（PatternDocument → GarmentInstance）

```text
function createOverKneeStockingPattern(bodyCollider, options):
  // 自动量体：遍历 bodyCollider 的 leg-l / leg-r 三角面顶点，按高度切片估算每层中心与半径
  for side in ['leg-l', 'leg-r']:
    收集该腿在 [ankleY, cuffY] 区间内的顶点切片（含中心 cx/cz 与最大半径 r）
    生成前片 panelFront 与后片 panelBack（2D 梯形网格，宽 = pi * r * shrinkRatio，高 = cuffY - ankleY）
    沿左右两侧边界定义两条缝线 seamOuter / seamInner（按弧长 1:1 匹配）
    标记顶部边界为 elasticEdges（袜口弹性带）
  return PatternDocument({ version: 1, fitMode: 'tight', layerOrder: 2, shrinkRatio, panels, seams, elasticEdges })

function buildGarmentFromPattern(patternDoc, bodyCollider):
  校验 patternDoc.version、非自交多边形轮廓、预张力 shrinkRatio (如丝袜 0.85~0.92) 与缝线端点
  对每块裁片 panel:
    按当前后端预算生成模拟三角网格 simMesh（记录 2D 静止坐标、经纬切线、材质分区与固定点掩码）
    按初始圆柱/曲面摆放位姿放置到角色腿部/躯干周围（略外扩初始间隙，避免初始穿入体表）
    对约束边进行图着色分组 colorGroups[]（供 Phase 3 WebGPU Compute 无写冲突并行迭代）

  对每条缝线 seam(edgeA, edgeB):
    沿 edgeA、edgeB 按归一化弧长重采样对应点对
    检测缝合方向是否翻转，翻转则标记告警
    生成零长度渐进收紧距离约束（试穿预热阶段线性收紧到 0，使腿筒裁片自动绷紧贴合腿型）

  if patternDoc.fitMode == 'tight':
    缝合预热贴合后，为每个顶点记录初始 surfaceBinding = { triIndex, barycentric }
    标记默认跳过二面角弯曲约束与紧贴区自碰撞

  if patternDoc.elasticEdges?.length:
    绑定弹性边界环（袜口/腰头/腿口/下围/肩带）用于高张力贴合与压痕反算
  if patternDoc.hosieryExtras?.enabled:
    识别落入 bodyCollider.zoneTag == 'in-shoe' 的顶点设为体表锚定

  return createGarmentInstance({ fitMode: patternDoc.fitMode, layerOrder: patternDoc.layerOrder, simMesh, renderMesh, surfaceBindings, colorGroups, seams, elasticEdges, hosieryExtras, state })
```

## 4. WebGPU Compute 整帧合批与双缓冲异步回读

```text
function stepMdClothFrame(dt, studio):
  if studio.isTimelineScrubbing:
    恢复最近检查点或重置速度与接触乘子，禁止跨帧大 dt 爆跳
    return

  substeps = computeFixedSubsteps(min(dt, MAX_FRAME_DT), STEP_DT = 1/90, MAX_SUBSTEPS = 8)
  updateBodyCollider(bridge, STEP_DT)

  if solver.backend == 'webgpu':
    // 1. 消费上一帧已完成的异步 Staging Buffer（零阻塞当前帧）
    if stagingReadSlot.isMapped:
      copyMappedPositionsAndStrainToWebGL(stagingReadSlot, garments)
      stagingReadSlot.unmap()

    // 2. 本帧全部子步编码进单次 CommandEncoder，全程留在 GPU
    encoder = gpuDevice.createCommandEncoder()
    if garment.fitMode == 'tight':
      uploadBoneMatricesUniform(gpuQueue, bridge.getBoneMatrices())   // 仅传骨骼 mat4，GPU 内算体表代理
      dispatchGpuBodySkinningPass(encoder)
    else:
      uploadColliderAndControlUniforms(gpuQueue, bodyCollider, activeGrab, windField)

    for step in 0 .. substeps - 1:
      dispatchPredictPass(encoder, STEP_DT, activeRoiMask)            // tight 模式下紧贴休眠区仅跟随蒙皮位移
      for colorGroup in garment.colorGroups:
        dispatchDistanceShearSeamPass(encoder, colorGroup, {
          skipBending: garment.fitMode == 'tight'                     // 贴身薄料跳过二面角弯曲约束
        })
      if garment.fitMode == 'tight':
        dispatchLocalTriangleWalkContactPass(encoder, bvhFallbackThreshold) // O(1) 局部邻域爬山，离肤超阈值才查 BVH
        dispatchActiveRegionSelfContactPass(encoder, activeRoiMask)         // 仅拉扯/膝弯/内侧接近带跑自碰撞
      else:
        dispatchBodyContactAndFrictionPass(encoder)
        dispatchSelfContactPass(encoder)
      dispatchVelocityAndSurfaceStatePass(encoder)                    // 写回速度、应变 stretch、离肤间隙 airGap、袜口压力
      if shouldStepLiquid(step):
        dispatchSurfaceFlowPass(encoder, LIQUID_DT)                   // 并行质量守恒表面流

    // 3. 仅整帧末尾发起一次拷贝到空闲 Staging Buffer，并异步 mapAsync
    encoder.copyBufferToBuffer(gpuStateBuffer, stagingWriteSlot.buffer)
    gpuQueue.submit([encoder.finish()])
    stagingWriteSlot.mapAsync(GPUMapMode.READ)                  // 下一帧消费，不 await 阻塞本帧
    swap(stagingReadSlot, stagingWriteSlot)
  else:
    // WASM SIMD 或 JS CPU 回退路径：相同子步语义，低模模拟后重心插值驱动高模渲染
    stepCpuOrWasmSubsteps(substeps, STEP_DT)
    interpolateRenderMeshes(garments)

  // 4. 应用丝袜轻量增强与分层 PBR 更新
  对每个活跃 garment:
    if garment.hosieryExtras:
      updateCuffRollRingAndVisibility(garment)                  // 向下脱袜收起越界顶点 + 渲染袜口卷边环
      applyCuffPressureToLegSkinMesh(garment, bridge)           // 由袜口径向张力驱动腿部局部压痕
    recomputeNormalsAndTangents(garment.renderMesh)
    updateMaterialUniforms(garment.material, garment.state, lightingPreset)
```

## 5. 制作 / 试玩双模式隔离（StudioSession）

```text
function enterPlaytest(session):
  停止当前编辑拖动与时间轴
  snapshot = cloneSerializable(session.draftDoc)
  session.playState = createPlayRuntime({
    sharedReadOnlyAssets: session.assets,   // 复用模型与贴图，不重复分配 GPU 大资源
    garments: rebuildGarments(snapshot),
    flow: createEmptyFlowState(),
    camera: session.playCamera
  })
  隐藏裁片/骨架/碰撞热图调试层，启用游玩手势路由

function returnToEdit(session, options):
  停止浇水、吹风与循环音效，释放试玩指针捕获
  if options.adoptOutfitParams:
    仅将用户勾选的款式/材质参数作为单次可撤销命令写入 session.draftDoc
  disposePlayRuntime(session.playState)     // 丢弃试玩湿痕、破损、粒子与瞬时速度，释放试玩 GPU 缓冲
  恢复 session.editSelection, session.editCamera, session.historyCursor
  切换回制作模式工具栏与输入路由
```

## 7. Siwa 贴身丝袜特化引擎（`md-siwa-hosiery.mjs` 已实现）

```text
function createSiwaHosierySolver(collider, options):
  for side in ['leg-l', 'leg-r']:
    沿高度切片 [bottomY, cuffY] 测量腿中心 (cx, cz) 与等效半径 R
    对每个 (row, col) 从外侧向 BodyCollider(space:'local') 投射 → 环向平滑重投影 → 记录 { triIndex, barycentric }
    生成无缝环形网格 (radialSegs × heightSegs) 与经纬/对角/跨针边表

  function step(dt, { grab }):
    updateRestSurface()
    if !grab && isSleeping:
      positions.set(rest); return   // 静止 0.29ms/帧，严格零抖动
    提取抓取/回弹局部活跃补丁（外围 invMass = 0 锚定 rest）
    对抓取目标 grab.target 做全局 BVH 体表碰撞钳位，禁止拖入体内
    执行原 siwa FabricDynamics XPBD（经纬/对角/跨针弯曲 + 弹性回贴 + 每轮外法向单侧推出）
    刷新 SurfaceState（stretch, airGap），回弹至阈值内自动归零休眠
```

## 8. 透视分层 PBR 与 Material ID 贴图查表（`md-material-layers.mjs` Phase 2）

```text
FABRIC_MATERIAL_PALETTE[0..7]:
  0: 黑丝 20D | 1: 白色尼龙 64D | 2: 丝绸 | 3: 棉布 | 4: 毛线 | 5: 毛绒 | 6: 皮革 | 7: 乳胶
  每槽打包为 3 个 vec4 uniform：
    uPaletteColorDenier[8]  = (r, g, b, denier01)
    uPaletteOptics[8]       = (roughness, matte, sheen, ior)
    uPaletteAnisoFlags[8]   = (direction, stretchSense, airGapSense, opaqueLock)

function fragmentShader(uv, vNormal, vTangent, vViewDir, vStretch, vAirGap):
  if uUseMaterialIdMap:
    sample = texture2D(uMaterialIdMap, uv)   // NearestFilter，禁止插值出错误 ID
    matId = decodeId(sample.r)               // 0..7 精确值或 0..255 8 档量化
    localDenierMul = sample.g                // G 通道局部丹数倍率
    localWeaveMask = sample.b                // B 通道局部织纹/镂空覆盖率
  else:
    matId = uActiveMaterialId; localDenierMul = 1.0; localWeaveMask = 1.0

  // 查表取得当前像素材质参数，并按覆写标志叠加全局调参（丹数/哑光/颜色/100%锁定）
  params = lookupPalette(matId)
  // 不透明度优先级：100% 锁定 > 丹数基准 × 掠射 Fresnel 增强 × 拉伸变透 × 离肤调节 × 局部织纹
  coverage = computeEffectiveCoverage(params, NdotV, vStretch, vAirGap, localDenierMul, localWeaveMask)
  // 线性光照：追踪场景主光/补光/环境光 → 各向异性 GGX + Charlie Sheen + Schlick Fresnel + fwidth 微织纹
  // 开启 lights:true 接入 Three.js 原生 DirectionalLight ShadowMap（getShadow 衰减主/补直接光，保留环境光）
  color = evaluateAnisotropicFabricPbr(params, sceneLights, shadows, vNormal, vTangent, vViewDir)
  gl_FragColor = vec4(color, coverage)
```

## 9. 多 Pass 顶点外扩毛绒渲染（Shell Fur，`md-material-layers.mjs` + `md-cloth-solver.mjs`）

```text
FUR_LENGTH_PRESETS:  // 默认 preset='short'，lengthScale 范围 [0.10, 2.2]
  short:  { layers: 16, lengthRatio: 0.012, density: 165, thickness: 0.92, gravity: 0.14 }  // 短绒（珊瑚绒/天鹅绒，默认）
  medium: { layers: 24, lengthRatio: 0.024, density: 125, thickness: 0.84, gravity: 0.34 }  // 中绒（羊羔绒）
  long:   { layers: 32, lengthRatio: 0.042, density: 95,  thickness: 0.76, gravity: 0.62 }  // 长绒（长毛绒/貂毛）

function createFurShellMaterials(THREE, baseMaterial, options):
  // 开启 lights:true 接收场景主/补光阴影，共享 baseMaterial 的调色板、Material ID 贴图、自定义染色与场景光 uniform 引用
  for i = 1..maxLayers:
    h = i / activeLayers
    shellMat[i] = ShaderMaterial({
      lights: true,
      vertexShader:
        extruded = position + normal * (uFurLength * uShellHeight)
        // 长毛随 h^2 叠加局部空间向下重力下垂弯曲，短毛保持蓬松挺立
        extruded.y -= uFurLength * uFurGravity * (uShellHeight * uShellHeight)
        #include <shadowmap_vertex>
      fragmentShader:
        matId = uUseMaterialIdMap ? decodeMatId(sample.r) : uActiveMaterialId
        if abs(matId - 5.0) > 0.5: discard   // 仅在毛绒材质槽（ID=5）区域长毛
        // UV 空间毛簇晶格 + 掠射角抗分层填缝（侧面视角平滑放大毛簇半径至 1.32x）+ 锥形收尖裁剪
        if uShellHeight > strandHeight or distToCellCenter > taperedRadius * grazingFill: discard
        // 根部 AO 暗化 + 尖端 Charlie/Rim 柔和透光 + 主/补光原生软阴影接收
        gl_FragColor = vec4(litFurColor, tipSoftAlpha)
    })

function createGarmentRenderMesh(THREE, garment, options):
  baseMesh = Mesh(sharedGeometry, baseMaterial)  // receiveShadow = true, castShadow = false
  furShellGroup = Group()  // 挂载 maxLayers(32) 个共享 sharedGeometry 的薄壳 Mesh（receiveShadow = true）
  setFurConfig({ enabled, preset, lengthScale, modelHeight }):
    if !enabled: 隐藏全部壳层（0 extra draw calls）
    else: 按 preset 激活前 activeLayers 层，更新每层 uShellHeight/uFurLength/uFurDensity/uFurThickness/uFurGravity
```

## 10. 丝袜进阶互动与阴影强度（Phase 4A，`md-hosiery-extras.mjs`）

```text
// 1. 阴影强度调节（主 PBR + 毛绒壳层共享 uShadowStrength in [0.0, 1.5]）
keyShd = mix(1.0, keyShadow, clamp(uShadowStrength, 0.0, 1.0))
ambDark = mix(1.0, 0.55, clamp(uShadowStrength - 1.0, 0.0, 0.5) * 2.0 * (1.0 - keyShadow))

// 2. 渐进卷边穿脱（applyProgressiveRollToRest，跟随腿部真实经纬走向与手推斜率）
function applyProgressiveRollToRest(leg, restPos, rollProgress, modelHeight, pressureArr, { dragU }):
  if rollProgress <= 1e-4: return cuffY = leg.topY
  // 逐列计算连续浮点活跃袜口行 activeRowFloat(c)：叠加腿部经纬自然微弧 + 手推方位角 dragU 微下压斜率
  for c in 0..cols-1:
    activeRowF = clamp((1 - rollProgress) * rows + warpCurveOffset(c, dragU), 2, rows)
    沿该列真实经线切向 upDir(c) 与外法线 outN(c) 将 row > activeRowF 的布料外翻卷成纤细螺旋圆环
  return { legId, activeRow, cuffY, torusRadius, rolledSpan, colCuffFractions }

// 3. 袜口勒肉皮肤压痕与松手软肉回弹（createCuffSkinIndentController，100% 可无损还原）
function createCuffSkinIndentController(mesh, collider):
  backup = copy(mesh.geometry.attributes.position.array)  // 仅缓存 leg-l / leg-r 顶点原始坐标
  function apply(cuffState, strength): 记录袜口压痕状态并更新腿部窄带顶点
  function triggerBounce({ legSide, center, amplitude }): 注入欠阻尼二阶弹簧脉冲（拍打压陷 -> 弹起 -> 阻尼收敛）
  function step(dt): 逐帧推进活跃回弹脉冲并叠加写入 leg-l/leg-r 顶点，结束后精准归位
  function restore(): 全量写回 backup 并标记 position.needsUpdate = true

// 4. 原 siwa 高精撕裂破损掩膜（createHosieryDamageMap，512x768 CanvasTexture / 无 DOM 回退）
// 三通道语义（1.0=完好，darken 叠印）：R = 残存纱线，G = 结构破口，B = 断丝聚拢加厚
function addSnagOrTear(u, v, { radius, pullY }):
  drawLadders: 上下延伸 12..22 条微弯纵向脱针阶梯（带横梁与跨轨残存纬丝）
  110 边形多频谐波锯齿破口 + 破口内 2..5 条悬垂残存断丝（bridges）
  若同经线已有破洞则自动拉出连通两洞的脱针梯纹
function repairAll():
  重置画布为纯白 (255,255,255,255) 并上传 GPU

// 5. 智能拖动意图识别、手势力度浮标与左右脚完全独立运算（md-hosiery-extras.mjs + md-cloth-ui.mjs）
// 默认丝袜配置：materialId=5(毛绒), denier=100, matte=57%, furPreset='short', furLen=10%, shadowStrength=150%
// 拖动时在指针旁显示矢量捏合手势 + 实时力度条（0%..100%，>=72% 橙红警示）或单脚卷边进度，松手淡出。
function classifySmartDragIntent({ startUvY, cuffV, dx, dy }):
  if hypot(dx, dy) < 8: return 'pending'
  if abs(startUvY - cuffV) <= 0.16 and abs(dy) > abs(dx) * 1.1: return 'roll'
  return 'grab'

// 拉扯防抖策略（md-siwa-hosiery.mjs）：
//   1. 抓取目标低通平滑滤波；抓取锚点 invMass = 0（运动学锚定，消除与边约束拔河）；
//   2. 补丁边缘 invMass 按 smoothstep 从 0 连续过渡到 1（严禁阶跃到 0.25）；
//   3. 拉扯期间使用过阻尼（exp(-subDt * 42)），体表推出后同步归零法向反弹速度。
// 左右脚独立：legParts 分别输出 left / right 索引，各脚独立实例化 renderObj、damageMap、liquidSolver 与 3D 液滴。
```

## 11. 原 Siwa 丝袜款式花纹与表面液体流体（Phase 5，`md-hosiery-styles.mjs` + `md-surface-flow.mjs`）

```text
// 1. 16 款原 siwa 丝袜款式预设（md-hosiery-styles.mjs）
SIWA_HOSIERY_STYLES[0..15]:
  10 款纯色/油亮：经典透肉黑丝 / 纯欲奶白丝 / 自然光腿肉丝 / 日系油亮黑丝(gloss=2.05) / 蜜桃油亮焦糖 /
                 深灰冷雾 / 勃艮第酒红 / 暗夜宝蓝 / 落日烟熏紫 / 美拉德可可棕
  6 款花纹/镂空：纯黑细网渔网 / 朋克大网渔网 / 法式植绒波点 / 显瘦竖条纹黑 / 暗黑哥特蕾丝 / 纯白洛丽塔蕾丝
  // Canvas 程序化无接缝平铺贴图按需懒加载缓存（fineNet/wideNet/polkaDot/verticalStripe/lace）
  // 着色器通过 uPatternMap * uPatternRepeat 调制局部透肤覆盖率与纤维光泽，uGlossBoost 控制油亮高光倍率

// 2. 四通道表面液体流体与 3D 坠落液滴求解器（md-surface-flow.mjs，96x144 UV 网格）
LIQUID_STYLE_PRESETS:
  water (清水) | milk (牛奶) | lotion (乳液) | honey (蜂蜜) | slime (透明黏液) | foam (沐浴泡沫)
  完整物理参数：{ color, opacity, volume, radius, viscosity[0.6..8], surfaceTension[0.2..2], absorption, drying, stayWet }

function step(dt, params):
  更新 3D 坠落液滴 drops[] 重力加速与落地回收
  if !active: return
  // 织物吸水（surface -> soaked）+ 表面张力调节水平扩散 + 接触线滞留（薄液膜挂壁不下滑）+ 按 viscosity^0.7*(0.7+0.3*tension) 重力缓流
  // 高厚度溢出或底部 runoff 时通过 sampleDropPosition 触发 3D 自由滴落水滴 drops[]
  // 无蒸发（drying=0 或 stayWet=true）时总质量严格守恒（残差 <= 0.5%）

// 3. 3D 立体鼓起液膜外壳（createLiquidFilmMaterial）+ 3D 水滴 InstancedMesh
  vertexShader: displaced = position + normal * (filmHeight * uFilmDepth)  // 真实 3D 厚度凸起
  fragmentShader:
    // 破洞处 discard（液体不能封住破洞）
    // 中心差分计算弯月面法线扰动 meniscusNormal
    // 双世界空间柔和面光源 + Fresnel(F0=0.0204) + 原生软阴影 + 锐利接触边缘 smoothstep
    // 同步驱动 48 颗 InstancedMesh 3D 坠落水滴（沿速度方向拉伸）

// 4. 丝袜选项本地持久化（md-cloth-ui.mjs）
// localStorage 键：aasc.mmdArTest.mdClothPrefs.v1（try-catch 保护 + 字段合法范围归一化）
// 自动保存与恢复：worn、袜口高度、网格精度、16款款式、材质 ID、分区贴图、染色/丹数/哑光/拉伸/不透锁定/光泽/阴影、
//                毛绒档位/长度、压痕/预张力/韧性/手势、液体预设与全部流体参数；支持「恢复默认选项」清除。
```

## 12. 2D MD 板片展开查看面板（`md-pattern-viewer.mjs`）

```text
function extractLegPatternOutline(garment, legPart, cols, rows):
  // 从真实量体 restPositions 逐行累计环向周长与垂直弧长，生成真实曲线板片轮廓（脚踝窄、大腿宽）
  return { rows, cols, rowWidths[], rowHeights[], maxWidth, totalHeight }

function createMdPatternViewer(container, options):
  render(session):
    if !visible: return  // 面板隐藏时零 CPU 绘制开销
    按 15fps 节流绘制暗色工程网格 + 左/右脚 2D 裁片展开轮廓：
      1) 经纬网格线 + 袜口松紧边（青）+ 脚底锚定边（紫）+ 左右闭环缝合边（橙虚线+箭头）
      2) 实时叠印各脚 damageMap（破洞与抽丝）与 liquidSolver（液体湿润分布）
      3) 实时绘制各脚当前卷边高度线（黄虚线 + 卷边占比）
  exportPng(): 导出当前 2D 板片 UV 展开 PNG，便于用户绘制自定义 Material ID 分区贴图
```

## 13. 丝袜完整体验补齐（音效震动、边缘二次撕裂/撤销、喷射水柱与液桥、连裤袜）

```text
// 1. 原 siwa 真实 WAV 采样交互音效（md-cloth-audio.mjs + md-cloth/audio/*.wav）
// 本地预置 5 组 24kHz 单声道 16-bit WAV（nylon/cotton/heavy/rip/snap，每组含 3 个随机防重复 take）
createClothAudio():
  begin(): 首次交互初始化 AudioContext 并异步拉取 decodeAudioData 缓存本地 WAV（无外链）
  drag(speed, load, { denier, kind }): 按拖动速度与张力轮播 nylon/cotton/heavy 随机 take + lowpass 滤波 + 平滑包络
  tear(): 立即淡出摩擦音，播放 rip.wav（level=0.25, rate=1.12, cutoff=6500）+ navigator.vibrate(16)
  snap(lift, speed): 停止摩擦音，播放 snap.wav（按回弹力度调制音量与低通截止频率）
  stopStroke(): 平滑淡出当前摩擦循环声

// 2. 破洞边缘二次撕裂与单步撤销（md-hosiery-extras.mjs）
damageMap.sampleEdgeStress(u, v) -> [0..1]: 检测周围 16px 破洞/完好边界比例
  edgeStress > 0 时降低 shouldTearUnderPull 断裂阈值（最多降 45%）并增大新破口
damageMap.undoLastTear(): 弹出最近一次撕裂前画布快照（最多 10 步）并恢复

// 3. 喷射液柱粒子与湿润拉丝液桥（md-liquid-particles.mjs）
createLiquidParticles(THREE):
  emitSpray(origin, target, { color, opacity }): 从镜头前方抛物线喷射水柱粒子与落点水花（InstancedMesh 池）
  updateBridges(garment, liquidSolver, grabState): 拉扯湿润丝袜离腿时在锚点邻域与 restPositions 间生成 4..8 条细液丝桥

// 4. 连裤袜腰臀段（md-pattern-editor.mjs + md-siwa-hosiery.mjs）
STOCKING_HEIGHT_PRESETS.pantyhose:
  除左右腿（大腿根 0.96）外，沿 pelvis + 下段 torso 环向投射生成 waist 独立裤身段（legParts 新增 'waist'）

// 5. 骨骼关节肌肉衰减、袜口压痕精准对齐与 HumanInterfaceElement 生理层拉扯反射
// md-hosiery-extras.mjs -> createCuffSkinIndentController(mesh, collider):
//   基于 mesh.skeleton.bones（左/右大腿、膝盖、脚踝真实骨骼坐标）与顶点 skinIndex/skinWeight 混合权重，
//   预计算每顶点 jointSoftness[i]：膝盖与脚踝关节核衰减至 0.18x，大腿/小腿肚肌肉区 1.0x（无骨架时回退腿长比例）。
//   袜口压痕峰值上移精准对齐袜口上缘 targetY（带宽 0.011 H，上方微鼓 0.08，默认 25%）；松手回弹振幅 0.0042 H。
//
// web-human-physiology.mjs + web-human-interface.mjs -> human.physiology:
//   setPullReflex({ active, side, tension, tearPulse }) / clearPullReflex():
//   在 physiology.sample(model, clock, ...) 中推进原 siwa tickReflex 临界阻尼弹簧（ω=18/8.7）并输出上半身/腰部侧倾；
//   在 onHumanAfterIK 阶段调用 physiology.applyPullReflexAfterIK(model) 叠加左/右大腿、膝盖、脚踝骨骼旋转
//   （避免被 PMX CCDIKSolver 覆写），并在 before() 调用 physiology.restoreAfterIK() 逐帧无损还原。
//   md-cloth-ui.mjs 通过 window.DisplayMmd?.getHumanInterface?.()?.physiology 接入。
//
// 6. 当前视角鼠标 1:1 跟手卷边 + 原 siwa 袜口罗口横条与卷边横褶
// md-siwa-hosiery.mjs -> getLegSpineLocal(legSide): 从当前帧 collider.currPositions 采样未卷起 3D 腿中轴
// md-hosiery-extras.mjs -> projectScreenPointToPolylineRatio(screenPts, px, py): 屏幕折线最近连续比例 v∈[0,1]
// md-material-layers.mjs -> uCuffV / uRolled:
//   未卷起：双道立体罗口滚边横条（trim + binding + piping + 150 针细罗纹与密实不透增厚）
//   卷起后：高频横向卷褶条纹（rollFold 周期横条起伏 + bunch 堆叠不透增厚）
//
// 7. 灯光面板双边缘光（pmxRim1/2）+ 条纹/褶皱法线扰动 + 丝袜花纹镂空投射阴影
// md-material-layers.mjs:
//   主材质与毛绒外壳共享 pmxRimColor1/2, pmxRimIntensity1/2, pmxRimDirection1/2，
//   自动接入 display-pmx-lighting-mode.mjs 的 setPmxRimLights，首帧 syncSceneLighting 从宿主材质同步。
//   光照前对 uPatternMap 做 UV 中心差分并叠加袜口滚边/150针罗纹/卷边横褶解析导数，沿 T/B 扰动并正交化 N。
//   新增 createFabricDepthMaterial(THREE, baseMaterial)：共享花纹/破洞/卷边 uniform，
//   结合 4x4 Bayer 有序抖动与 packDepthToRGBA 输出条纹/渔网/蕾丝/破洞/卷边半透明投射阴影。
// md-cloth-solver.mjs:
//   createGarmentRenderMesh 为主丝袜网格启用 castShadow=true 并挂载 mesh.customDepthMaterial。
//
// 8. 材质与条纹/花纹差异化拉扯响应
// md-material-layers.mjs -> FABRIC_MATERIAL_PALETTE[0..7].mechanics & resolveClothMechanics(materialId, patternKind):
//   0 黑丝 / 1 丝绸 / 2 棉布 / 3 毛线 / 4 氨纶 / 5 毛绒 / 6 皮革 / 7 乳胶各自拥有独立
//   { complianceScale, maxPullScale, toughnessScale, reboundScale, audioKind }；
//   叠加花纹各向异性倍率：verticalStripe(warp×0.55, weft×1.35)、fineNet/wideNet(shear×1.6, maxPull×1.18)、lace(toughness×0.88)。
// md-siwa-hosiery.mjs -> setMechanicsProfile(profile, side='both'): 按腿（left/right/both）独立缩放各腿边柔度、maxPull 与回弹速率。
// md-cloth-ui.mjs -> 编辑目标（双脚同步 | 仅左脚 | 仅右脚）+ legPrefs: { left, right } 持久化：
//   左右脚独立应用款式、花纹、材质 ID、染色、丹数、哑光、光泽、毛绒档位/长度、投射阴影深度材质、力学与摩擦音色。
// md-material-layers.mjs 着色器：vStretch 联动条纹缝隙撑开与法线拉平、皮革/乳胶绷紧高光增强、毛绒受拉稀疏倒伏。
```

## 14. WASM SIMD / Scalar 加速内核（`md-cloth/wasm/md_cloth_simd.cpp` & `md-cloth-wasm.mjs`）

```text
// 1. 静态线性内存布局（零 libc、零堆分配、16 字节 SIMD 对齐）
// 通过 clang++ --target=wasm32 -O3 -ffast-math -fno-exceptions -fno-rtti -nostdlib
// 分别以 -msimd128 和 -mno-simd128 编译为 md-cloth-simd.wasm 与 md-cloth-scalar.wasm

// 2. 导出内核接口（C ABI）
export function cloth_alloc_reset(): void
export function cloth_alloc_bytes(byteLen: i32): i32   // 16 字节对齐线性分配器

// 内核 A：表面液体 96x144 网格步进 + 蒸发 + RGBA 打包（f32x4 SIMD 向量化）
export function liquid_step_channel(
  currPtr, scratchPtr, soakedPtr, width, height,
  dt, viscosity, tension, absorption, mobility, pinThreshold,
  speed, diffusion, absorbRate, downStep, outStatsPtr
): void
// outStatsPtr[0]=runoff, [1]=dripVal, [2]=dripU, [3]=dripV

export function liquid_evap_and_pack(
  surfacePtr, soakedPtr, foamPtr, slimePtr, rgbaPtr, count,
  evapWater, evapHeavy, outStatsPtr
): void
// f32x4 向量化处理蒸发、remainingMass 归约与 RGBA 贴图打包（快速 tanh 近似误差 < 1e-4）

// 内核 B：贴身丝袜 Rest Surface 重心插值同步 + 局部 XPBD 边约束投影
export function hosiery_sync_rest_surface(
  bodyPosPtr, bodyIdxPtr, bodyNormPtr, bindTrisPtr, bindBaryPtr,
  restPosPtr, restNormPtr, vertexCount, triCount, targetGap
): void

export function hosiery_xpbd_edges(
  posPtr, invMassPtr, edgeAPtr, edgeBPtr, restLenPtr, compPtr, lambdaPtr,
  activeEdgesPtr, activeEdgeCount, invDtSq
): void

// 内核 C：通用 MD 布料 XPBD 距离/缝线约束组投影
export function cloth_xpbd_group(
  posPtr, invMassPtr, edgeAPtr, edgeBPtr, restLenPtr, compPtr,
  edgeCount, invDtSq
): void

// 3. JS 异步加载器与后端路由（md-cloth-wasm.mjs）
initClothWasm({ mode: 'auto' | 'wasm-simd' | 'wasm-scalar' | 'js-cpu', wasmDir }):
  if mode === 'js-cpu': return { activeBackend: 'js-cpu', ready: false }
  探测 hasWasmSimdSupport() -> 优先加载 md-cloth-simd.wasm，否则加载 md-cloth-scalar.wasm
  浏览器环境用 fetch(url) + WebAssembly.instantiate；Node 单测环境回退 fs.readFile
  加载或实例化失败时自动降级为 js-cpu，不中断业务流程

// 4. 实时丝袜运算耗时面板（md-cloth-ui.mjs）
tick(now):
  分段采样 performance.now():
    colliderMs   = collider.update(dt)
    solverMs     = solver.step(dt) + cuffIndent.step(dt)
    liquidMs     = sum(liquidSolver.step) + liquidParticles.step/updateBridges
    renderSyncMs = sum(renderObj.syncLiquidVisuals + renderObj.sync)
    totalMs      = colliderMs + solverMs + liquidMs + renderSyncMs
  滑动窗口累计（每 250ms 批量刷新一次 DOM，面板隐藏或未穿时零 DOM 写入）
  显示格式：后端 | 总计 avg/peak ms | 物理 / 液体 / 碰撞 / 同步
  切换后端或脱下丝袜时重置窗口统计
```

## 2026-12-15 鞋口自动收口与原袜/脚饰处理（伪代码）

```text
md-body-collider.mjs
  DEFAULT_MATERIAL_ZONE_RULES 顺序：
    1. 装饰件（毛球/水晶/腿饰/脚饰/下环/pom/crystal/ornament）→ 'hidden-garment'（优先于 in-shoe，避免鞋子毛球虚高 shoeTopY 或腿部水晶扯偏丝袜）
    2. 鞋体（shoe/boot/鞋/靴...）→ 'in-shoe'
    3. 常规外衣（skirt/dress/coat/裙/外套...）→ 'hidden-garment'
  皮肤优先外衣排除（安全兜底）：
    若模型存在皮肤/身体材质（躯/身体/skin/body/肌），追加外衣/裤鞋合并材质（clothes/pants/腰带）→ 'hidden-garment'，使丝袜严格贴合真实腿部皮肤，穿在鞋子、鞋面装饰与水晶内侧
  computeFootInfo(mesh, currPositions, indices, triZones, legCodes)
    对左右腿分别计算：
      shoeTopY = in-shoe 三角面在该腿侧的最高 Y（无则为 null）
      ankleY   = 左足首/右足首/foot_l/foot_r 骨骼当前位置 Y（无则为 null）
    暴露 collider.footInfo = { left: { shoeTopY, ankleY }, right: { shoeTopY, ankleY } }

md-siwa-hosiery.mjs :: measureLegAxisSlices(..., avoidShoe = true, shoeOffsetRatio = 0)
  默认 yStart = minY + legHeight * bottomRatio
  若 avoidShoe === true：
    baseCutoff = footInfo.shoeTopY ?? (footInfo.ankleY != null ? footInfo.ankleY - 0.05 * legHeight : null)
    若 baseCutoff 有效：cutoffY = baseCutoff + shoeOffsetRatio * legHeight
    yStart = clamp(max(yStart, cutoffY), minY, yEnd - 0.1 * legHeight)

md-hosiery-extras.mjs :: createOriginalSockController(mesh)
  识别原袜子材质（/袜|sock|stocking|tights|靴下/）与脚饰材质（/脚饰|足饰|下环|anklet|garter|leg.?ring|sock.?ring/）
  采样皮肤材质（躯/Skin/Face 等）的平均基色作为安全肤色
  apply(enabled)
    enabled=true：保存原材质快照；原袜子材质隐藏贴图/设为安全肤色（不设 visible=false，避免米娅小腿露洞）；脚饰材质设为 visible=false
    enabled=false / dispose()：100% 还原所有被改材质的原始 visible/map/color/diffuse/emissive
```

## 2026-12-15 弯曲腿型局部内翻剔除与底圈切线倾角钳位（伪代码）

```text
md-body-collider.mjs :: computeInwardLegMask
  对左右腿分别统计 [minY, maxY] 并均分为 16 个高度桶
  在每个高度桶内独立计算局部中心 (cx[b], cz[b])（空桶回退邻近桶）
  仅当三角面外法线相对本高度桶局部中心强朝内（dot < -0.35）时判为内翻面剔除，避免 S 形弯曲腿皮被误删

md-siwa-hosiery.mjs :: createSiwaHosierySolver
  计算每圈腿轴切线 (ax, ay, az) 后，钳位水平分量 hypot(ax, az) <= 0.35 * max(ay, 1e-4) 再归一化
  防止前伸脚背导致底圈正交平面竖起扭曲到小腿
```

## 2026-12-15 脚底三角面保留与脚底封口扇面（伪代码）

```text
md-body-collider.mjs :: detectInwardLegTriangles
  跳过脚底 12% 高度区域及近似水平面（|ny| > 0.55），完整保留脚底/足弓三角面

md-siwa-hosiery.mjs
  measureLegAxisSlices：有 shoeTopY 时按 shoeTopY + offset 收口；无独立鞋材质时底边下探至 minY + 0.005*legHeight + offset
  脚底封口（Sole Cap）：
    为每只脚在 row=0 环中心底部追加 1 个脚底中心顶点（投射到本腿脚底表面，uv=(0.5, 0)，pinned=true）
    将 row=0 的 cols 个顶点与脚底中心点连成 cols 个朝下外法线的闭合三角面，计入本腿 legPart.indices
```
