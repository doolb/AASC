package com.aasc.display.vision.ocr

import android.graphics.Bitmap
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import com.aasc.display.CpuAffinity
import com.aasc.display.CpuPolicy
import com.aasc.display.vision.VisionCpuPolicy
import com.aasc.display.vision.VisionVulkanNative
import java.io.File

/** RapidOCR 三模型串联引擎；实例只允许一个 recognize 调用同时运行。 */
class RapidOcrEngine {
    private var environment: OrtEnvironment? = null
    private var sessionOptions: OrtSession.SessionOptions? = null
    private var detectorSession: OrtSession? = null
    private var classifierSession: OrtSession? = null
    private var recognizerSession: OrtSession? = null
    private var vkDet: VisionVulkanNative.SessionHandle? = null
    private var vkCls: VisionVulkanNative.SessionHandle? = null
    private var vkRec: VisionVulkanNative.SessionHandle? = null
    private var dictionary: List<String> = emptyList()
    private var activeModelDir: File? = null
    private var activePolicy: CpuPolicy? = null
    private var affinityStatus = "未执行"

    val isLoaded: Boolean
        get() = (vkDet != null && vkCls != null && vkRec != null) ||
            (detectorSession != null && classifierSession != null && recognizerSession != null)

    val currentAffinityStatus: String
        get() = affinityStatus

    @Synchronized
    fun load(modelDir: File, policy: CpuPolicy) {
        require(com.aasc.display.vision.VisionModelFiles.isRapidOcrComplete(modelDir)) { "RapidOCR 模型文件不完整" }
        if (isLoaded && activeModelDir == modelDir && activePolicy == policy) {
            if (vkDet == null) affinityStatus = applyAffinity(policy)
            return
        }
        releaseSessions()
        val newDictionary = modelDir.resolve(com.aasc.display.vision.VisionModelFiles.RAPID_OCR_FILE_NAMES[3]).useLines { lines ->
            lines.map { it.removeSuffix("\r") }.toList()
        } + " "
        require(newDictionary.isNotEmpty()) { "RapidOCR 字典为空" }

        // 优先尝试自研 Vulkan NC4HW4-FP16(uvec2) GPU 三模型串联
        val detPath = modelDir.resolve(com.aasc.display.vision.VisionModelFiles.RAPID_OCR_FILE_NAMES[0]).absolutePath
        val clsPath = modelDir.resolve(com.aasc.display.vision.VisionModelFiles.RAPID_OCR_FILE_NAMES[1]).absolutePath
        val recPath = modelDir.resolve(com.aasc.display.vision.VisionModelFiles.RAPID_OCR_FILE_NAMES[2]).absolutePath
        val newVkDet = VisionVulkanNative.openSession(detPath)
        val newVkCls = if (newVkDet != null) VisionVulkanNative.openSession(clsPath) else null
        val newVkRec = if (newVkCls != null) VisionVulkanNative.openSession(recPath) else null
        if (newVkDet != null && newVkCls != null && newVkRec != null) {
            vkDet = newVkDet
            vkCls = newVkCls
            vkRec = newVkRec
            dictionary = newDictionary
            activeModelDir = modelDir
            activePolicy = policy
            val gpuName = VisionVulkanNative.deviceName().ifBlank { "Vulkan" }
            affinityStatus = "Vulkan GPU ($gpuName)"
            return
        }
        newVkRec?.close()
        newVkCls?.close()
        newVkDet?.close()

        val newEnvironment = environment ?: OrtEnvironment.getEnvironment().also { environment = it }
        var newOptions: OrtSession.SessionOptions? = null
        var newDetector: OrtSession? = null
        var newClassifier: OrtSession? = null
        var newRecognizer: OrtSession? = null
        try {
            affinityStatus = applyAffinity(policy)
            newOptions = OrtSession.SessionOptions().apply {
                setIntraOpNumThreads(VisionCpuPolicy.ORT_INTRA_OP_THREADS)
                setInterOpNumThreads(VisionCpuPolicy.ORT_INTER_OP_THREADS)
                setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            }
            newDetector = newEnvironment.createSession(detPath, newOptions)
            newClassifier = newEnvironment.createSession(clsPath, newOptions)
            newRecognizer = newEnvironment.createSession(recPath, newOptions)
            sessionOptions = newOptions
            detectorSession = newDetector
            classifierSession = newClassifier
            recognizerSession = newRecognizer
            dictionary = newDictionary
            activeModelDir = modelDir
            activePolicy = policy
        } catch (error: Exception) {
            newRecognizer?.close()
            newClassifier?.close()
            newDetector?.close()
            newOptions?.close()
            throw error
        }
    }

    @Synchronized
    fun recognize(bitmap: Bitmap, policy: CpuPolicy, shortSide: Int = OcrImageScale.AUTO_SHORT_SIDE): OcrResult {
        check(isLoaded) { "RapidOCR 模型未就绪" }
        load(activeModelDir ?: error("RapidOCR 模型目录未记录"), policy)
        val normalizedShortSide = OcrImageScale.normalizeShortSide(shortSide)
        val start = System.nanoTime()
        val workingBitmap = OcrImageScale.resizeForInference(bitmap, normalizedShortSide)
        return try {
            // 显式设置尺寸时，工作图已经是目标尺寸，不再由检测器自动放大到 736。
            val boxes = detect(workingBitmap, normalizedShortSide > OcrImageScale.AUTO_SHORT_SIDE)
            // 按 4 档宽度（96/160/256/320）连续分组执行 rec，减少短文本空白填充算力并按原阅读顺序还原
            val bucketWidths = boxes.map { recBucketWidth(it) }
            val order = boxes.indices.sortedBy { bucketWidths[it] }
            val orderedResults = arrayOfNulls<OcrBox>(boxes.size)
            for (idx in order) {
                orderedResults[idx] = recognizeBox(workingBitmap, boxes[idx], bucketWidths[idx])
            }
            val recognized = orderedResults.filterNotNull()
            val scaleX = workingBitmap.width.toFloat() / bitmap.width.toFloat()
            val scaleY = workingBitmap.height.toFloat() / bitmap.height.toFloat()
            val mapped = recognized.map { box ->
                box.copy(points = OcrGeometry.scaleToOriginal(box.points, scaleX, scaleY, 0f, 0f))
            }
            OcrResult(
                text = mapped.joinToString("\n") { it.text },
                elapsedMs = (System.nanoTime() - start) / 1_000_000L,
                imageWidth = bitmap.width,
                imageHeight = bitmap.height,
                boxes = mapped,
                affinityStatus = affinityStatus
            )
        } finally {
            if (workingBitmap !== bitmap) workingBitmap.recycle()
        }
    }

    @Synchronized
    fun release() {
        releaseSessions()
        // OrtEnvironment 是进程级共享资源，留给其他视觉引擎继续复用，不在单个引擎中关闭。
    }

    private fun releaseSessions() {
        vkRec?.close()
        vkCls?.close()
        vkDet?.close()
        vkRec = null
        vkCls = null
        vkDet = null
        recognizerSession?.close()
        classifierSession?.close()
        detectorSession?.close()
        sessionOptions?.close()
        recognizerSession = null
        classifierSession = null
        detectorSession = null
        sessionOptions = null
        dictionary = emptyList()
        activeModelDir = null
        activePolicy = null
    }

    private fun applyAffinity(policy: CpuPolicy): String {
        val applied = CpuAffinity.applyCurrentThread(policy.cpuMask)
        val cpu = policy.selectedCpus.joinToString(",")
        return if (applied) "单小核（核心 $cpu）" else "单小核（核心 $cpu，affinity 回退）"
    }

    private fun detect(bitmap: Bitmap, keepInputSize: Boolean): List<List<OcrPoint>> {
        val ratio = if (keepInputSize) 1f else detectorScale(bitmap.width, bitmap.height)
        val resizedWidth = roundTo32(bitmap.width * ratio)
        val resizedHeight = roundTo32(bitmap.height * ratio)
        val scaled = if (bitmap.width == resizedWidth && bitmap.height == resizedHeight) {
            bitmap
        } else {
            Bitmap.createScaledBitmap(bitmap, resizedWidth, resizedHeight, true)
        }
        return try {
            val pixelCount = resizedWidth * resizedHeight
            val pixels = IntArray(pixelCount)
            scaled.getPixels(pixels, 0, resizedWidth, 0, 0, resizedWidth, resizedHeight)
            val rgbBytes = ByteArray(pixelCount * 3)
            var outIdx = 0
            for (i in 0 until pixelCount) {
                val p = pixels[i]
                rgbBytes[outIdx++] = ((p ushr 16) and 0xFF).toByte()
                rgbBytes[outIdx++] = ((p ushr 8) and 0xFF).toByte()
                rgbBytes[outIdx++] = (p and 0xFF).toByte()
            }
            val input = OcrTensorPreprocessor.toNchwRgb(rgbBytes, resizedWidth, resizedHeight)
            val currentVkDet = vkDet
            if (currentVkDet != null) {
                val out = currentVkDet.run(input, longArrayOf(1, 3, resizedHeight.toLong(), resizedWidth.toLong()))
                val outputHeight = out.shape.getOrNull(out.shape.lastIndex - 1)?.toInt()?.takeIf { it > 0 } ?: resizedHeight
                val outputWidth = out.shape.lastOrNull()?.toInt()?.takeIf { it > 0 } ?: resizedWidth
                return DbPostProcessor.extractBoxes(out.values, outputWidth, outputHeight, bitmap.width, bitmap.height)
            }
            val session = detectorSession ?: error("检测模型未加载")
            val runtime = environment ?: error("ONNX Runtime 未加载")
            val inputTensor = RapidOcrOrtUtils.createInput(runtime, input, longArrayOf(1, 3, resizedHeight.toLong(), resizedWidth.toLong()))
            try {
                session.run(mapOf(session.inputNames.first() to inputTensor)).use { result ->
                    val output = RapidOcrOrtUtils.readFloatTensor(result)
                    val outputHeight = output.shape.getOrNull(output.shape.lastIndex - 1)?.toInt()?.takeIf { it > 0 } ?: resizedHeight
                    val outputWidth = output.shape.lastOrNull()?.toInt()?.takeIf { it > 0 } ?: resizedWidth
                    DbPostProcessor.extractBoxes(output.values, outputWidth, outputHeight, bitmap.width, bitmap.height)
                }
            } finally {
                inputTensor.close()
            }
        } finally {
            if (scaled !== bitmap) {
                scaled.recycle()
            }
        }
    }

    private fun recBucketWidth(box: List<OcrPoint>): Int {
        if (box.size < 4) return 320
        val w1 = kotlin.math.hypot((box[1].x - box[0].x).toDouble(), (box[1].y - box[0].y).toDouble())
        val w2 = kotlin.math.hypot((box[2].x - box[3].x).toDouble(), (box[2].y - box[3].y).toDouble())
        val h1 = kotlin.math.hypot((box[3].x - box[0].x).toDouble(), (box[3].y - box[0].y).toDouble())
        val h2 = kotlin.math.hypot((box[2].x - box[1].x).toDouble(), (box[2].y - box[1].y).toDouble())
        val cw = maxOf(1, maxOf(w1, w2).toInt())
        val ch = maxOf(1, maxOf(h1, h2).toInt())
        val scaled = kotlin.math.ceil(48.0 * cw / ch).toInt()
        return when {
            scaled <= 96 -> 96
            scaled <= 160 -> 160
            scaled <= 256 -> 256
            else -> 320
        }
    }

    private fun recognizeBox(bitmap: Bitmap, box: List<OcrPoint>, recWidth: Int = 320): OcrBox? {
        val crop = PerspectiveCropper.crop(bitmap, box)
        var corrected = crop
        return try {
            val currentVkCls = vkCls
            val currentVkRec = vkRec
            if (currentVkCls != null && currentVkRec != null) {
                val clsIn = RapidOcrOrtUtils.bitmapToPaddedNchw(crop, 48, 192)
                val clsScores = currentVkCls.run(clsIn, longArrayOf(1, 3, 48, 192)).values
                if (clsScores.getOrElse(1) { 0f } >= 0.9f) {
                    val rotated = Bitmap.createBitmap(
                        crop, 0, 0, crop.width, crop.height,
                        android.graphics.Matrix().apply { postRotate(180f) }, true
                    )
                    crop.recycle()
                    corrected = rotated
                }
                val recIn = RapidOcrOrtUtils.bitmapToPaddedNchw(corrected, 48, recWidth)
                val recOut = currentVkRec.run(recIn, longArrayOf(1, 3, 48, recWidth.toLong()))
                val classCount = recOut.shape.lastOrNull()?.toInt() ?: 0
                val timeSteps = recOut.shape.getOrNull(recOut.shape.lastIndex - 1)?.toInt() ?: 0
                require(classCount > 0 && timeSteps > 0) { "文字识别输出形状无效" }
                val decoded = CtcDecoder.decode(Array(timeSteps) { time ->
                    recOut.values.copyOfRange(time * classCount, (time + 1) * classCount)
                }, dictionary)
                return if (decoded.text.trim().isEmpty()) null else OcrBox(decoded.text, decoded.score, box)
            }
            val runtime = environment ?: error("ONNX Runtime 未加载")
            val classifier = classifierSession ?: error("方向分类模型未加载")
            val recognizer = recognizerSession ?: error("文字识别模型未加载")
            val classified = OrientationClassifier.correct(crop, classifier, runtime)
            if (classified !== crop) crop.recycle()
            corrected = classified
            val decoded = RecognitionDecoder.decode(corrected, recognizer, runtime, dictionary)
            if (decoded.text.trim().isEmpty()) null else OcrBox(decoded.text, decoded.score, box)
        } finally {
            corrected.recycle()
        }
    }

    private fun detectorScale(width: Int, height: Int): Float {
        val shortSide = minOf(width, height)
        return if (shortSide < DETECTOR_LIMIT) DETECTOR_LIMIT.toFloat() / shortSide else 1f
    }

    private fun roundTo32(value: Float): Int = (kotlin.math.round(value / 32f).toInt() * 32).coerceAtLeast(32)

    private companion object {
        const val DETECTOR_LIMIT = 736
    }
}
