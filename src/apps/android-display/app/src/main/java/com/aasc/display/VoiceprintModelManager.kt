package com.aasc.display

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

// 声纹模型管理：embedding（必下）+ segmentation（multiSpeaker 才下），复用 ModelDownloader
class VoiceprintModelManager(
    private val context: Context,
    private val modelDirectory: File? = null,
    private val uiHandler: Handler = Handler(Looper.getMainLooper()),
    private val modelDirectoryProvider: (() -> File?)? = null,
    private val lifecycle: SpeechInferenceLifecycle? = null
) {
    // Offline APK 直接使用 Node Runtime 解压的模型目录；在线 APK 才使用可下载缓存目录。
    private val modelDir get() = modelDirectoryProvider?.invoke() ?: modelDirectory ?: File(context.filesDir, "models/voiceprint")
    val embeddingFile get() = File(modelDir, VoiceprintModelFiles.EMBEDDING_FILE_NAME)
    val segmentationFile get() = File(modelDir, VoiceprintModelFiles.SEGMENTATION_FILE_NAME)
    private val downloadPool: ExecutorService = Executors.newSingleThreadExecutor()
    private val lock = Any()

    @Volatile var state: String = "not_ready"; private set
    @Volatile var progress: Int = 0; private set
    @Volatile var lastError: String = ""; private set

    val isReady: Boolean get() = state == "ready"
    val embeddingModelPath: String get() = embeddingFile.absolutePath
    val segmentationModelPath: String get() = segmentationFile.absolutePath

    fun statusJson(): JSONObject = JSONObject()
        .put("state", state).put("progress", progress).put("error", lastError)

    // 幂等触发：ready→"ready"；downloading→"downloading"；否则下载（embedding 必下，segmentation 按 needSegmentation）
    fun ensureModel(baseUrl: String, needSegmentation: Boolean, onModelEvent: (JSONObject) -> Unit): String {
        val ticket = lifecycle?.capture()
        if (lifecycle != null && ticket == null) return "disabled"
        val allowed = { lifecycle == null || lifecycle.isCurrent(ticket!!) }
        val listener: (JSONObject) -> Unit = { event -> if (allowed()) onModelEvent(event) }
        synchronized(lock) {
            if (state == "ready") {
                // 若本次需要分割但分割模型缺失（首次 multiSpeaker=false 后来开启），仍需补下载
                if (!needSegmentation || (segmentationFile.isFile && segmentationFile.length() > 500 * 1024)) {
                    return "ready"
                }
            }
            if (state == "downloading") return "downloading"
            state = "downloading"; progress = 0; lastError = ""
        }
        downloadPool.execute {
            try {
                if (!allowed()) return@execute
                if (modelDirectory != null) {
                    ensureBundledModel(listener, needSegmentation)
                    return@execute
                }
                modelDir.mkdirs()
                // 磁盘已有完整模型则跳过下载（下载一次即可，重启不重复拉取）
                val embeddingOk = embeddingFile.isFile && embeddingFile.length() > VoiceprintModelFiles.MIN_EMBEDDING_BYTES
                val segOk = !needSegmentation || (segmentationFile.isFile && segmentationFile.length() > VoiceprintModelFiles.MIN_SEGMENTATION_BYTES)
                val okEmbedding = embeddingOk || ModelDownloader.downloadCancellable(
                    "$baseUrl/api/voiceprint/model/${embeddingFile.name}", embeddingFile, null, allowed) { p ->
                    progress = p
                    postModelEvent(JSONObject().put("state", "downloading").put("progress", p), listener)
                }
                val okSegmentation = segOk || ModelDownloader.downloadCancellable(
                    "$baseUrl/api/voiceprint/model/${segmentationFile.name}", segmentationFile, null, allowed) { }
                if (!allowed()) return@execute
                if (okEmbedding && okSegmentation) {
                    state = "ready"
                    postModelEvent(JSONObject().put("state", "ready"), listener)
                } else {
                    state = "error"
                    lastError = if (okEmbedding) "分割模型下载失败" else "声纹模型下载失败"
                    postModelEvent(JSONObject().put("state", "error").put("error", lastError), listener)
                }
            } catch (_: java.util.concurrent.CancellationException) {
                // 设备关闭保留已下载模型；迟到回调由启用代次过滤。
            } catch (e: Exception) {
                if (!allowed()) return@execute
                state = "error"; lastError = e.message ?: "声纹模型下载异常"
                postModelEvent(JSONObject().put("state", "error").put("error", lastError), listener)
            }
        }
        return "downloading"
    }

    fun suspendPreparation() = synchronized(lock) { state = "not_ready"; progress = 0; lastError = "" }

    /**
     * Offline Runtime 已由 NodeRuntimeInstaller 按清单校验过；原生侧只检查关键文件并直接复用，
     * 不删除内置资源，也不在缺失时错误地向本机 HTTP 接口发起下载。
     */
    private fun ensureBundledModel(onModelEvent: (JSONObject) -> Unit, needSegmentation: Boolean) {
        if (VoiceprintModelFiles.isComplete(modelDir, needSegmentation)) {
            state = "ready"
            progress = 100
            postModelEvent(JSONObject().put("state", "ready"), onModelEvent)
            return
        }
        state = "error"
        lastError = "APK 内置声纹模型校验失败"
        android.util.Log.e("VoiceprintModelManager", "$lastError: ${modelDir.absolutePath}")
        postModelEvent(JSONObject().put("state", "error").put("error", lastError), onModelEvent)
    }

    private fun postModelEvent(json: JSONObject, onModelEvent: (JSONObject) -> Unit) {
        uiHandler.post { onModelEvent(json) }
    }
}
