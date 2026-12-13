package com.aasc.display

import android.content.Context
import java.io.File

// 自研纯 C++17 晓晓离线 TTS 封装（libaasc_tts.so，输出 Riff24Khz16BitMonoPcm WAV）
// 零第三方闭源 SDK 依赖、免授权密钥，多槽位共享只读 mmap 语言前端与声学权重。
object TtsEngine {

    private const val DEFAULT_VOICE_NAME = "Microsoft Xiaoxiao"

    private val lock = Any()
    private var currentPool: TtsEnginePool? = null
    private var currentPolicy: CpuPolicy = CpuCluster.detect().policy(bigCoreCount = 1, littleCoreCount = 1)
    private var currentModelDir: File? = null
    private var currentVoiceName: String? = null

    @Volatile
    var ready: Boolean = false
        private set

    // 加载模型目录并初始化自研原生合成池（固定单声线 Microsoft Xiaoxiao）
    @Suppress("UNUSED_PARAMETER")
    fun load(context: Context, modelDir: File): Boolean {
        return try {
            if (!modelDir.isDirectory || !File(modelDir, "2052.INI").isFile || !File(modelDir, "weights.bin").isFile) {
                android.util.Log.e("TtsEngine", "模型目录无效或缺少 weights.bin: ${modelDir.absolutePath}")
                return false
            }
            val voiceName = DEFAULT_VOICE_NAME
            android.util.Log.i("TtsEngine", "selected native pure-C++ voice=$voiceName")
            val policy = synchronized(lock) { currentPolicy }
            val newPool = createPool(policy, modelDir, voiceName) ?: return false
            synchronized(lock) {
                replacePool(newPool, modelDir, voiceName)
                ready = true
                true
            }
        } catch (e: Exception) {
            android.util.Log.e("TtsEngine", "加载失败: ${e.message}", e)
            ready = false
            false
        }
    }

    fun configurePolicy(policy: CpuPolicy): Boolean {
        val modelSnapshot: File
        val voiceSnapshot: String
        synchronized(lock) {
            if (currentPolicy == policy) {
                return true
            }
            val loadedModel = currentModelDir
            val loadedVoice = currentVoiceName
            if (currentPool == null || loadedModel == null || loadedVoice == null) {
                currentPolicy = policy
                return true
            }
            modelSnapshot = loadedModel
            voiceSnapshot = loadedVoice
        }

        val newPool = createPool(policy, modelSnapshot, voiceSnapshot) ?: return false
        synchronized(lock) {
            currentPolicy = policy
            replacePool(newPool, modelSnapshot, voiceSnapshot)
            ready = true
        }
        return true
    }

    /** 返回当前 TTS policy 对应的最小桥侧 worker 数，供 NativeBridge 建立有限调度器。 */
    fun currentPolicySlotCount(): Int {
        return synchronized(lock) {
            maxOf(1, currentPolicy.totalCoreCount)
        }
    }

    // 返回当前已生效的 TTS CPU policy，供显示端向服务端回报实际槽位和 affinity。
    fun currentPolicy(): CpuPolicy = synchronized(lock) { currentPolicy }

    // 同步合成文本为 WAV 字节（Riff24Khz16BitMonoPcm）；调用方需保证 ready
    @Throws(Exception::class)
    fun synthesize(text: String, speed: Int = 0): ByteArray {
        if (text.isBlank()) throw IllegalArgumentException("合成文本为空")
        if (speed !in -10..10) throw IllegalArgumentException("原生 TTS 语速参数无效")
        val pool = synchronized(lock) {
            if (!ready) throw IllegalStateException("TTS 引擎未加载")
            (currentPool ?: throw IllegalStateException("TTS 引擎未加载")).retain()
        }
        return try {
            pool.synthesizeRetained(text, speed)
        } finally {
            pool.releaseRetain()
        }
    }

    private fun createPool(policy: CpuPolicy, modelDir: File, voiceName: String): TtsEnginePool? {
        return try {
            TtsEnginePool.configure(
                policy = policy,
                modelDir = modelDir,
                voiceName = voiceName
            )
        } catch (e: Exception) {
            android.util.Log.e("TtsEngine", "TTS pool 构造失败: ${e.message}", e)
            null
        }
    }

    private fun replacePool(newPool: TtsEnginePool, modelDir: File, voiceName: String) {
        val oldPool = currentPool
        currentPool = newPool
        currentModelDir = modelDir
        currentVoiceName = voiceName
        oldPool?.retire()
    }

    fun release() {
        synchronized(lock) {
            ready = false
            val oldPool = currentPool
            currentPool = null
            currentModelDir = null
            currentVoiceName = null
            oldPool?.retire()
        }
    }
}
