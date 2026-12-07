# 通用增强版 CSI 低模实现规格（伪代码）

与以下源码保持同步：
- `web/contour-lab-3d/csi-partition.js`
- `web/contour-lab-3d/engine.js`（`universalCSILow` / `processLow`）
- `web/contour-lab-3d/low-only.html` / `low-only.js`

---

## 1. 通用几何结构分区（`csi-partition.js`）

```text
FUNCTION detectUniversalBoundary(shellMesh, options, progress):
    # 1. 优先运行原版面积比 + 曲率差四档检测（保留原 CSI 基准模型 100% 一致效果）
    native = E.detect(shellMesh, options, progress)
    midLevel = native.levels[2]
    IF midLevel AND midLevel.groupCount >= 2 AND midLevel.accepted.length >= 6:
        RETURN { boundary: native, mode: 'native-area-curvature' }

    # 2. 原检测分区不足（如均匀雕刻模/硬表面/光滑有机体），启用纯几何结构分区
    t = E.topology(shellMesh)
    creaseCos = cos((options.creaseAngle ?? 35) * PI / 180)
    creaseEdges = Set()
    FOR (ek, e) IN t.edges:
        IF e.faces.length == 2:
            IF dot(t.data[e.faces[0]].normal, t.data[e.faces[1]].normal) < creaseCos:
                creaseEdges.add(ek)

    # 3. 沿硬边做连通分组；若未形成有效多分组，使用面积加权法向聚类分区
    groups = floodFillGroups(shellMesh, t, creaseEdges)
    IF countUnique(groups) < 2:
        groups = clusterNormalsIntoRegions(shellMesh, t, targetRegions=6)
        groups = smoothRegionLabels(shellMesh, t, groups, passes=2)
        groups = enforceConnectedGroups(shellMesh, t, groups)

    # 4. 提取所有跨组共享边作为结构边界，组装为与 E.detect 同构的 4 档边界对象
    accepted = extractInterGroupEdges(t, groups)
    levelData = { division: 16, accepted, unknown: [], metrics: {}, groups, groupCount: countUnique(groups) }
    syntheticBoundary = {
        levels: [levelData, levelData, levelData, levelData],
        curvature: native.curvature,
        sourceFingerprint: E.fingerprint(shellMesh),
        candidateCount: accepted.length,
        geometricFallback: true
    }
    RETURN { boundary: syntheticBoundary, mode: 'geometric-partition' }
```

---

## 2. 结构保留的分块省面回退（`csi-partition.js`）

```text
FUNCTION structuredPatchSimplify(shellMesh, groups, boundaryEdges, targetTris, options):
    # 1. 找出分区交汇角点（关联 >= 3 条结构边界边或明显转角）并锁定
    lockedCorners = detectJunctionCorners(shellMesh, boundaryEdges)

    # 2. 使用带 faceGroups 的拓扑约束 QEM：
    #    - 仅允许同分区内部或同一共享边界链上收线，大平面/缓曲面强省面
    #    - seamWeight > 1 保护结构轮廓线不被拉歪
    simplified = E.simplify(shellMesh, targetTris, lockedCorners, {
        faceGroups: groups,
        seamWeight: 3.0,
        normalLimit: 65,
        maxError: 0.08
    })

    # 3. 仅在同分区内部执行 Blossom 最大匹配四边化（禁止跨结构边合并）
    canPair = (a, b) => simplified.faceGroups[a] == simplified.faceGroups[b]
    quadMixed = E.matchQuads(simplified, options.creaseAngle ?? 35, 4.5, canPair)
    quadMixed.csiPatchGroups = mapGroupsToFaces(quadMixed)
    RETURN E.orient(quadMixed)
```

---

## 3. 多壳体通用 CSI 入口（`engine.js` -> `processLow`）

```text
FUNCTION universalCSILow(rawMesh, triangleBudget, progress, runOptions):
    original = validate(rawMesh)
    signature = fingerprint(rawMesh)
    repaired = universalRepair.repairAndSplit(original)
    allocations = allocateTriangleBudgetByArea(repaired.shells, triangleBudget)

    outShells = []
    FOR (shell, budget) IN zip(repaired.shells, allocations):
        work = shell.mesh.faces.length > 30000 ? orient(fastQEM(shell.mesh, 30000, diag)) : shell.mesh
        part = csiPartition.detectUniversalBoundary(work, options, progress)
        guides = analyzeBoundaryGuides(work, part.boundary, options, progress)
        TRY:
            mesh = csiLow(work, guides, { ...options, lowTriangleBudget: budget }, progress)
        CATCH err:
            # 复杂拓扑或超预算时，走结构分区保护的大面省面回退，仍超预算再交 low-budget.js
            mesh = csiPartition.structuredPatchSimplify(work, part.groups, part.accepted, budget, options)
            IF audit(mesh).triangles > budget OR NOT audit(mesh).valid:
                mesh = lowBudget.generate(work, work, budget, progress)
        outShells.push(mesh)

    merged = universalRepair.mergeShells(outShells)
    applyAutoSmooth(merged, 60)
    ASSERT audit(merged).valid AND fingerprint(rawMesh) == signature
    RETURN merged
```
