package com.aasc.display

import android.content.Context
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingManager

data class VoiceprintMatchResult(
    val speaker: String?,
    val similarityScore: Float?,
    val threshold: Float
)

// GPU声纹提取、权威库匹配和独立分割；同步锁覆盖配置与提取，避免释放在用句柄。
object VoiceprintEngine {
    private var gpuHandle = 0L
    @Volatile private var gpuOptions = GpuAudioOptions()
    private var embeddingPath = ""
    @Volatile var gpuDevice = ""; private set
    @Volatile var lastError = ""; private set
    private var manager: SpeakerEmbeddingManager? = null
    private var diarization: GpuSpeakerDiarizer? = null
    private var threshold: Float = 0.3f
    private var multiSpeaker: Boolean = false
    private var speakerCount: Int = VoiceprintSpeakerCount.AUTO
    private var registeredEmbeddings: Map<String, FloatArray> = emptyMap()

    @Volatile var ready: Boolean = false; private set
    @Volatile var dim: Int = 0; private set
    @Volatile var speakers: List<String> = emptyList(); private set

    data class Segment(val start: Float, val end: Float, val speakerIndex: Int)

    // 加载引擎；segmentationModel 为 null 或 multiSpeaker=false 时不建 diarization
    // synchronized 与 extract/match/diarize 互斥：避免并发时 release 原生引擎导致读已释放句柄
    @Suppress("UNUSED_PARAMETER")
    fun load(
        context: Context,
        embeddingModel: String,
        segmentationModel: String?,
        threshold: Float,
        multiSpeaker: Boolean,
        multiMode: String = "fast",
        speakerCount: Int = VoiceprintSpeakerCount.AUTO
    ): Boolean {
        synchronized(this) {
            return try {
                require(multiMode == "fast") { "正式 APK 只支持快速多段模式" }
                require(threshold > 0f && threshold <= 1f) { "threshold 必须是 (0,1] 的数值" }
                require(speakerCount in VoiceprintSpeakerCount.AUTO..VoiceprintSpeakerCount.MAX) {
                    "speakerCount 必须是 AUTO 或 1-5"
                }
                val replacement = GpuAudioNative.createVoiceprint(embeddingModel, gpuOptions.backend, gpuOptions.smooth)
                check(replacement != 0L) { "GPU声纹创建失败" }
                if (gpuHandle != 0L) GpuAudioNative.releaseVoiceprint(gpuHandle)
                gpuHandle = replacement
                embeddingPath = embeddingModel
                gpuDevice = GpuAudioNative.voiceprintDevice(gpuHandle)
                dim = 512
                manager?.release()
                manager = SpeakerEmbeddingManager(dim)
                diarization?.close()
                diarization = if (multiSpeaker && segmentationModel != null) GpuSpeakerDiarizer(segmentationModel) else null
                this.threshold = threshold
                this.multiSpeaker = multiSpeaker
                this.speakerCount = speakerCount
                lastError = ""
                ready = true
                true
            } catch (e: Exception) {
                lastError = e.message ?: "GPU声纹加载失败"
                release()
                false
            }
        }
    }

    private fun release() {
        if (gpuHandle != 0L) GpuAudioNative.releaseVoiceprint(gpuHandle)
        gpuHandle = 0L
        manager?.release(); manager = null
        diarization?.close(); diarization = null
        registeredEmbeddings = emptyMap()
        ready = false
    }

    // 只读状态不阻塞页面；推理和配置变更仍使用引擎锁。
    fun options(): GpuAudioOptions = gpuOptions
    @Synchronized fun releaseGpu() = release()

    @Synchronized fun configureGpu(next: GpuAudioOptions): Boolean {
        if (next == gpuOptions) return true
        if (gpuHandle == 0L) { gpuOptions = next; return true }
        return try {
            val replacement = GpuAudioNative.createVoiceprint(embeddingPath, next.backend, next.smooth)
            check(replacement != 0L) { "GPU声纹创建失败" }
            val old = gpuHandle; gpuHandle = replacement; gpuOptions = next
            gpuDevice = GpuAudioNative.voiceprintDevice(replacement); lastError = ""
            GpuAudioNative.releaseVoiceprint(old)
            true
        } catch (failure: Exception) { lastError = failure.message ?: "GPU声纹配置失败"; false }
    }

    // 重建声纹库（服务器权威库同步后调用）；全量重建避免部分删除残留
    fun setDb(newSpeakers: Map<String, FloatArray>) {
        synchronized(this) {
            val mgr = manager ?: return
            for (name in speakers) mgr.remove(name)
            val snapshot = newSpeakers.mapValues { (_, embedding) -> embedding.copyOf() }
            for ((name, emb) in snapshot) mgr.add(name, emb)
            registeredEmbeddings = snapshot
            speakers = snapshot.keys.toList()
        }
    }

    // 提取说话人特征（16k mono Float32 样本 → embedding）
    @Throws(Exception::class)
    fun extract(samples: FloatArray): FloatArray {
        synchronized(this) {
            check(gpuHandle != 0L) { "GPU声纹引擎未加载" }
            require(samples.isNotEmpty()) { "音频数据为空" }
            return GpuAudioNative.extract(gpuHandle, samples)

        }
    }

    // 匹配声纹库：SpeakerEmbeddingManager.search 负责命中判定，余弦分数只用于诊断展示。
    @Throws(Exception::class)
    fun match(embedding: FloatArray): VoiceprintMatchResult {
        synchronized(this) {
            val mgr = manager ?: throw IllegalStateException("声纹库未加载")
            val matchedSpeaker = mgr.search(embedding, threshold).takeIf { it.isNotEmpty() }
            val bestMatch = registeredEmbeddings.asSequence()
                .mapNotNull { (name, registeredEmbedding) ->
                    VoiceprintSimilarity.cosine(embedding, registeredEmbedding)?.let { score -> name to score }
                }
                .maxByOrNull { it.second }
            val matchedScore = matchedSpeaker?.let { name ->
                registeredEmbeddings[name]?.let { registeredEmbedding ->
                    VoiceprintSimilarity.cosine(embedding, registeredEmbedding)
                }
            }
            return VoiceprintMatchResult(
                speaker = matchedSpeaker,
                similarityScore = matchedScore ?: bestMatch?.second,
                threshold = threshold
            )
        }
    }

    val matchThreshold: Float
        get() = synchronized(this) { threshold }

    // 多人分割：返回 [start, end] 秒的分段（speakerIndex 为聚类编号，非人名）
    @Throws(Exception::class)
    fun diarize(samples: FloatArray, requestedSpeakerCount: Int = speakerCount): List<Segment> {
        synchronized(this) {
            val dz = diarization ?: throw IllegalStateException("分割模型未加载")
            require(requestedSpeakerCount in VoiceprintSpeakerCount.AUTO..VoiceprintSpeakerCount.MAX) {
                "speakerCount 必须是 AUTO 或 1-5"
            }
            return dz.process(samples, requestedSpeakerCount, ::extract)
        }
    }
}
