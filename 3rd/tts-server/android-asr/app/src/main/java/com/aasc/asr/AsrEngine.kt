package com.aasc.asr

import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineSenseVoiceModelConfig
import java.io.File

// SenseVoice 一次性识别封装：默认使用自研 GPU（Vulkan MRT4 / OpenGL MRT4 / Vulkan Compute）运行时，
// 支持全部 7 种 GPU 方式与前台防卡顿（低优先级 + 细粒度提交）开关；
// 同时保留 sherpa-onnx CPU 推理作为可选后端与自动回退，支持大核/小核/自动绑核与核数调节。
class AsrEngine {
    enum class Backend(val persistedValue: Int) {
        GPU_VULKAN(0),
        CPU_SHERPA(1);

        companion object {
            fun fromPersistedValue(value: Int): Backend =
                values().firstOrNull { it.persistedValue == value } ?: GPU_VULKAN
        }
    }

    enum class GpuMode(val nativeCode: Int, val label: String) {
        AUTO(0, "自动 (推荐)"),
        VULKAN_MRT4(1, "Vulkan MRT4 (FP16)"),
        OPENGL_MRT4_FP16(2, "OpenGL MRT4 (FP16)"),
        OPENGL_MRT4_FP32(3, "OpenGL MRT4 (FP32)"),
        VULKAN_INT8_DOT(4, "Vulkan Compute (INT8-Dot)"),
        VULKAN_COMPUTE_FP16(5, "Vulkan Compute (FP16)"),
        VULKAN_COMPUTE_FP32(6, "Vulkan Compute (FP32)");

        companion object {
            fun fromNativeCode(code: Int): GpuMode =
                values().firstOrNull { it.nativeCode == code } ?: AUTO
        }
    }

    @Volatile
    private var recognizer: OfflineRecognizer? = null
    @Volatile
    private var vkHandle: Long = 0L
    private var modelFile: File? = null
    private var tokensFile: File? = null
    private var activeLanguage: String? = null
    private var activeCpuAffinityCores: IntArray? = null
    private var ortWorkerTids: IntArray = IntArray(0)

    val cpuTopology: CpuTopology by lazy { CpuTopology.detect() }

    @Volatile
    var activeBackend: Backend = Backend.GPU_VULKAN
        private set

    @Volatile
    var activeGpuMode: GpuMode = GpuMode.AUTO
        private set

    @Volatile
    var activeGpuLowPriority: Boolean = false
        private set

    @Volatile
    var activeCpuCoreMode: CpuCoreMode = CpuCoreMode.BIG
        private set

    @Volatile
    var activeCpuThreads: Int = 4
        private set

    @Volatile
    var backendDescription: String = ""
        private set

    @Volatile
    var lastInferenceMs: Long = 0L
        private set

    val isLoaded: Boolean get() = vkHandle != 0L || recognizer != null

    @Synchronized
    fun load(
        modelFile: File,
        tokensFile: File,
        language: String = "auto",
        preferredBackend: Backend = Backend.GPU_VULKAN,
        cpuCoreMode: CpuCoreMode = CpuCoreMode.BIG,
        cpuThreads: Int = cpuTopology.maxCountFor(cpuCoreMode).coerceAtMost(4),
        gpuMode: GpuMode = GpuMode.AUTO,
        gpuLowPriority: Boolean = false
    ): Boolean {
        return try {
            val normalizedLanguage = normalizeLanguage(language)
            releaseBackends()

            if (preferredBackend == Backend.GPU_VULKAN && VulkanAsrNative.isLibraryLoaded) {
                restoreAllCores()
                var chosenMode = gpuMode
                var fallbackNote = ""
                var handle = VulkanAsrNative.nativeCreateWithOptions(
                    modelFile.absolutePath,
                    tokensFile.absolutePath,
                    gpuMode.nativeCode,
                    gpuLowPriority
                )
                if (handle == 0L && gpuMode != GpuMode.AUTO) {
                    fallbackNote = " [${gpuMode.label} 不支持，已自动回退]"
                    chosenMode = GpuMode.AUTO
                    handle = VulkanAsrNative.nativeCreateWithOptions(
                        modelFile.absolutePath,
                        tokensFile.absolutePath,
                        GpuMode.AUTO.nativeCode,
                        gpuLowPriority
                    )
                }
                if (handle != 0L) {
                    vkHandle = handle
                    activeBackend = Backend.GPU_VULKAN
                    activeGpuMode = chosenMode
                    activeGpuLowPriority = gpuLowPriority
                    activeCpuAffinityCores = null
                    backendDescription = VulkanAsrNative.nativeGetBackendInfo(handle) + fallbackNote
                    this.modelFile = modelFile
                    this.tokensFile = tokensFile
                    activeLanguage = normalizedLanguage
                    return true
                }
            }

            // CPU 推理（或 GPU 不可用时自动回退）
            val clampedThreads = cpuThreads.coerceIn(1, cpuTopology.maxCountFor(cpuCoreMode))
            val affinityCores = cpuTopology.selectAffinityCores(cpuCoreMode, clampedThreads)
            val replacement = createSherpaRecognizer(modelFile, tokensFile, normalizedLanguage, clampedThreads, affinityCores)
            recognizer = replacement
            activeBackend = Backend.CPU_SHERPA
            activeCpuCoreMode = cpuCoreMode
            activeCpuThreads = clampedThreads
            activeCpuAffinityCores = affinityCores
            val coreDesc = if (cpuCoreMode == CpuCoreMode.AUTO) {
                "自动 ${clampedThreads} 线程"
            } else {
                "${cpuCoreMode.label} ${clampedThreads} 核 (cpu${affinityCores.joinToString(",")})"
            }
            backendDescription = if (preferredBackend == Backend.GPU_VULKAN) {
                "CPU · sherpa-onnx · $coreDesc (GPU 回退)"
            } else {
                "CPU · sherpa-onnx · $coreDesc"
            }
            this.modelFile = modelFile
            this.tokensFile = tokensFile
            activeLanguage = normalizedLanguage
            true
        } catch (_: Exception) {
            releaseBackends()
            this.modelFile = null
            this.tokensFile = null
            activeLanguage = null
            backendDescription = ""
            false
        }
    }

    @Synchronized
    fun recognize(samples: FloatArray, language: String = "auto"): String {
        require(samples.isNotEmpty()) { "没有可识别的音频" }
        val normalizedLanguage = normalizeLanguage(language)
        val t0 = System.nanoTime()

        val handle = vkHandle
        if (handle != 0L) {
            val text = VulkanAsrNative.nativeRecognize(handle, samples, normalizedLanguage, true).trim()
            lastInferenceMs = (System.nanoTime() - t0) / 1_000_000L
            return text
        }

        ensureSherpaLanguage(normalizedLanguage)
        val current = recognizer ?: throw IllegalStateException("ASR 模型未加载")
        val affinityCores = activeCpuAffinityCores
        if (affinityCores != null && VulkanAsrNative.isLibraryLoaded) {
            VulkanAsrNative.nativeSetThreadAffinity(null, affinityCores)
            if (ortWorkerTids.isNotEmpty()) {
                VulkanAsrNative.nativeSetThreadAffinity(ortWorkerTids, affinityCores)
            }
        }
        val stream = current.createStream()
        return try {
            stream.acceptWaveform(samples, 16000)
            current.decode(stream)
            val text = current.getResult(stream).text.trim()
            lastInferenceMs = (System.nanoTime() - t0) / 1_000_000L
            text
        } finally {
            stream.release()
            if (affinityCores != null) restoreAllCores()
        }
    }

    @Synchronized
    fun release() {
        releaseBackends()
        modelFile = null
        tokensFile = null
        activeLanguage = null
        backendDescription = ""
    }

    private fun releaseBackends() {
        if (vkHandle != 0L) {
            VulkanAsrNative.nativeRelease(vkHandle)
            vkHandle = 0L
        }
        recognizer?.release()
        recognizer = null
        ortWorkerTids = IntArray(0)
        activeCpuAffinityCores = null
        restoreAllCores()
    }

    private fun restoreAllCores() {
        if (VulkanAsrNative.isLibraryLoaded) {
            try { VulkanAsrNative.nativeSetThreadAffinity(null, cpuTopology.allCores) } catch (_: Throwable) {}
        }
    }

    private fun ensureSherpaLanguage(language: String) {
        if (recognizer != null && activeLanguage == language) return
        val currentModelFile = modelFile ?: throw IllegalStateException("ASR 模型未加载")
        val currentTokensFile = tokensFile ?: throw IllegalStateException("ASR 模型未加载")
        val affinityCores = activeCpuAffinityCores ?: cpuTopology.selectAffinityCores(activeCpuCoreMode, activeCpuThreads)
        val replacement = createSherpaRecognizer(currentModelFile, currentTokensFile, language, activeCpuThreads, affinityCores)
        recognizer?.release()
        recognizer = replacement
        activeLanguage = language
    }

    private fun createSherpaRecognizer(
        modelFile: File,
        tokensFile: File,
        language: String,
        numThreads: Int,
        affinityCores: IntArray
    ): OfflineRecognizer {
        val beforeTids = if (VulkanAsrNative.isLibraryLoaded) {
            VulkanAsrNative.nativeSetThreadAffinity(null, affinityCores)
            VulkanAsrNative.nativeListSelfTids().toHashSet()
        } else {
            emptySet()
        }

        val config = OfflineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = 16000),
            modelConfig = OfflineModelConfig(
                senseVoice = OfflineSenseVoiceModelConfig(
                    model = modelFile.absolutePath,
                    language = language,
                    useInverseTextNormalization = true
                ),
                tokens = tokensFile.absolutePath,
                numThreads = numThreads,
                debug = false,
                provider = "cpu"
            )
        )
        return try {
            val created = OfflineRecognizer(null, config)
            if (VulkanAsrNative.isLibraryLoaded) {
                val newTids = VulkanAsrNative.nativeListSelfTids().filter { it !in beforeTids }.toIntArray()
                ortWorkerTids = newTids
                if (newTids.isNotEmpty()) {
                    VulkanAsrNative.nativeSetThreadAffinity(newTids, affinityCores)
                }
            }
            created
        } finally {
            restoreAllCores()
        }
    }

    private fun normalizeLanguage(language: String): String = when (language.lowercase()) {
        "auto", "zh", "en" -> language.lowercase()
        else -> throw IllegalArgumentException("ASR language 必须是 auto、zh 或 en")
    }
}
