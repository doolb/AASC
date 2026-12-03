package com.aasc.display

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

// 原生 ASR 模型管理：下载/校验/加载/状态机
// 状态：not_ready → downloading → ready | error（error 或损坏后再次 ensureModel 会重新下载）
class AsrModelManager(
    private val context: Context,
    private val modelDirectory: File? = null,
    private val uiHandler: Handler = Handler(Looper.getMainLooper()),
    private val modelDirectoryProvider: (() -> File?)? = null,
    private val lifecycle: SpeechInferenceLifecycle? = null
) {
    // offline APK 直接使用 Node Runtime 已解包的模型目录；online APK 才使用可下载缓存。
    private val modelDir get() = modelDirectoryProvider?.invoke() ?: modelDirectory ?: File(context.filesDir, "models/sensevoice")
    private val modelFile get() = File(modelDir, "model.int8.onnx")
    private val tokensFile get() = File(modelDir, "tokens.txt")
    private val modelHashFile get() = File(modelDir, "model.int8.onnx.sha256")
    private val tokensHashFile get() = File(modelDir, "tokens.txt.sha256")
    private val downloadPool: ExecutorService = Executors.newSingleThreadExecutor()
    private val lock = Any()

    @Volatile var state: String = "not_ready"
        private set
    @Volatile var progress: Int = 0
        private set
    @Volatile var lastError: String = ""
        private set

    val isReady: Boolean get() = state == "ready" && AsrEngine.isLoaded

    fun statusJson(): JSONObject = JSONObject()
        .put("state", if (state == "ready" && !AsrEngine.isLoaded) "not_ready" else state)
        .put("progress", progress)
        .put("error", lastError)

    // 幂等触发：ready 返回 "ready"；downloading 返回 "downloading"；否则启动下载返回 "downloading"
    fun ensureModel(baseUrl: String, onModelEvent: (JSONObject) -> Unit): String {
        val ticket = lifecycle?.capture()
        if (lifecycle != null && ticket == null) return "disabled"
        val allowed = { lifecycle == null || lifecycle.isCurrent(ticket!!) }
        val listener: (JSONObject) -> Unit = { event -> if (allowed()) onModelEvent(event) }
        synchronized(lock) {
            if (isReady) return "ready"
            if (state == "downloading") return "downloading"
            state = "downloading"
            progress = 0
            lastError = ""
        }
        // 下载状态一旦建立就立即通知 WebView，避免 tokens 下载、网络连接或首个模型数据块到达前界面无提示。
        postModelEvent(JSONObject().put("state", "downloading").put("progress", 0), listener)
        downloadPool.execute {
            try {
                if (!allowed()) return@execute
                if (modelDirectory != null) {
                    if (lifecycle == null) ensureBundledModel(listener)
                    else lifecycle.prepare(ticket!!, { AsrEngine.release(); suspendPreparation() }) { ensureBundledModel(listener) }
                    return@execute
                }
                modelDir.mkdirs()
                val modelUrl = "$baseUrl/api/asr/model/model.int8.onnx"
                val tokensUrl = "$baseUrl/api/asr/model/tokens.txt"
                val modelHashUrl = "$baseUrl/api/asr/model/model.int8.onnx.sha256"
                val tokensHashUrl = "$baseUrl/api/asr/model/tokens.txt.sha256"
                val serverHashes = readServerHashes(modelHashUrl, tokensHashUrl)
                // 重启时只比较本地保存 hash 与服务器 hash，不重新读取 234MB 模型计算 hash。
                // 服务器暂时不可达时，已有模型+本地 hash 代表上次已验证结果，可继续使用。
                val validOnDisk = hasVerifiedLocalFiles(serverHashes)
                // 没有已验证缓存时必须先拿到服务器 hash，禁止无校验下载模型。
                val okTokens = validOnDisk || (serverHashes != null && ModelDownloader.downloadCancellable(tokensUrl, tokensFile, serverHashes.tokens, allowed) { /* tokens 很小，不细分进度 */ })
                // okTokens 短路：tokens 下载或 hash 校验失败时不再拉取 234MB 大模型。
                val okModel = validOnDisk || (serverHashes != null && okTokens && ModelDownloader.downloadCancellable(modelUrl, modelFile, serverHashes.model, allowed) { p ->
                    progress = p
                    postModelEvent(JSONObject().put("state", "downloading").put("progress", p), listener)
                })
                val hashSaved = validOnDisk || (okModel && serverHashes != null && saveLocalHashes(serverHashes))
                // AsrEngine 默认按核心数创建 recognizer；内存不足时内部回退到单实例。
                // 只有连单实例也无法创建时才返回内存错误，避免反复触发 WebSocket 重连。
                if (!allowed()) return@execute
                val loadOk = if (okModel && hashSaved) {
                    if (lifecycle == null) AsrEngine.load(context, modelFile, tokensFile)
                    else lifecycle.prepare(ticket!!, { AsrEngine.release() }) { AsrEngine.load(context, modelFile, tokensFile) } == true
                } else {
                    false
                }
                // load 只完成 recognizer 构造；首次 decode 仍可能初始化 native session。
                // 预热在当前后台 downloadPool 中执行，不阻塞 WebView、录音和界面线程。
                val warmupOk = loadOk && (if (lifecycle == null) AsrEngine.warmup()
                    else lifecycle.prepare(ticket!!, { AsrEngine.release() }) { AsrEngine.warmup() } == true)
                if (!allowed()) return@execute
                val loadMemoryError = !loadOk && okModel && hashSaved && AsrEngine.lastLoadWasMemoryError
                val warmupMemoryError = loadOk && !warmupOk && AsrEngine.lastLoadWasMemoryError
                if (loadOk && warmupOk) {
                    state = "ready"
                    postModelEvent(JSONObject().put("state", "ready"), listener)
                } else {
                    state = "error"
                    lastError = when {
                        !validOnDisk && serverHashes == null -> "无法获取模型校验 hash"
                        !okModel -> "模型下载失败"
                        !hashSaved -> "模型 hash 保存失败"
                        loadMemoryError || warmupMemoryError -> "设备内存不足，无法加载语音模型"
                        !loadOk -> AsrEngine.lastError.ifEmpty { "GPU模型加载自检失败" }
                        else -> "ASR 首次推理预热失败"
                    }
                    when {
                        // 下载或 hash 校验失败：模型/tokens/hash 全部清掉（含 .tmp 残件）
                        !okModel || !hashSaved -> purgeModelFiles()
                        // 内存不足：保留已下载文件（内存释放后可重试加载），仅清理 .tmp 残件
                        loadMemoryError || warmupMemoryError -> {
                            File(modelFile.parentFile, modelFile.name + ".tmp").delete()
                            File(tokensFile.parentFile, tokensFile.name + ".tmp").delete()
                        }
                        // 构造失败通常代表模型损坏，清掉模型文件；普通预热失败保留已校验文件，便于重试。
                        !loadOk -> Unit // GPU/驱动失败不能删除已经通过hash验证的模型。
                        else -> {
                            File(modelFile.parentFile, modelFile.name + ".tmp").delete()
                            File(tokensFile.parentFile, tokensFile.name + ".tmp").delete()
                        }
                    }
                    postModelEvent(JSONObject().put("state", "error").put("error", lastError), listener)
                }
            } catch (_: java.util.concurrent.CancellationException) {
                // 关闭/换代不是模型损坏；保留已经验证的缓存，不发布旧代次状态。
            } catch (e: OutOfMemoryError) {
                if (!allowed()) return@execute
                state = "error"
                lastError = "设备内存不足，无法加载语音模型"
                postModelEvent(JSONObject().put("state", "error").put("error", lastError), listener)
            } catch (e: Exception) {
                if (!allowed()) return@execute
                state = "error"
                lastError = e.message ?: "模型下载异常"
                postModelEvent(JSONObject().put("state", "error").put("error", lastError), listener)
            }
        }
        return "downloading"
    }

    fun suspendPreparation() = synchronized(lock) { state = "not_ready"; progress = 0; lastError = "" }

    private fun postModelEvent(json: JSONObject, onModelEvent: (JSONObject) -> Unit) {
        uiHandler.post { onModelEvent(json) }
    }

    /**
     * offline 资源已经由 NodeRuntimeInstaller 按 runtime manifest 校验过，原生侧只需确认
     * 约定文件和 hash 标记仍在，再直接加载；失败时绝不清理 APK 解包的内置模型。
     */
    private fun ensureBundledModel(onModelEvent: (JSONObject) -> Unit) {
        val validOnDisk = hasVerifiedLocalFiles(null)
        val loadOk = validOnDisk && AsrEngine.load(context, modelFile, tokensFile)
        val warmupOk = loadOk && AsrEngine.warmup()
        if (loadOk && warmupOk) {
            state = "ready"
            progress = 100
            postModelEvent(JSONObject().put("state", "ready"), onModelEvent)
            return
        }
        state = "error"
        lastError = when {
            !validOnDisk -> "APK 内置 ASR 模型校验失败"
            !loadOk && AsrEngine.lastLoadWasMemoryError -> "设备内存不足，无法加载语音模型"
            !loadOk -> "APK 内置 ASR 模型加载失败"
            else -> "APK 内置 ASR 模型首次推理预热失败"
        }
        android.util.Log.e("AsrModelManager", lastError + ": " + modelDir.absolutePath)
        postModelEvent(JSONObject().put("state", "error").put("error", lastError), onModelEvent)
    }

    // 下载委托共享 ModelDownloader（SSL-trust 自签名证书 + .tmp 原子改名逻辑已抽离，见 ModelDownloader.kt）
    private fun downloadFile(urlStr: String, dest: File, onProgress: (Int) -> Unit): Boolean =
        ModelDownloader.download(urlStr, dest, onProgress)

    private fun downloadFile(urlStr: String, dest: File, expectedHash: String, onProgress: (Int) -> Unit): Boolean =
        ModelDownloader.download(urlStr, dest, expectedHash, onProgress)

    private data class ServerHashes(val model: String, val tokens: String)

    private fun readServerHashes(modelUrl: String, tokensUrl: String): ServerHashes? {
        val modelHash = ModelDownloader.readText(modelUrl) ?: return null
        val tokensHash = ModelDownloader.readText(tokensUrl) ?: return null
        return ServerHashes(modelHash, tokensHash)
    }

    private fun hasVerifiedLocalFiles(serverHashes: ServerHashes?): Boolean {
        if (!modelFile.isFile || !tokensFile.isFile || !modelHashFile.isFile || !tokensHashFile.isFile) return false
        if (serverHashes == null) return true
        return ModelHash.normalize(modelHashFile.readText()) == ModelHash.normalize(serverHashes.model) &&
            ModelHash.normalize(tokensHashFile.readText()) == ModelHash.normalize(serverHashes.tokens)
    }

    private fun saveLocalHashes(serverHashes: ServerHashes): Boolean = try {
        writeHashFile(modelHashFile, serverHashes.model)
        writeHashFile(tokensHashFile, serverHashes.tokens)
        true
    } catch (e: Exception) {
        android.util.Log.e("AsrModelManager", "保存模型 hash 失败: ${e.message}")
        false
    }

    private fun writeHashFile(dest: File, content: String) {
        val tmp = File(dest.parentFile, dest.name + ".tmp")
        tmp.writeText(ModelHash.normalize(content) + "\n")
        if (!tmp.renameTo(dest)) {
            tmp.copyTo(dest, overwrite = true)
            tmp.delete()
        }
    }

    private fun purgeModelFiles() {
        AsrModelFiles.purge(modelFile, tokensFile)
        modelHashFile.delete()
        tokensHashFile.delete()
        File(modelHashFile.parentFile, modelHashFile.name + ".tmp").delete()
        File(tokensHashFile.parentFile, tokensHashFile.name + ".tmp").delete()
    }
}
