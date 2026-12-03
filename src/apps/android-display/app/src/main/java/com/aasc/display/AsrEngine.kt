package com.aasc.display

import android.content.Context
import java.io.File

/** 正式ASR由GPU串行执行；同一锁覆盖识别、配置换代与释放，防止使用已释放句柄。 */
object AsrEngine {
    @Volatile private var handle = 0L
    @Volatile private var options = GpuAudioOptions()
    private var model: File? = null
    private var tokens: File? = null
    @Volatile private var policy = CpuCluster.detect().policy(bigCoreCount = 1, littleCoreCount = 1)
    @Volatile private var preferBig = false
    private var language = AsrLanguageMode.AUTO
    @Volatile var lastLoadWasMemoryError = false; private set
    @Volatile var lastError = ""; private set
    @Volatile var device = ""; private set
    val isLoaded: Boolean get() = handle != 0L
    fun currentPolicy(): CpuPolicy = policy
    fun runtimeSnapshot() = AsrRuntimeSnapshot(policy, emptyList(), preferBig)
    // 状态轮询不能等待GPU推理锁，参数对象不可变且通过volatile发布。
    fun gpuOptions(): GpuAudioOptions = options
    @Synchronized fun configurePolicy(value: CpuPolicy, preferBigCores: Boolean = false): Boolean {
        // 保留旧CPU配置协议的读取兼容；GPU引擎没有CPU识别工作槽。
        policy = value; preferBig = preferBigCores; return true
    }
    @Synchronized fun configureLanguage(value: AsrLanguageMode): Boolean { language = value; return true }
    @Suppress("UNUSED_PARAMETER")
    @Synchronized fun load(context: Context, modelFile: File, tokensFile: File): Boolean = loadFiles(modelFile, tokensFile, options)
    private fun loadFiles(modelFile: File, tokensFile: File, next: GpuAudioOptions): Boolean {
        lastLoadWasMemoryError = false
        return try {
            // 先完成新引擎初始化才换代，失败保留旧引擎并报告配置未应用。
            val replacement = GpuAudioNative.createAsr(modelFile.absolutePath, tokensFile.absolutePath, next.backend, next.smooth)
            check(replacement != 0L) { "GPU ASR创建失败" }
            val old = handle; handle = replacement; options = next; model = modelFile; tokens = tokensFile
            device = GpuAudioNative.asrDevice(handle); lastError = ""
            if (old != 0L) GpuAudioNative.releaseAsr(old)
            true
        } catch (failure: OutOfMemoryError) {
            lastLoadWasMemoryError = true; lastError = "GPU ASR内存不足"; false
        } catch (failure: Exception) {
            lastError = failure.message ?: "GPU ASR加载失败"
            android.util.Log.e("AsrEngine", lastError, failure); false
        } catch (failure: LinkageError) { lastError = failure.message ?: "GPU原生库不可用"; false }
    }
    @Synchronized fun configureGpu(next: GpuAudioOptions): Boolean {
        if (next == options) return true
        val file = model; val vocabulary = tokens
        if (handle == 0L || file == null || vocabulary == null) { options = next; return true }
        return loadFiles(file, vocabulary, next)
    }
    @Synchronized fun recognize(samples: FloatArray): String = recognize(samples, language)
    @Synchronized fun recognize(samples: FloatArray, languageMode: AsrLanguageMode): String {
        require(samples.isNotEmpty()) { "音频数据为空" }
        check(handle != 0L) { "GPU ASR未加载: $lastError" }
        return GpuAudioNative.recognize(handle, samples, languageMode.engineLanguage).trim()
    }
    @Synchronized fun warmup(): Boolean = try {
        recognize(FloatArray(1600)); true
    } catch (failure: Exception) { lastError = failure.message ?: "GPU预热失败"; false }
    @Synchronized fun release() {
        if (handle != 0L) GpuAudioNative.releaseAsr(handle)
        handle = 0L; device = ""
    }
}
