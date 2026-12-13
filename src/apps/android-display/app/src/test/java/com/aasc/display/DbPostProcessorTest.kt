package com.aasc.display.vision.ocr

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DbPostProcessorTest {

    @Test
    fun 纯Kotlin_DbPostProcessor提取水平文字块并还原原图坐标() {
        val mapW = 64
        val mapH = 64
        val map = FloatArray(mapW * mapH)
        // 绘制一个高概率矩形文字块 x in [12..44], y in [20..30]
        for (y in 20..30) {
            for (x in 12..44) {
                map[y * mapW + x] = 0.9f
            }
        }
        val boxes = DbPostProcessor.extractBoxes(map, mapW, mapH, 640, 640)
        assertEquals(1, boxes.size)
        val box = boxes[0]
        assertEquals(4, box.size)
        val minX = box.minOf { it.x }
        val maxX = box.maxOf { it.x }
        val minY = box.minOf { it.y }
        val maxY = box.maxOf { it.y }
        // 扩张系数 1.6 后包围原区域 [120..440, 200..300]
        assertTrue("minX=$minX 应小于 120", minX < 120f)
        assertTrue("maxX=$maxX 应大于 440", maxX > 440f)
        assertTrue("minY=$minY 应小于 200", minY < 200f)
        assertTrue("maxY=$maxY 应大于 300", maxY > 300f)
    }

    @Test
    fun 低置信度噪声块被正确过滤() {
        val mapW = 32
        val mapH = 32
        val map = FloatArray(mapW * mapH)
        for (y in 8..16) {
            for (x in 8..20) {
                map[y * mapW + x] = 0.35f // 高于二值阈值 0.3 但低于框均值阈值 0.5
            }
        }
        val boxes = DbPostProcessor.extractBoxes(map, mapW, mapH, 320, 320)
        assertTrue(boxes.isEmpty())
    }
}
