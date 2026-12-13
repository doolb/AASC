package com.aasc.display.vision.ocr

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/**
 * DB 检测结果后处理：概率图二值化、2x2 膨胀、连通域边界提取、
 * 凸包与最小外接旋转矩形（Rotating Calipers）、均值打分、扩张和坐标还原。
 * 纯 Kotlin 实现，零 OpenCV 依赖且可在 JVM 单元测试直接执行。
 */
object DbPostProcessor {
    private const val THRESHOLD = 0.3f
    private const val BOX_THRESHOLD = 0.5
    private const val UNCLIP_RATIO = 1.6f
    private const val MIN_SIDE = 3.0
    private const val MAX_CANDIDATES = 1000

    fun extractBoxes(
        probabilityMap: FloatArray,
        mapWidth: Int,
        mapHeight: Int,
        originalWidth: Int,
        originalHeight: Int
    ): List<List<OcrPoint>> {
        require(mapWidth > 0 && mapHeight > 0) { "检测概率图尺寸必须大于零" }
        require(probabilityMap.size >= mapWidth * mapHeight) { "检测概率图数据长度不足" }

        val total = mapWidth * mapHeight
        // 1. 二值化 + 2x2 膨胀（与 OpenCV Mat.ones(2,2) anchor=(1,1) 等价）
        val rawBinary = ByteArray(total) { idx -> if (probabilityMap[idx] > THRESHOLD) 1 else 0 }
        val dilated = ByteArray(total)
        for (y in 0 until mapHeight) {
            val row = y * mapWidth
            val prevRow = if (y > 0) (y - 1) * mapWidth else row
            for (x in 0 until mapWidth) {
                val px = if (x > 0) x - 1 else x
                if (rawBinary[row + x] != 0.toByte() ||
                    rawBinary[row + px] != 0.toByte() ||
                    rawBinary[prevRow + x] != 0.toByte() ||
                    rawBinary[prevRow + px] != 0.toByte()
                ) {
                    dilated[row + x] = 1
                }
            }
        }

        // 2. 8-邻域连通域 BFS 提取每个文字块的边界像素集合
        val visited = ByteArray(total)
        val queue = IntArray(total)
        val boxes = mutableListOf<List<OcrPoint>>()
        var candidateCount = 0

        for (startY in 0 until mapHeight) {
            if (candidateCount >= MAX_CANDIDATES) break
            val startRow = startY * mapWidth
            for (startX in 0 until mapWidth) {
                val startIdx = startRow + startX
                if (dilated[startIdx] == 0.toByte() || visited[startIdx] != 0.toByte()) continue
                if (candidateCount >= MAX_CANDIDATES) break

                var head = 0
                var tail = 0
                queue[tail++] = startIdx
                visited[startIdx] = 1
                val boundaryX = ArrayList<Int>(64)
                val boundaryY = ArrayList<Int>(64)

                while (head < tail) {
                    val idx = queue[head++]
                    val cx = idx % mapWidth
                    val cy = idx / mapWidth
                    var isBoundary = cx == 0 || cy == 0 || cx == mapWidth - 1 || cy == mapHeight - 1

                    val minNy = max(0, cy - 1)
                    val maxNy = min(mapHeight - 1, cy + 1)
                    val minNx = max(0, cx - 1)
                    val maxNx = min(mapWidth - 1, cx + 1)
                    for (ny in minNy..maxNy) {
                        val nRow = ny * mapWidth
                        for (nx in minNx..maxNx) {
                            if (nx == cx && ny == cy) continue
                            val nIdx = nRow + nx
                            if (dilated[nIdx] == 0.toByte()) {
                                if (nx == cx || ny == cy) isBoundary = true
                            } else if (visited[nIdx] == 0.toByte()) {
                                visited[nIdx] = 1
                                queue[tail++] = nIdx
                            }
                        }
                    }
                    if (isBoundary) {
                        boundaryX.add(cx)
                        boundaryY.add(cy)
                    }
                }

                candidateCount++
                if (tail < MIN_SIDE * MIN_SIDE || boundaryX.size < 4) continue
                val box = toBox(boundaryX, boundaryY, probabilityMap, mapWidth, mapHeight, originalWidth, originalHeight)
                if (box != null) boxes.add(box)
            }
        }

        return boxes.sortedWith(
            compareBy<List<OcrPoint>> { points -> points.minOf { it.y } / 10f }
                .thenBy { points -> points.minOf { it.x } }
        )
    }

    private fun toBox(
        xs: ArrayList<Int>,
        ys: ArrayList<Int>,
        probabilityMap: FloatArray,
        mapWidth: Int,
        mapHeight: Int,
        originalWidth: Int,
        originalHeight: Int
    ): List<OcrPoint>? {
        val hull = convexHull(xs, ys)
        if (hull.size < 3) return null
        val rect = minAreaRect(hull) ?: return null
        if (min(rect.width, rect.height) < MIN_SIDE) return null
        val ordered = OcrGeometry.orderClockwise(rect.corners)
        if (scoreBox(probabilityMap, ordered, mapWidth, mapHeight) < BOX_THRESHOLD) return null
        return expandAroundCenter(ordered).map { point ->
            OcrPoint(
                point.x.coerceIn(0f, (mapWidth - 1).toFloat()) / mapWidth * originalWidth,
                point.y.coerceIn(0f, (mapHeight - 1).toFloat()) / mapHeight * originalHeight
            )
        }
    }

    private data class MinRect(val corners: List<OcrPoint>, val width: Double, val height: Double)

    // Andrew 单调链凸包算法 O(n log n)
    private fun convexHull(xs: ArrayList<Int>, ys: ArrayList<Int>): List<OcrPoint> {
        val n = xs.size
        val indices = IntArray(n) { it }.sortedWith { a, b ->
            val dx = xs[a] - xs[b]
            if (dx != 0) dx else ys[a] - ys[b]
        }
        val hull = ArrayList<OcrPoint>(n)
        for (idx in indices) {
            val p = OcrPoint(xs[idx].toFloat(), ys[idx].toFloat())
            while (hull.size >= 2 && cross(hull[hull.size - 2], hull[hull.size - 1], p) <= 0.0) {
                hull.removeAt(hull.size - 1)
            }
            hull.add(p)
        }
        val lowerSize = hull.size + 1
        for (i in indices.size - 2 downTo 0) {
            val idx = indices[i]
            val p = OcrPoint(xs[idx].toFloat(), ys[idx].toFloat())
            while (hull.size >= lowerSize && cross(hull[hull.size - 2], hull[hull.size - 1], p) <= 0.0) {
                hull.removeAt(hull.size - 1)
            }
            hull.add(p)
        }
        if (hull.size > 1) hull.removeAt(hull.size - 1)
        return hull
    }

    private fun cross(o: OcrPoint, a: OcrPoint, b: OcrPoint): Double =
        (a.x - o.x).toDouble() * (b.y - o.y).toDouble() - (a.y - o.y).toDouble() * (b.x - o.x).toDouble()

    // 凸包每条边投影求精确最小面积外接矩形
    private fun minAreaRect(hull: List<OcrPoint>): MinRect? {
        val m = hull.size
        var bestArea = Double.POSITIVE_INFINITY
        var bestRect: MinRect? = null
        for (i in 0 until m) {
            val p0 = hull[i]
            val p1 = hull[(i + 1) % m]
            val ex = (p1.x - p0.x).toDouble()
            val ey = (p1.y - p0.y).toDouble()
            val len = hypot(ex, ey)
            if (len < 1e-6) continue
            val ux = ex / len
            val uy = ey / len
            val vx = -uy
            val vy = ux

            var minU = Double.POSITIVE_INFINITY
            var maxU = Double.NEGATIVE_INFINITY
            var minV = Double.POSITIVE_INFINITY
            var maxV = Double.NEGATIVE_INFINITY
            for (pt in hull) {
                val u = pt.x * ux + pt.y * uy
                val v = pt.x * vx + pt.y * vy
                if (u < minU) minU = u
                if (u > maxU) maxU = u
                if (v < minV) minV = v
                if (v > maxV) maxV = v
            }
            val w = maxU - minU
            val h = maxV - minV
            val area = w * h
            if (area < bestArea) {
                bestArea = area
                val c0 = OcrPoint((minU * ux + minV * vx).toFloat(), (minU * uy + minV * vy).toFloat())
                val c1 = OcrPoint((maxU * ux + minV * vx).toFloat(), (maxU * uy + minV * vy).toFloat())
                val c2 = OcrPoint((maxU * ux + maxV * vx).toFloat(), (maxU * uy + maxV * vy).toFloat())
                val c3 = OcrPoint((minU * ux + maxV * vx).toFloat(), (minU * uy + maxV * vy).toFloat())
                bestRect = MinRect(listOf(c0, c1, c2, c3), w, h)
            }
        }
        return bestRect
    }

    private fun expandAroundCenter(points: List<OcrPoint>): List<OcrPoint> {
        val centerX = points.map { it.x }.average().toFloat()
        val centerY = points.map { it.y }.average().toFloat()
        return points.map { point ->
            OcrPoint(centerX + (point.x - centerX) * UNCLIP_RATIO, centerY + (point.y - centerY) * UNCLIP_RATIO)
        }
    }

    // 凸四边形包围盒内逐像素点在多边形内判定并计算概率均值（等价 fillPoly + Core.mean）
    private fun scoreBox(probabilityMap: FloatArray, points: List<OcrPoint>, mapWidth: Int, mapHeight: Int): Double {
        val clipped = points.map {
            OcrPoint(
                it.x.coerceIn(0f, (mapWidth - 1).toFloat()),
                it.y.coerceIn(0f, (mapHeight - 1).toFloat())
            )
        }
        val minX = floor(clipped.minOf { it.x }.toDouble()).toInt().coerceIn(0, mapWidth - 1)
        val maxX = ceil(clipped.maxOf { it.x }.toDouble()).toInt().coerceIn(0, mapWidth - 1)
        val minY = floor(clipped.minOf { it.y }.toDouble()).toInt().coerceIn(0, mapHeight - 1)
        val maxY = ceil(clipped.maxOf { it.y }.toDouble()).toInt().coerceIn(0, mapHeight - 1)

        var sum = 0.0
        var count = 0
        for (y in minY..maxY) {
            val row = y * mapWidth
            val py = y.toDouble()
            for (x in minX..maxX) {
                if (pointInPolygon(x.toDouble(), py, clipped)) {
                    sum += probabilityMap[row + x]
                    count++
                }
            }
        }
        return if (count > 0) sum / count else 0.0
    }

    private fun pointInPolygon(px: Double, py: Double, poly: List<OcrPoint>): Boolean {
        var inside = false
        var j = poly.size - 1
        for (i in poly.indices) {
            val xi = poly[i].x.toDouble()
            val yi = poly[i].y.toDouble()
            val xj = poly[j].x.toDouble()
            val yj = poly[j].y.toDouble()
            val intersects = ((yi > py) != (yj > py)) &&
                (px < (xj - xi) * (py - yi) / (yj - yi) + xi)
            if (intersects) inside = !inside
            j = i
        }
        return inside
    }
}
