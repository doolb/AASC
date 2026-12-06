package com.aasc.display.vision.yolo

import android.graphics.Bitmap
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import com.aasc.display.CpuAffinity
import com.aasc.display.CpuPolicy
import com.aasc.display.vision.VisionCpuPolicy
import com.aasc.display.vision.VisionVulkanNative
import java.io.File

/** YOLO11 单模型推理引擎；优先使用自研 Vulkan NC4HW4-FP16 GPU，不支持时自动回退单小核 ONNX Runtime CPU。 */
class Yolo11nDetector {
    private val environment = OrtEnvironment.getEnvironment()
    private var sessionOptions: OrtSession.SessionOptions? = null
    private var activeSession: OrtSession? = null
    private var vkSession: VisionVulkanNative.SessionHandle? = null
    private var activeModel: File? = null
    private var activeModelId: String? = null
    private var activePolicy: CpuPolicy? = null
    private var affinityStatus = "未执行"

    val isLoaded: Boolean
        get() = vkSession != null || activeSession != null

    val currentAffinityStatus: String
        get() = affinityStatus

    val currentModelId: String?
        get() = activeModelId

    @Synchronized
    fun load(modelFile: File, policy: CpuPolicy, modelId: String = "yolo11n"): Long {
        require(modelFile.isFile && modelFile.length() > 0L) { "YOLO11 模型文件未就绪" }
        if (isLoaded && activeModel == modelFile && activeModelId == modelId && activePolicy == policy) {
            if (vkSession == null) affinityStatus = applyAffinity(policy)
            return 0L
        }
        releaseSession()
        val start = System.nanoTime()

        // 优先尝试自研 Vulkan NC4HW4-FP16 GPU
        val newVk = VisionVulkanNative.openSession(modelFile.absolutePath)
        if (newVk != null) {
            vkSession = newVk
            activeModel = modelFile
            activeModelId = modelId
            activePolicy = policy
            val gpuName = VisionVulkanNative.deviceName().ifBlank { "Vulkan" }
            affinityStatus = "Vulkan GPU ($gpuName)"
            return (System.nanoTime() - start) / 1_000_000L
        }

        affinityStatus = applyAffinity(policy)
        var newOptions: OrtSession.SessionOptions? = null
        var newSession: OrtSession? = null
        try {
            newOptions = OrtSession.SessionOptions().apply {
                setIntraOpNumThreads(VisionCpuPolicy.ORT_INTRA_OP_THREADS)
                setInterOpNumThreads(VisionCpuPolicy.ORT_INTER_OP_THREADS)
                setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            }
            newSession = environment.createSession(modelFile.absolutePath, newOptions)
            sessionOptions = newOptions
            activeSession = newSession
            activeModel = modelFile
            activeModelId = modelId
            activePolicy = policy
            return (System.nanoTime() - start) / 1_000_000L
        } catch (error: Exception) {
            newSession?.close()
            newOptions?.close()
            throw error
        }
    }

    @Synchronized
    fun detect(bitmap: Bitmap, modelFile: File, policy: CpuPolicy, modelId: String = "yolo11n"): YoloResult {
        val loadModelMs = load(modelFile, policy, modelId)
        val preprocessStart = System.nanoTime()
        val prepared = YoloPreprocessor.prepare(bitmap)
        val preprocessMs = elapsedMilliseconds(preprocessStart)

        val currentVk = vkSession
        if (currentVk != null) {
            val inferenceStart = System.nanoTime()
            val out = currentVk.run(prepared.values, longArrayOf(1L, 3L, 640L, 640L))
            val inferenceMs = elapsedMilliseconds(inferenceStart)
            val postprocessStart = System.nanoTime()
            val detections = YoloPostprocessor.decode(out.shape, out.values, prepared.transform, 0.25f, 0.45f)
            val postprocessMs = elapsedMilliseconds(postprocessStart)
            return YoloResult(modelId, detections, YoloTiming(preprocessMs, inferenceMs, postprocessMs), affinityStatus, loadModelMs)
        }

        val session = activeSession ?: error("YOLO11n ONNX session 未加载")
        affinityStatus = applyAffinity(policy)
        val input = YoloOrtUtils.createInput(environment, prepared.values, longArrayOf(1L, 3L, 640L, 640L))
        val inferenceStart = System.nanoTime()
        try {
            session.run(mapOf(session.inputNames.first() to input)).use { outputs ->
                val inferenceMs = elapsedMilliseconds(inferenceStart)
                val postprocessStart = System.nanoTime()
                val tensor = YoloOrtUtils.readFloatTensor(outputs)
                val detections = YoloPostprocessor.decode(tensor.shape, tensor.values, prepared.transform, 0.25f, 0.45f)
                val postprocessMs = elapsedMilliseconds(postprocessStart)
                return YoloResult(modelId, detections, YoloTiming(preprocessMs, inferenceMs, postprocessMs), affinityStatus, loadModelMs)
            }
        } finally {
            input.close()
        }
    }

    @Synchronized
    fun release() {
        releaseSession()
    }

    private fun releaseSession() {
        vkSession?.close()
        vkSession = null
        activeSession?.close()
        sessionOptions?.close()
        activeSession = null
        sessionOptions = null
        activeModel = null
        activeModelId = null
        activePolicy = null
    }

    private fun applyAffinity(policy: CpuPolicy): String {
        val applied = CpuAffinity.applyCurrentThread(policy.cpuMask)
        val cpu = policy.selectedCpus.joinToString(",")
        return if (applied) "单小核（核心 $cpu）" else "单小核（核心 $cpu，affinity 回退）"
    }

    private fun elapsedMilliseconds(start: Long): Long = (System.nanoTime() - start) / 1_000_000L
}
