package com.aasc.display

import android.content.Context
import android.app.ActivityManager
import java.io.File

// sherpa-onnx OfflineRecognizer 封装（SenseVoice int8，与服务器 asr-service.js 同配置对齐）
// 注意：AAR 的真实构造签名与最初计划有出入，已按 javap 实测调整（详见 task-4-report.md）：
//   1) 外部私有目录使用绝对路径加载模型时，AssetManager 必须传 null；load 保留 Context 参数以兼容现有调用接口
//   2) 特征配置类名是 FeatureConfig（不是 FeatureExtractorConfig）
//   3) useInverseTextNormalization 是 boolean（不是 int 1）
//   4) decode(stream) 返回 void，结果用 getResult(stream).text 取
//   5) OfflineStream 没有 inputFinished()；stream 有 release()，识别完显式释放
object AsrEngine {
    private val lock = Any()
    private var currentPool: AsrEnginePool? = null
    private var currentPreferBigCores = false
    private var currentPolicy: CpuPolicy = CpuCluster.detect().policy(bigCoreCount = 1, littleCoreCount = 1)
    private var currentModelFile: File? = null
    private var currentTokensFile: File? = null
    private var currentLanguageMode: AsrLanguageMode = AsrLanguageMode.AUTO
    private var applicationContext: Context? = null

    @Volatile
    var lastLoadWasMemoryError: Boolean = false
        private set

    val isLoaded: Boolean get() = synchronized(lock) { currentPool != null }

    // 返回当前已生效的 ASR CPU policy，供显示端向服务端回报实际槽位和 affinity。
    fun currentPolicy(): CpuPolicy = synchronized(lock) { currentPolicy }

    // 实际工作组来自已创建的池；内存回退后不再用配置核心数冒充实际并发数。
    fun runtimeSnapshot(): AsrRuntimeSnapshot = synchronized(lock) {
        AsrRuntimeSnapshot(currentPolicy, currentPool?.workerPlans.orEmpty(), currentPreferBigCores)
    }

    // 加载模型，失败返回 false 不抛异常（由调用方做损坏清理）
    // 模型和 tokens 位于 APK 私有目录并使用绝对路径，AssetManager 必须传 null。
    // 保留应用 Context，仅用于在创建 recognizer 前读取可用内存，不持有 Activity 引用。
    // 新池构造成功后再替换旧池；旧池只退休，正在识别的 slot 会在 finally 中自行释放。
    @Synchronized
    fun load(context: Context, modelFile: File, tokensFile: File): Boolean {
        lastLoadWasMemoryError = false
        val appContext = context.applicationContext
        val policy = synchronized(lock) {
            applicationContext = appContext
            currentPolicy
        }
        val language = synchronized(lock) { currentLanguageMode.engineLanguage }
        val slotCount = chooseSlotCount(appContext, policy)
        if (slotCount == 0) {
            lastLoadWasMemoryError = true
            android.util.Log.e("AsrEngine", "ASR 可用内存不足，无法创建单个 recognizer")
            return false
        }
        val newPool = createPool(policy, modelFile, tokensFile, language, slotCount) ?: return false
        synchronized(lock) {
            replacePool(newPool, modelFile, tokensFile)
            return true
        }
    }

    @Synchronized
    fun configurePolicy(policy: CpuPolicy, preferBigCores: Boolean = false): Boolean {
        val modelSnapshot: File
        val tokensSnapshot: File
        synchronized(lock) {
            if (currentPolicy == policy) {
                // 只切换派单偏好时不重建 session，避免多余加载和新旧模型短时共存。
                currentPool?.setPreferBigCores(preferBigCores)
                currentPreferBigCores = preferBigCores
                return true
            }
            val loadedModel = currentModelFile
            val loadedTokens = currentTokensFile
            if (currentPool == null || loadedModel == null || loadedTokens == null) {
                currentPolicy = policy
                currentPreferBigCores = preferBigCores
                return true
            }
            modelSnapshot = loadedModel
            tokensSnapshot = loadedTokens
        }

        val language = synchronized(lock) { currentLanguageMode.engineLanguage }
        val slotCount = chooseSlotCount(synchronized(lock) { applicationContext }, policy)
        if (slotCount == 0) {
            lastLoadWasMemoryError = true
            return false
        }
        val newPool = createPool(policy, modelSnapshot, tokensSnapshot, language, slotCount, preferBigCores) ?: return false
        synchronized(lock) {
            currentPolicy = policy
            currentPreferBigCores = preferBigCores
            replacePool(newPool, modelSnapshot, tokensSnapshot)
        }
        return true
    }

    // 一次性识别：输入 16kHz mono Float32 样本，输出文本（空输入/未加载抛异常）
    // 并发上限由 AsrEnginePool 的 slot 队列控制；超过槽位的请求阻塞排队。
    @Throws(Exception::class)
    fun recognize(samples: FloatArray): String {
        return recognizeRaw(samples)
    }

    // 按请求语言识别；语言变化时只保留一个当前 recognizer pool，避免重复常驻 SenseVoice 模型。
    @Throws(Exception::class)
    fun recognize(samples: FloatArray, languageMode: AsrLanguageMode): String {
        if (!configureLanguage(languageMode)) {
            throw IllegalStateException("ASR 语言配置应用失败")
        }
        return recognizeRaw(samples)
    }

    /**
     * 在后台对当前 pool 的每个 recognizer slot 做一次静音推理。
     *
     * 真实推理会初始化 sherpa native session；模型文件加载成功并不代表首次 decode 已经完成，
     * 所以必须等这里完成后，模型管理器才能向 WebView 报告 ready。
     */
    fun warmup(): Boolean {
        val pool = synchronized(lock) { currentPool?.retain() } ?: return false
        return try {
            pool.warmupRetained(FloatArray(WARMUP_SAMPLE_COUNT))
            true
        } catch (error: OutOfMemoryError) {
            lastLoadWasMemoryError = true
            android.util.Log.e("AsrEngine", "ASR 预热内存不足", error)
            false
        } catch (error: Exception) {
            android.util.Log.e("AsrEngine", "ASR 预热失败: ${error.message}", error)
            false
        } finally {
            pool.releaseRetain()
        }
    }

    @Synchronized
    fun configureLanguage(languageMode: AsrLanguageMode): Boolean {
        val modelSnapshot: File
        val tokensSnapshot: File
        synchronized(lock) {
            if (currentLanguageMode == languageMode) return true
            val loadedModel = currentModelFile
            val loadedTokens = currentTokensFile
            if (currentPool == null || loadedModel == null || loadedTokens == null) {
                currentLanguageMode = languageMode
                return true
            }
            modelSnapshot = loadedModel
            tokensSnapshot = loadedTokens
        }
        val policy = synchronized(lock) { currentPolicy }
        val slotCount = chooseSlotCount(synchronized(lock) { applicationContext }, policy)
        if (slotCount == 0) {
            lastLoadWasMemoryError = true
            return false
        }
        val newPool = createPool(
            policy,
            modelSnapshot,
            tokensSnapshot,
            languageMode.engineLanguage,
            slotCount
        ) ?: return false
        synchronized(lock) {
            currentLanguageMode = languageMode
            replacePool(newPool, modelSnapshot, tokensSnapshot)
        }
        return true
    }

    @Throws(Exception::class)
    private fun recognizeRaw(samples: FloatArray): String {
        if (samples.isEmpty()) throw IllegalArgumentException("音频数据为空")
        val pool = synchronized(lock) {
            (currentPool ?: throw IllegalStateException("ASR 引擎未加载")).retain()
        }
        return try {
            pool.recognizeRetained(samples)
        } finally {
            pool.releaseRetain()
        }
    }

    private fun createPool(
        policy: CpuPolicy,
        modelFile: File,
        tokensFile: File,
        language: String,
        slotCount: Int,
        preferBigCores: Boolean = synchronized(lock) { currentPreferBigCores }
    ): AsrEnginePool? {
        return try {
            AsrEnginePool.configure(
                policy,
                modelFile,
                tokensFile,
                language = language,
                slotCountOverride = slotCount,
                preferBigCores = preferBigCores
            )
        } catch (e: OutOfMemoryError) {
            android.util.Log.e("AsrEngine", "ASR recognizer 构造发生内存不足，尝试回退到单实例", e)
            if (slotCount <= 1) {
                lastLoadWasMemoryError = true
                null
            } else {
                try {
                    AsrEnginePool.configure(
                        policy,
                        modelFile,
                        tokensFile,
                        language = language,
                        slotCountOverride = 1,
                        preferBigCores = preferBigCores
                    )
                } catch (fallbackError: OutOfMemoryError) {
                    lastLoadWasMemoryError = true
                    android.util.Log.e("AsrEngine", "ASR 单实例 recognizer 仍然内存不足", fallbackError)
                    null
                } catch (fallbackError: Exception) {
                    android.util.Log.e("AsrEngine", "ASR 单实例回退构造失败: ${fallbackError.message}", fallbackError)
                    null
                }
            }
        } catch (e: Exception) {
            android.util.Log.e("AsrEngine", "ASR pool 构造失败: ${e.message}", e)
            null
        }
    }

    private fun chooseSlotCount(context: Context?, policy: CpuPolicy): Int {
        val plans = AsrWorkerPlanner.plan(policy)
        val requestedSlots = plans.size
        val availableBytes = try {
            val memoryContext = context ?: return requestedSlots.coerceAtLeast(1)
            val activityManager = memoryContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val memoryInfo = ActivityManager.MemoryInfo()
            activityManager.getMemoryInfo(memoryInfo)
            memoryInfo.availMem
        } catch (_: Exception) {
            // 查询失败时保留默认核心数策略，让 recognizer 构造本身决定是否需要 OOM 回退。
            return requestedSlots.coerceAtLeast(1)
        }
        return AsrMemoryPolicy.chooseSlots(availableBytes, requestedSlots,
            additionalInferenceThreads = plans.sumOf { it.numThreads } - plans.size)
    }

    private fun replacePool(newPool: AsrEnginePool, modelFile: File, tokensFile: File) {
        val oldPool = currentPool
        currentPool = newPool
        currentModelFile = modelFile
        currentTokensFile = tokensFile
        oldPool?.retire()
    }

    private const val WARMUP_SAMPLE_COUNT = 1600
}
