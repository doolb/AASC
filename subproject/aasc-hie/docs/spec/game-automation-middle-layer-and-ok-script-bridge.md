# AASC 游戏自动化中层增强与原生战斗引擎实现伪代码

2026-12-29 战斗配置绑定、输入限制、新帧与结算规则见[纯 JS 原生战斗入口伪代码](native-combat.md)。战斗只使用 AASC 内置 JS 实现。

2026-12-29 起日常路径以 [安全执行与标定伪代码](daily-automation.md) 为准。下文保留早期接口与战斗算法。

状态：Phase 0 / MVP-1A / MVP-1B / Phase 2 伪代码已与目标源码同步（2026-12-28），与 [`docs/design/game-automation-middle-layer-and-ok-script-bridge.md`](../design/game-automation-middle-layer-and-ok-script-bridge.md) 保持一致。

> 架构约束：严禁大段 `if-else-else if`，所有目标分派、异常恢复、输入映射与战斗通道选择均采用注册表/策略表驱动；消费型操作必须经过“基线读取 → 预览核验 → 单次执行 → 新帧确认”，状态不明时立即停止并回报，禁止盲重试。

---

## 1. 视觉管线、帧差分与局部 OCR 缓存（`VisionPipeline`）

```pseudocode
STRUCT FramePacket:
    frameSeq: integer
    capturedAt: timestampMs
    source: string
    width: integer
    height: integer
    rgba: Uint8Array
    rawBuffer: Buffer
    dHash: string
    anomaly: "none" | "black-screen" | "red-dot-black" | "frozen"

CLASS VisionPipeline:
    FIELDS:
        frameSource
        matcher           // OpenCvImageMatcher（含模板缓存）
        ocrClient         // OcrClient
        lastFrame         // 上一有效帧
        roiOcrCache       // Map<roiKey + roiHash, OcrResult>
        anomalyDetectors  // 表驱动异常检测函数数组

    METHOD captureFresh(minCapturedAt = 0, timeoutMs = 5000) -> FramePacket:
        deadline = now() + timeoutMs
        LOOP WHILE now() < deadline:
            raw = AWAIT frameSource.next()
            IF raw.capturedAt < minCapturedAt:
                CONTINUE  // 丢弃动作前的过期缓冲帧
            rgba = decodeCapturedImage(raw.buffer OR raw.image)
            packet = buildFramePacket(raw, rgba)
            packet.anomaly = detectFrameAnomaly(packet)
            IF packet.anomaly != "none":
                RETURN packet  // 上层 SessionGuard 立即拦截，不继续识别
            lastFrame = packet
            RETURN packet
        THROW Error("stale-frame-timeout")

    METHOD detectFrameAnomaly(packet) -> string:
        // 检测黑屏与实机出现过的“黑底红点”云流/系统渲染故障
        stats = sampleColorHistogram(packet.rgba, step = 16)
        IF stats.nearBlackRatio > 0.96 AND stats.redPixelRatio > 0.002:
            RETURN "red-dot-black"
        IF stats.nearBlackRatio > 0.995:
            RETURN "black-screen"
        RETURN "none"

    METHOD hasRegionChanged(prevFrame, currFrame, roi, threshold = 0.015) -> boolean:
        IF prevFrame IS NULL OR currFrame IS NULL:
            RETURN true
        diff = computeMeanAbsDiff(cropRgba(prevFrame, roi), cropRgba(currFrame, roi))
        RETURN diff >= threshold

    METHOD readRoiOcr(packet, roi, options = {}) -> OcrResult:
        crop = cropNormalizedRoi(packet, roi)
        roiHash = computeDHash(crop)
        cacheKey = roi.id + ":" + roiHash
        IF NOT options.bypassCache AND roiOcrCache.has(cacheKey):
            RETURN roiOcrCache.get(cacheKey)
        pngBytes = encodePng(crop)
        rawResult = AWAIT ocrClient.read(pngBytes, { shortSide: options.shortSide ?? 320 })
        mapped = mapBoxesToFullFrame(rawResult, crop.offsetX, crop.offsetY)
        roiOcrCache.set(cacheKey, mapped)
        RETURN mapped

    METHOD matchRoiTemplates(packet, roi, templates) -> MatchResult[]:
        // 先按目标分辨率与基准分辨率缩放模板，再仅在 ROI 内执行匹配
        crop = cropNormalizedRoi(packet, roi)
        scaledTemplates = templates.map(t => scaleTemplateIfNeeded(t, packet.width, packet.height))
        hits = AWAIT matcher.matchAll(crop.buffer, scaledTemplates)
        RETURN offsetHitsToFullFrame(hits, crop.offsetX, crop.offsetY)
```

---

## 2. 通用列表 / 网格 / 分页遍历器（`ScrollListTraverser`）

```pseudocode
STRUCT TraverseConfig:
    mode: "vertical-list" | "horizontal-list" | "grid" | "paged-tabs"
    viewportRoi: NormalizedRect      // 列表可见区
    scrollDrag: { from, to, durationMs } // 步长保留约 20% 重叠区防遗漏
    maxSteps: integer                // 防死循环上限（如 15）
    settleMs: integer                // 滚动后等待惯性停止（云端 600~900ms）
    identicalEndThreshold: integer   // 连续 N 次窗口签名不变判定到底（默认 2）
    itemExtractor: FUNCTION(frame, viewportRoi) -> ListItem[]

CLASS ScrollListTraverser:
    METHOD traverse(config, visitor) -> TraverseResult:
        seenKeys = new Set()
        prevSignature = NULL
        unchangedCount = 0
        steps = 0

        LOOP WHILE steps <= config.maxSteps:
            frame = AWAIT vision.captureFresh(minCapturedAt = lastActionAt + config.settleMs)
            IF frame.anomaly != "none":
                RETURN { status: "aborted", reason: frame.anomaly }

            items = AWAIT config.itemExtractor(frame, config.viewportRoi)
            signature = computeViewportSignature(frame, config.viewportRoi, items)

            // 先检查当前可见条目（过滤已访问去重，但支持列表重排后重新扫描）
            newItems = []
            FOR item IN items:
                IF NOT seenKeys.has(item.stableKey):
                    seenKeys.add(item.stableKey)
                    newItems.push(item)

            decision = AWAIT visitor.onBatch(frame, items, newItems, { step: steps })
            IF decision.action == "stop":
                RETURN { status: "stopped-by-visitor", payload: decision.payload, steps }
            IF decision.action == "reset-scan":
                // 领奖导致列表重排：清空已见集合，原地重新扫描新帧
                seenKeys.clear()
                prevSignature = NULL
                unchangedCount = 0
                lastActionAt = now()
                CONTINUE

            // 判断是否到底/无进展
            IF signature == prevSignature:
                unchangedCount += 1
                IF unchangedCount >= config.identicalEndThreshold:
                    RETURN { status: "reached-end", seenCount: seenKeys.size, steps }
            ELSE:
                unchangedCount = 0
                prevSignature = signature

            // 执行一次受控翻页或滚动
            IF config.mode == "paged-tabs":
                nextPageBtn = decision.nextPageButton
                IF nextPageBtn IS NULL:
                    RETURN { status: "reached-end", seenCount: seenKeys.size, steps }
                AWAIT transport.tap(nextPageBtn.center)
            ELSE:
                AWAIT transport.swipe(config.scrollDrag.from, config.scrollDrag.to, config.scrollDrag.durationMs)
            lastActionAt = now()
            steps += 1

        RETURN { status: "max-steps-exceeded", seenCount: seenKeys.size, steps }
```

---

## 3. 通用对象查找与详情页二次核验器（`EntityLocator`）

```pseudocode
STRUCT EntityQuery:
    entityType: "operator" | "weapon" | "lingzi" | "kibo" | "item" | "quest"
    name: string                     // 期望精确名称（如 "别礼"、"祀"、"兰香子"、"来者何人"）
    aliases: string[]                // OCR 常见混淆容错白名单
    avatarAssetId: string?           // 可选头像模板
    expectedOwner: string?           // 可选归属角色（如祀当前装备的武器）
    levelRange: { min?, max? }?

CLASS EntityLocator:
    METHOD locateAndVerify(gameProfile, query) -> LocateResult:
        listConfig = gameProfile.lists.get(query.entityType)
        detailSpec = gameProfile.details.get(query.entityType)

        // 第一阶段：遍历列表/网格筛选候选
        traverseRes = AWAIT traverser.traverse(listConfig, {
            onBatch: ASYNC (frame, items) => {
                candidates = rankCandidates(items, query)  // 结合名称 OCR、头像相似度、等级提示
                IF candidates.length == 0:
                    RETURN { action: "continue" }

                FOR cand IN candidates:
                    // 点击选中候选并等待详情页稳定
                    AWAIT transport.tap(cand.clickPoint)
                    actionDone = now()
                    detailFrame = AWAIT vision.captureFresh(minCapturedAt = actionDone + detailSpec.settleMs)

                    // 第二阶段：详情页强制二次核验身份
                    verified = AWAIT verifyDetailPage(detailFrame, detailSpec, query)
                    IF verified.matched:
                        RETURN { action: "stop", payload: verified }
                    // 若未匹配（例如重名或滑动错位），回退到列表继续尝试下一个候选
                    IF detailSpec.closeButtonOnMismatch:
                        AWAIT transport.tap(detailSpec.closeButtonOnMismatch)
                RETURN { action: "continue" }
            }
        })

        IF traverseRes.status == "stopped-by-visitor":
            RETURN { found: true, verified: true, detail: traverseRes.payload }
        RETURN { found: false, verified: false, reason: traverseRes.status }

    METHOD verifyDetailPage(frame, detailSpec, query) -> DetailSnapshot:
        // 读取详情页身份字段与数值字段（仅裁剪指定 ROI，不做全屏 OCR）
        nameOcr = AWAIT vision.readRoiOcr(frame, detailSpec.nameRoi)
        levelOcr = AWAIT vision.readRoiOcr(frame, detailSpec.levelRoi)
        parsedName = normalizeEntityName(nameOcr.text)
        parsedLevel = parseLevelPair(levelOcr.text)  // 例: "42/60" -> { current: 42, cap: 60 }

        nameMatched = matchesQueryName(parsedName, query.name, query.aliases)
        IF NOT nameMatched:
            RETURN { matched: false, observedName: parsedName }

        extra = {}
        FOR field IN detailSpec.extraFields:  // 如当前装备武器名、星脉结晶库存、突破按钮状态
            extra[field.id] = AWAIT readField(frame, field)

        RETURN {
            matched: true,
            name: parsedName,
            level: parsedLevel.current,
            levelCap: parsedLevel.cap,
            atCap: parsedLevel.current >= parsedLevel.cap,
            extra: extra,
            frameSeq: frame.frameSeq,
            capturedAt: frame.capturedAt
        }
```

---

## 4. 精确增量操作与消费闸门（`SafeIncrementExecutor`）

覆盖：只升 1 级（干员/武器/灵子/奇波）、只制作 1 份（芽针粉末）、精准设定代理/快捷挑战次数（12→1、4 次）、手动 24h 补货确认。

```pseudocode
STRUCT IncrementGuard:
    operation: "level_up" | "craft" | "proxy_battle" | "restock"
    exactDelta: integer              // 例：升级 +1、制作 1 份、代理 1 次
    allowBreakthrough: boolean       // 默认 false
    forbidPaidCurrency: boolean      // 默认 true
    dryRun: boolean                  // 默认 true，显式开启后执行点击

CLASS SafeIncrementExecutor:
    METHOD execute(gameProfile, beforeSnapshot, guard, trace) -> ExecutionReport:
        spec = gameProfile.increments.get(guard.operation)

        // 闸门 1：前置条件检查（满级/材料不足直接安全跳过）
        IF guard.operation == "level_up" AND beforeSnapshot.atCap AND NOT guard.allowBreakthrough:
            RETURN reportSkipped("already-at-level-cap", beforeSnapshot)

        // 进入确认/操作面板并调整精确次数（避免一键满级或默认 12 次）
        AWAIT navigateToAdjustPanel(spec)
        panelFrame = AWAIT vision.captureFresh(minCapturedAt = now() + spec.settleMs)

        // 调整步进器直到预览值精确等于目标增量
        adjusted = AWAIT adjustStepperToExactTarget(panelFrame, spec, beforeSnapshot, guard)
        IF NOT adjusted.ok:
            RETURN reportBlocked(adjusted.reason, adjusted.evidence)

        // 闸门 2：确认页二次校验（预览增量、消耗品白名单、非付费货币）
        preview = AWAIT inspectConfirmPreview(adjusted.frame, spec)
        IF preview.delta != guard.exactDelta:
            RETURN reportBlocked("preview-delta-mismatch", preview)
        IF guard.forbidPaidCurrency AND preview.usesPaidOrForbiddenResource:
            RETURN reportBlocked("forbidden-currency-detected", preview)
        IF NOT preview.materialsSufficient:
            RETURN reportSkipped("insufficient-materials", preview)

        AWAIT trace.record("before-commit", adjusted.frame, { beforeSnapshot, preview })
        IF guard.dryRun:
            RETURN reportDryRun("ready-to-commit", { beforeSnapshot, preview })

        // 闸门 3：单次提交，严禁在结果未明时自动重试
        AWAIT transport.tap(preview.confirmButton.center)
        commitAt = now()

        // 闸门 4：等待新帧并核验实际数值变化
        afterFrame = AWAIT waitForStableResultFrame(spec, minCapturedAt = commitAt + spec.resultSettleMs)
        afterSnapshot = AWAIT readResultSnapshot(afterFrame, spec)
        AWAIT trace.record("after-commit", afterFrame, { afterSnapshot })

        IF verifyOutcomeDelta(beforeSnapshot, afterSnapshot, guard):
            RETURN reportCompleted(beforeSnapshot, afterSnapshot, preview.costs)
        ELSE:
            // 不确定结果直接停止，交高层 AI/人工复查，绝不重发点击
            RETURN reportUncertain("post-commit-value-unconfirmed", { beforeSnapshot, afterSnapshot })
```

---

## 5. 通用领奖循环器（`RewardClaimExecutor`）

覆盖：签到、邮件（一键领取不删邮件）、日常/周常任务、活跃度宝箱、通行证免费档、活动免费赠礼。

```pseudocode
CLASS RewardClaimExecutor:
    // 付费/危险词黑名单：命中即屏蔽点击，防止误买月卡/解锁高级/补签/删邮件
    DEFAULT_FORBIDDEN_PATTERNS = [
        /购买/, /解锁高级/, /充值/, /补签/, /删除/, /一键分解/, /确认支付/, /月卡/, /会员/
    ]
    DEFAULT_CLAIM_PATTERNS = [/一键领取/, /全部领取/, /全部收取/, /可领取/, /^领取$/, /领取奖励/]
    DEFAULT_POPUP_PATTERNS = [/获得物品/, /恭喜获得/, /奖励已发放/, /领取成功/]
    DEFAULT_ALREADY_CLAIMED_PATTERNS = [/已领取/, /已签/, /已勾选/, /暂无附件/, /没有可领取/, /已完成/]

    METHOD claimModule(gameProfile, moduleId, options = {}, trace) -> ClaimReport:
        spec = gameProfile.rewardModules[moduleId]
        IF spec IS NULL:
            RETURN { status: "blocked", moduleId, reason: "missing-reward-module:" + moduleId }

        dryRun = options.dryRun ?? true
        maxRounds = options.maxRounds ?? spec.maxRounds ?? 12
        settleMs = spec.settleMs ?? 500
        claimedRecords = []
        blockedTargets = []
        plannedTargets = []
        sectionIndex = 0
        lastActionAt = 0

        IF spec.entryPoint AND NOT dryRun:
            AWAIT driver.tapPoint(spec.entryPoint, lastFrame)
            lastActionAt = now()

        LOOP round FROM 0 TO maxRounds - 1:
            IF lastActionAt > 0 AND settleMs > 0:
                AWAIT sleep(settleMs)
            frame = AWAIT vision.captureFresh({ minCapturedAt: lastActionAt > 0 ? lastActionAt + settleMs : 0 })
            IF frame.anomaly != "none":
                AWAIT trace.recordFrame("reward-anomaly", frame, { moduleId, anomaly: frame.anomaly })
                RETURN { status: "aborted", moduleId, reason: frame.anomaly, claimedRecords, blockedTargets }

            // 1. 优先处理奖励获得弹窗并留存脱敏证据
            popup = AWAIT detectRewardPopup(frame, spec)
            IF popup.visible:
                claimedRecords.push({ round, type: "popup", text: popup.text, frameSeq: frame.frameSeq })
                AWAIT trace.recordFrame("reward-popup", frame, { moduleId, round, text: popup.text })
                IF dryRun:
                    plannedTargets.push({ round, kind: "dismiss-popup", point: popup.dismissPoint, label: popup.text })
                    BREAK
                AWAIT driver.tapPoint(popup.dismissPoint, frame)
                lastActionAt = now()
                CONTINUE

            // 2. 识别显式可领取目标（OCR 白名单 + 颜色高亮宝箱，绝不把普通红点当可领）
            { safeTargets, rejectedTargets } = AWAIT findClaimableTargets(frame, spec)
            blockedTargets.push(...rejectedTargets)

            IF safeTargets.length == 0:
                // 支持标签切换或滚动翻页；翻页前用 dHash 判底防死循环
                advanced = AWAIT tryAdvanceSection(frame, spec, sectionIndex, dryRun)
                IF advanced.moved:
                    sectionIndex = advanced.nextSectionIndex
                    lastActionAt = now()
                    CONTINUE
                BREAK

            target = safeTargets[0]
            AWAIT trace.recordFrame("reward-target", frame, { moduleId, round, target })
            IF dryRun:
                plannedTargets.push({ round, kind: "claim", point: target.point, label: target.label })
                BREAK

            // 每次只点 1 个目标，点后强制等待新帧以应对列表重排与一键批领
            AWAIT driver.tapPoint(target.point, frame)
            claimedRecords.push({ round, type: "click", label: target.label, point: target.point, frameSeq: frame.frameSeq })
            lastActionAt = now()

        // 3. 终态核验：读取活跃度、已勾选状态或“暂无附件”证据
        finalFrame = AWAIT vision.captureFresh({ minCapturedAt: lastActionAt > 0 ? lastActionAt + settleMs : 0 })
        summary = AWAIT readFinalSummary(finalFrame, spec)
        AWAIT trace.recordFrame("reward-final", finalFrame, { moduleId, summary, claimedRecords, blockedTargets })

        status = resolveFinalClaimStatus({ dryRun, claimedRecords, plannedTargets, blockedTargets, summary })
        RETURN { status, moduleId, claimedRecords, plannedTargets, blockedTargets, summary }

    METHOD claimAllModules(gameProfile, moduleIds, options = {}, trace) -> AggregateClaimReport:
        ids = moduleIds ?? Object.keys(gameProfile.rewardModules ?? {})
        results = []
        FOR moduleId IN ids:
            res = AWAIT claimModule(gameProfile, moduleId, options, trace)
            results.push(res)
            IF res.status == "aborted":
                BREAK
        RETURN { status: aggregateStatus(results), results }
```

---

## 6. AASC 原生战斗引擎与终末地首个适配（`CombatSensor` + `RotationDsl` + `CombatRuntime`，零 `ok-script` 依赖）

```pseudocode
// 传输层输入适配注册表：同一套语义动作无差别驱动本机 Windows 终末地（VirtualDesktop.Server v2）与手机 ADB
INPUT_TRANSPORT_REGISTRY = Map {
    "windows-vd"  => WindowsVdInputAdapter,   // 复用 VirtualDesktop.Server v2 (KeyDown/Up, MouseDown/Up/Move/Relative, Scroll, ReleaseAll)
    "android-adb" => AndroidTouchInputAdapter // 手机触控 ROI 点击 + 虚拟摇杆
}

CLASS CombatSensor:
    // 洁净室实现：全部采用归一化 ROI 像素/HSV 统计与按需小图 OCR，单帧耗时 1~10ms
    METHOD observe(frame, combatProfile) -> CombatFrameObservation:
        // 1. 技力条 0..3 精细浮点进度（终末地：自右向左至多 3 次满格色比 + 1 次部分填充探测）
        skillBar = measureSegmentedBarProgress(frame, combatProfile.skillBarRoi, combatProfile.skillBarColor)

        // 2. 敌方存在性 / 血条红带 / 锁敌金圈（云端压缩场景优先颜色占比）
        enemyHp = measureColorRects(frame, combatProfile.enemyHpRoi, combatProfile.enemyHpHsv)
        targetLocked = measureLockRatio(frame, combatProfile.lockRoi) >= combatProfile.lockMinRatio

        // 3. 队伍槽位（4人/3人）、主控箭头位置、连携/推荐/终结技就绪状态
        currentSlot = detectCurrentSlotMarker(frame, combatProfile.slotArrowRois)
        ultsReady = combatProfile.ultRois.map(roi => detectReadyGlow(frame, roi))
        linkReady = detectReadyGlow(frame, combatProfile.linkSkillRoi)
        recommendReady = detectReadyGlow(frame, combatProfile.recommendSkillRoi)

        // 4. 顶部“离目标太远”白字几何签名（无需 OCR）
        tooFar = matchWhiteTextBandGeometry(frame, combatProfile.tooFarRoi)

        // 5. 结算页检测（优先于脱战判定）
        settlement = matchAnyMarker(frame, combatProfile.settlementMarkers)

        RETURN {
            frameSeq: frame.frameSeq, capturedAt: frame.capturedAt,
            skillBar, enemyPresent: enemyHp.count > 0, targetLocked,
            currentSlot, ultsReady, linkReady, recommendReady, tooFar, settlement
        }

CLASS RotationDslEngine:
    // 数据驱动条件排轴引擎（零硬编码角色 if-else，支持终末地冷/热启动循环轴）
    // 规则示例: [{ when: "linkReady", action: "combat.link" },
    //           { when: "ultReady(slot)", action: "combat.ult(slot)" },
    //           { when: "skillBar >= 1.0", action: "combat.skill(nextSlot)" },
    //           { when: "tooFar", action: "combat.approach" },
    //           { when: "always", action: "combat.normal_attack" }]
    METHOD decide(obs, state, clock, rules) -> SemanticAction:
        FOR rule IN rules:
            IF evaluateRestrictedCondition(rule.when, { obs, state, clock }):
                RETURN resolveSemanticAction(rule.action, obs, state)
        RETURN { type: "combat.normal_attack", count: 1 }

CLASS CombatRuntime:
    METHOD runBattle(combatProfile, combatGoal, trace) -> CombatReport:
        clock = new FreezeAwareClock()
        state = new CombatStateTracker({
            enterStrictFrames: 2,
            exitGraceMs: combatProfile.exitGraceMs,       // 本机 PC 1500ms / 云游 3000ms
            retargetSettleMs: combatProfile.retargetSettleMs
        })
        mapper = new InputActionMapper(combatProfile.inputProfile, transport)
        sensor = new CombatSensor(vision)
        dsl = new RotationDslEngine()
        dryRun = combatGoal.dryRun ?? true

        TRY:
            LOOP WHILE clock.elapsed() < combatGoal.timeoutMs:
                frame = AWAIT vision.captureFresh(minCapturedAt = lastActionAt)
                IF frame.anomaly != "none":
                    RETURN { status: "aborted", reason: frame.anomaly }

                obs = sensor.observe(frame, combatProfile)
                IF obs.settlement.matched:
                    evidence = AWAIT readSettlementEvidence(frame, combatProfile)
                    AWAIT trace.record("combat-settlement", frame, evidence)
                    RETURN { status: "completed", settlement: evidence }

                phase = state.update(obs, clock)
                IF phase == "OUT_OF_COMBAT":
                    BREAK
                IF phase == "UNCERTAIN":
                    AWAIT sleep(combatProfile.pollIntervalMs)
                    CONTINUE

                // 锁敌防振荡保护
                IF combatProfile.autoLock AND NOT obs.targetLocked AND clock.since(lastLockAt) >= state.retargetSettleMs:
                    action = { type: "combat.lock_target" }
                    lastLockAt = clock.now()
                ELSE:
                    action = dsl.decide(obs, state, clock, combatProfile.rotationRules)

                IF dryRun:
                    AWAIT trace.record("combat-dryrun-step", frame, { obs, plannedAction: action })
                    IF state.dryRunSteps >= combatGoal.maxDryRunSteps:
                        RETURN { status: "dry-run-ok", plannedAction: action }
                ELSE:
                    AWAIT mapper.dispatch(action)
                    lastActionAt = now()

                AWAIT sleep(combatProfile.pollIntervalMs)

            RETURN { status: "ended-without-settlement", reason: state.endReason }
        FINALLY:
            // 无论正常退出、超时还是异常，必须强制释放所有按住的键鼠防止卡键
            IF NOT dryRun:
                AWAIT transport.releaseAll()
```

---

## 7. 会话守护器与高层目标编排器（`SessionGuard` + `GoalOrchestrator`）

```pseudocode
// 表驱动高层目标分派器（杜绝大段 if-else）
GOAL_HANDLERS = Map {
    "locate_entity"            => handleLocateEntity,
    "upgrade_entity_once"      => handleUpgradeEntityOnce,
    "upgrade_equipped_once"    => handleUpgradeEquippedOnce,
    "craft_exact_count"        => handleCraftExactCount,
    "claim_rewards"            => handleClaimRewards,
    "ensure_session"           => handleEnsureSession,
    "shutdown_session"         => handleShutdownSession,
    "run_combat"               => handleRunCombat,
    "run_dungeon_combat"       => handleRunCombat
}

CLASS SessionGuard:
    // 状态恢复策略表：按异常/状态类型表驱动分发，杜绝大段 if-else
    RECOVERY_TABLE = Map {
        "screen-off"      => ASYNC (ctx) => { AWAIT adb.wakeup(); AWAIT sleep(ctx.wakeSettleMs); RETURN { action: "retry" } },
        "cloud-queue"     => ASYNC (ctx) => { AWAIT sleep(ctx.queuePollMs); RETURN { action: "wait-queue", queueInfo: ctx.classification.detail } },
        "loading"         => ASYNC (ctx) => { AWAIT sleep(ctx.loadingPollMs); RETURN { action: "wait" } },
        "known-popup"     => ASYNC (ctx) => { AWAIT dismissKnownPopup(ctx); RETURN { action: "retry" } },
        "red-dot-black"   => ASYNC ()    => { RETURN { action: "abort-handoff", reason: "red-dot-black" } },
        "black-screen"    => ASYNC ()    => { RETURN { action: "abort-handoff", reason: "black-screen" } },
        "auth-required"   => ASYNC ()    => { RETURN { action: "handoff-human", reason: "auth-required" } },
        "paid-prompt"     => ASYNC ()    => { RETURN { action: "handoff-human", reason: "paid-prompt" } },
        "game-running"    => ASYNC ()    => { RETURN { action: "handoff-human", reason: "game-session-already-running" } }
    }

    // 结束会话策略表：按游戏平台区分强停复查 / 浏览器退回启动页 / 保留客户端
    SHUTDOWN_TABLE = Map {
        "adb-force-stop"   => ASYNC (profile) => AWAIT adb.forceStopAndVerify(profile.packageName, profile.shutdown),
        "browser-cloud-exit" => ASYNC (profile, ctx) => AWAIT exitBrowserCloudMenu(profile, ctx),
        "keep-client"      => ASYNC (profile) => ({ stopped: false, preserved: true, reason: "keep-client-configured" }),
        "none"             => ASYNC () => ({ stopped: false, reason: "no-shutdown-required" })
    }

    METHOD ensureReady(gameProfile, options = {}, trace) -> GuardReport:
        spec = gameProfile.session ?? {}
        maxChecks = options.maxChecks ?? spec.maxChecks ?? 12
        events = []

        LOOP check FROM 0 TO maxChecks - 1:
            // 1. 安卓息屏前置检测：仅用 KEYCODE_WAKEUP 唤醒，不按电源键
            IF gameProfile.platform == "android-adb" AND adb != NULL:
                screenOn = AWAIT adb.isScreenOn()
                IF NOT screenOn:
                    res = AWAIT RECOVERY_TABLE.get("screen-off")(ctx)
                    events.push({ check, state: "screen-off", res })
                    CONTINUE

            // 2. 抓新鲜帧并先检渲染异常（黑屏/黑底红点）
            frame = AWAIT vision.captureFresh({ minCapturedAt: lastActionAt })
            IF frame.anomaly != "none":
                AWAIT trace.recordFrame("session-anomaly", frame, { anomaly: frame.anomaly })
                res = AWAIT RECOVERY_TABLE.get(frame.anomaly)(ctx)
                RETURN { status: res.action, reason: res.reason, events, frameSeq: frame.frameSeq }

            // 3. 按优先级表分类当前画面（认证/付费 > 运行冲突 > 排队 > 加载 > 已知无害弹窗 > 就绪）
            classification = AWAIT classifyFrame(frame, spec)
            events.push({ check, state: classification.state, detail: classification.detail })
            IF classification.state == "ready":
                RETURN { status: "ready", reason: "session-ready", events, frameSeq: frame.frameSeq, frame }

            handler = RECOVERY_TABLE.get(classification.state)
            IF handler IS NULL:
                RETURN { status: "handoff-ai", reason: "unknown-session-state:" + classification.state, events }

            res = AWAIT handler({ frame, classification, spec, dryRun: options.dryRun ?? true, trace })
            IF res.action == "abort-handoff" OR res.action == "handoff-human" OR res.action == "dry-run":
                RETURN { status: res.action, reason: res.reason ?? classification.state, events, detail: classification.detail }
            lastActionAt = now()

        RETURN { status: "timeout", reason: "session-guard-max-checks-exceeded", events }

    METHOD shutdown(gameProfile, options = {}, trace) -> ShutdownReport:
        mode = gameProfile.shutdown?.mode ?? "none"
        strategy = SHUTDOWN_TABLE.get(mode)
        IF strategy IS NULL:
            RETURN { status: "blocked", reason: "unsupported-shutdown-mode:" + mode }
        IF (options.dryRun ?? true) AND mode != "keep-client" AND mode != "none":
            RETURN { status: "dry-run", mode, packageName: gameProfile.packageName }
        result = AWAIT strategy(gameProfile, { driver, vision, adb, trace })
        RETURN { status: result.stopped OR result.preserved ? "completed" : "uncertain", mode, ...result }

CLASS GoalOrchestrator:
    METHOD executeGoal(goal) -> GoalResult:
        handler = GOAL_HANDLERS.get(goal.kind)
        IF handler IS NULL:
            RETURN { status: "handoff-ai", reason: "unsupported-goal-kind:" + goal.kind }
        profile = goal.profile ?? profiles.get(goal.gameId)
        trace = traceRecorder.beginSession(goal, { redactionPolicy: profile.screenshotExport })
        TRY:
            IF goal.ensureSession == true AND sessionGuard != NULL:
                guardRes = AWAIT sessionGuard.ensureReady(profile, goal.sessionOptions, trace)
                IF guardRes.status != "ready":
                    RETURN { status: "handoff-ai", reason: "session-not-ready:" + guardRes.reason, guard: guardRes, traceDir: trace.dir }

            result = AWAIT handler(goal, profile, trace)
            RETURN { ...result, traceDir: trace.dir }
        CATCH error:
            RETURN { status: "handoff-ai", reason: error.message, traceDir: trace.dir }
        FINALLY:
            AWAIT trace.finalize()
```
