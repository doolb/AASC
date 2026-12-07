# 通用纯 JS 方向场全四边重拓扑实现规格（伪代码）

与以下源码保持同步：
- `web/contour-lab-3d/universal-repair.js`
- `web/contour-lab-3d/quad-remesh.js`
- `web/contour-lab-3d/engine.js`（`processLow` / `universalQuadRemesh`）
- `web/contour-lab-3d/low-only.js` / `low-only.html` / `build.mjs`

---

## 1. 通用网格清洗与多壳体隔离（`universal-repair.js`）

```text
FUNCTION repairAndSplit(rawMesh, options):
    # 1. 复制并三角化，不修改原输入
    mesh = copyAndTriangulate(rawMesh)
    diag = bounds(mesh).diagonal
    weldEps = diag * (options.weldTolerance ?? 1e-6)
    areaEps = diag * diag * 1e-14

    # 2. 空间哈希焊接重合顶点 + 移除退化面与重复面
    mesh = weldVerticesByGrid(mesh, weldEps)
    mesh = filterDegenerateAndDuplicateFaces(mesh, areaEps)

    # 3. 剥离非流形边多余面（每条无向边保留面积最大的前 2 个面）
    mesh, droppedNonManifold = pruneNonManifoldEdgeFaces(mesh)

    # 4. 拆分非流形顶点扇（同一顶点不连通的面扇复制为独立顶点）
    mesh, splitVertices = splitNonManifoldVertexFans(mesh)

    # 5. 按边邻接拆分连通壳体，并在每个壳体内执行容错定向
    components = extractFaceComponents(mesh)
    shells = []
    FOR comp IN components:
        subMesh = compactSubMesh(mesh, comp.faces)
        # BFS 传播朝向；若遇到 Möbius / 局部翻转冲突，标记冲突边并沿边切开
        orientedShell, cutEdges = orientWithSeamSplit(subMesh)
        IF orientedShell.faces.length == 0:
            CONTINUE
        # 封闭壳体若带符号体积 < 0，统一反转朝向
        IF isClosed(orientedShell) AND signedVolume(orientedShell) < 0:
            reverseAllFaces(orientedShell)
        shells.push({
            mesh: orientedShell,
            area: computeArea(orientedShell),
            audit: audit(orientedShell),
            cutEdges: cutEdges
        })

    RETURN { shells, report }
```

---

## 2. 纯 JS 4-RoSy 方向场 + 4-PoSy 位置场全四边重拓扑（`quad-remesh.js`）

```text
FUNCTION remeshShell(shellMesh, targetQuads, options, progress):
    # 0. 构建原壳体 BVH（用于最终精确表面回投）
    sourceBVH = buildTriangleBVH(shellMesh)
    diag = bounds(shellMesh).diagonal
    totalArea = computeArea(shellMesh)

    # 1. 对超大壳体构建分析副本（≤ maxWorkingFaces，默认 16000）
    workMesh = shellMesh
    IF workMesh.faces.length > options.maxWorkingFaces:
        workMesh = fastQEM(workMesh, options.maxWorkingFaces, diag)

    # 2. 提取顶点法线、切平面基 (t1, t2)、硬边（二面角 >= creaseAngle）与开放边界
    topo = buildVertexAdjacency(workMesh)
    vNormals = computeAreaWeightedVertexNormals(workMesh)
    features = detectCreaseAndBoundaryFeatures(workMesh, topo, options.creaseAngle)

    # 3. 初始化 4-RoSy 方向场 O[v]（切平面内单位向量）
    #    - 边界顶点与硬边顶点：锁定切向为特征边方向
    #    - 内部平滑顶点：使用局部邻域主曲率方向估计初始化
    orient = initOrientationField(workMesh, topo, vNormals, features)

    # 4. 外在 4-RoSy Gauss-Seidel 迭代平滑（默认 12 轮）
    FOR iter IN 1..options.orientIterations:
        FOR v IN 0..V-1:
            IF features.lockedDir[v]:
                CONTINUE
            sumVec = [0, 0, 0]
            FOR u IN topo.neighbors[v]:
                # 将邻接方向 O[u] 投影到 v 的切平面，并取 4 重对称最接近分支
                bestDir = bestRoSyMatch(orient[u], vNormals[u], orient[v], vNormals[v])
                weight = edgeWeight(v, u) * (features.lockedDir[u] ? 4.0 : 1.0)
                sumVec += bestDir * weight
            orient[v] = normalize(projectToTangent(sumVec, vNormals[v]))

    # 5. 计算目标步长 h 与 4-PoSy 位置场迭代
    #    严格全四边模式预留 1 次局部整理开销或按步长缩放系数微调
    scale = sqrt(totalArea / max(4, targetQuads))
    pos = initPositionField(workMesh)   # 初始为顶点坐标本身

    FOR iter IN 1..options.positionIterations:
        FOR v IN 0..V-1:
            sumPos = [0, 0, 0]; wSum = 0
            FOR u IN topo.neighbors[v]:
                # 在 v 的局部正交标架 (orient[v], cross(n[v], orient[v])) 中
                # 将 pos[u] 按步长 scale 寻找最接近 pos[v] 的整数格点偏移
                aligned = bestPoSyMatch(pos[u], orient[u], vNormals[u], pos[v], orient[v], vNormals[v], scale)
                w = edgeWeight(v, u)
                sumPos += aligned * w
                wSum += w
            # 投影回顶点切平面，并约束在原顶点半步长球内避免漂移
            nextP = projectToTangentPoint(sumPos / wSum, workMesh.vertices[v], vNormals[v])
            IF features.isCorner[v]:
                nextP = workMesh.vertices[v]
            ELSE IF features.onCreaseOrBoundary[v]:
                nextP = projectToFeatureLine(nextP, workMesh.vertices[v], features.dir[v])
            pos[v] = clampOffset(nextP, workMesh.vertices[v], scale * 0.75)

    # 6. 方向场感知的流形坍缩 + 4-RoSy 感知 Blossom 四边配对
    #    - 间距 >= 0.45 步长的主要结构角点锁定；< 0.45 步长的细碎折角允许高代价归并
    #    - 仅允许满足 link condition 且不翻面的流形边坍缩
    collapsed = collapseToFieldGrid(workMesh, info, orient, pos, scale, targetQuads * 2)
    extracted = fieldAlignedQuadPair(collapsed, options.creaseAngle)

    # 7. 严格全四边整理（若 options.strictQuads 为 true 且存在非四边面）
    #    按 1/3.2 预估倍率重跑并执行一致四边化，使最终全四边面数贴近目标
    IF options.strictQuads AND hasNonQuads(extracted):
        extracted = runSinglePass(max(4, round(targetQuads / 3.2)), subdivide=True)

    # 8. 若场提取失败或未通过流形审计，执行无硬编码的通用 QEM + Blossom + 一致四边化兜底
    IF NOT audit(extracted).valid:
        extracted = fallbackQuadRemesh(shellMesh, targetQuads, options)

    # 9. BVH 原表面回投 + 切向拉普拉斯公平化（保护硬边与边界，逐点防翻面）
    fitted = fairAndProjectToSource(extracted, sourceBVH, options.creaseAngle, options.fairIterations)
    fitted = orient(fitted)
    RETURN fitted
```

---

## 3. 多壳体汇总与 `processLow` 接入（`engine.js` & `low-only.js`）

```text
FUNCTION universalQuadRemesh(rawMesh, options, progress):
    signature = fingerprint(rawMesh)
    repaired = universalRepair.repairAndSplit(rawMesh, options)
    totalArea = sum(shell.area FOR shell IN repaired.shells)
    targetQuads = options.targetQuads ?? floor(options.lowTriangleBudget / 2)

    # 按壳体面积分配四边面预算（小壳体至少分配 6 个四边面）
    allocations = allocateQuadBudget(repaired.shells, targetQuads)
    remeshedShells = []
    FOR (shell, qBudget) IN zip(repaired.shells, allocations):
        quadMesh = quadRemesh.remeshShell(shell.mesh, qBudget, options, progress)
        remeshedShells.push(quadMesh)

    merged = mergeShellMeshes(remeshedShells)

    # 若调用方要求严格不超三角面预算（如兼容旧 processLow(raw, budget) 回归）
    IF NOT options.allowBudgetFloat AND countTriangles(merged) > options.lowTriangleBudget:
        # 使用收缩步长重跑一次，仍超限则走通用无硬编码低预算路径
        merged = fitWithinStrictTriangleBudget(repaired.shells, merged, options, progress)

    ASSERT fingerprint(rawMesh) == signature
    RETURN { mesh: merged, report: buildRemeshReport(rawMesh, merged, repaired.report) }
```

---

## 4. QuadriFlow C++ 本地 HTTP 后端服务（`server/quadriflow-server.mjs`）

```text
ENDPOINT GET /health:
    RETURN { ok: true, engine: "quadriflow", binaryExists: exists(QUADRIFLOW_BIN), binaryPath: QUADRIFLOW_BIN }

ENDPOINT POST /api/remesh:
    BODY = { mesh: { vertices, faces }, targetQuads, preserveSharp, minCostFlow, creaseAngle }
    ASSERT mesh.vertices.length > 0 AND mesh.faces.length > 0
    repaired = universalRepair.repairAndSplit(mesh)
    budgets = allocateQuadBudget(repaired.shells, targetQuads)
    outShells = []
    tmpDir = mkdtemp("quadriflow-")
    TRY:
        FOR (i, shell, qBudget) IN enumerate(repaired.shells, budgets):
            inObj = tmpDir + "/in_" + i + ".obj"
            outObj = tmpDir + "/out_" + i + ".obj"
            writeSimpleOBJ(inObj, shell.mesh)
            args = ["-i", inObj, "-o", outObj, "-f", String(qBudget)]
            IF preserveSharp: args.push("-sharp")
            IF minCostFlow: args.push("-mcf")
            res = execFile(QUADRIFLOW_BIN, args, timeout=120000)
            IF res.ok AND exists(outObj):
                parsed = parseOBJ(readFile(outObj))
                oriented = orient(parsed)
                IF audit(oriented).valid:
                    outShells.push(oriented)
                    CONTINUE
            # 单壳体 QuadriFlow 异常或拓扑非法时，降级至纯 JS 方向场兜底
            outShells.push(quadRemesh.remeshShell(shell.mesh, qBudget, { creaseAngle, strictQuads: true }))
        merged = universalRepair.mergeShells(outShells)
        health = audit(merged)
        error = measure(mesh, merged)
        stats = quadStats(merged)
        RETURN { ok: true, mesh: merged, audit: health, error, quadStats: stats, repairReport: repaired.report }
    FINALLY:
        rmrf(tmpDir)
```

