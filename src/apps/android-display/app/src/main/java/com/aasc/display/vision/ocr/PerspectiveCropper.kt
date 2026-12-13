package com.aasc.display.vision.ocr

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import kotlin.math.hypot
import kotlin.math.max

/** 将检测到的四边形透视变换成水平文字图（使用 Android 原生 Matrix + Canvas，零 OpenCV 依赖）。 */
object PerspectiveCropper {
    fun crop(bitmap: Bitmap, box: List<OcrPoint>): Bitmap {
        require(box.size >= 4) { "透视裁剪需要四个文字框点" }
        val ordered = OcrGeometry.orderClockwise(box).take(4)
        val width = max(distance(ordered[0], ordered[1]), distance(ordered[2], ordered[3])).toInt().coerceAtLeast(1)
        val height = max(distance(ordered[0], ordered[3]), distance(ordered[1], ordered[2])).toInt().coerceAtLeast(1)
        val src = floatArrayOf(
            ordered[0].x, ordered[0].y,
            ordered[1].x, ordered[1].y,
            ordered[2].x, ordered[2].y,
            ordered[3].x, ordered[3].y
        )
        val dst = floatArrayOf(
            0f, 0f,
            (width - 1).toFloat(), 0f,
            (width - 1).toFloat(), (height - 1).toFloat(),
            0f, (height - 1).toFloat()
        )
        val matrix = Matrix().apply {
            setPolyToPoly(src, 0, dst, 0, 4)
        }
        val output = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG)
        Canvas(output).drawBitmap(bitmap, matrix, paint)
        return output
    }

    private fun distance(first: OcrPoint, second: OcrPoint): Double =
        hypot((first.x - second.x).toDouble(), (first.y - second.y).toDouble())
}
