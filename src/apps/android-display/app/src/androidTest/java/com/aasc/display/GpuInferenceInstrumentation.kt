package com.aasc.display

import android.app.Instrumentation
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import android.os.Bundle
import android.graphics.Bitmap
import android.graphics.Color
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractor
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractorConfig

/** 在正式APK进程中执行真实GPU及移动CPU LLM验收，不接触持久化声纹库。 */
class GpuInferenceInstrumentation : Instrumentation() {
    private val report = JSONArray()
    private var runId = ""
    private var executionContext: Context? = null
    private var instrumented = false
    private val testContext: Context get() = executionContext ?: targetContext
    private fun saveReport(): JSONObject {
        val data = JSONObject().put("device", android.os.Build.MODEL).put("runId", runId)
            .put("versionCode", testContext.packageManager.getPackageInfo(testContext.packageName, 0).versionCode).put("results", report)
        File(testContext.filesDir, "gpu-test/report.json").writeText(data.toString(2))
        return data
    }
    override fun onCreate(arguments: Bundle?) { super.onCreate(arguments); runId = arguments?.getString("runId") ?: ""; start() }
    private fun record(name: String, operation: () -> JSONObject) {
        val start = System.nanoTime()
        val frames = FrameProbe().apply { start() }
        try {
            val data = operation().put("frames", frames.stop()).put("name", name).put("ok", true)
                .put("milliseconds", (System.nanoTime() - start) / 1e6)
            report.put(data); saveReport()
            if (instrumented) sendStatus(0, Bundle().apply { putString("stream", data.toString() + "\n") })
            android.util.Log.i("GpuInferenceTest", data.toString())
        } catch (failure: Throwable) {
            frames.stop()
            val data = JSONObject().put("name", name).put("ok", false).put("error", failure.toString())
            report.put(data); saveReport()
            if (instrumented) sendStatus(0, Bundle().apply { putString("stream", data.toString() + "\n") })
            android.util.Log.i("GpuInferenceTest", data.toString())
        }
    }
    override fun onStart() {
        instrumented = true
        val data = JSONObject(executeTests(targetContext, runId))
        val passed = (0 until report.length()).all { report.getJSONObject(it).optBoolean("ok") }
        finish(if (passed) -1 else 0, Bundle().apply { putString("stream", data.toString()) })
    }
    /** 由同签名debug入口在现有DeX进程调用，避免三星在迁屏时终止Instrumentation。 */
    fun executeTests(context: Context, nonce: String): String {
        executionContext = context; runId = nonce
        val directory = File(testContext.filesDir, "gpu-test").apply { mkdirs() }
        val sampleFile = File(directory, "audio.pcm")
        try {
            val bytes = sampleFile.readBytes()
            val pcm = AsrPcm.decodeS16(bytes)
            val baseline = mutableMapOf<String, FloatArray>()
            for (backend in listOf("opengl-mrt4-fp16", "vulkan-mrt4-fp16")) for (smooth in listOf(false, true)) {
                record("ASR $backend smooth=$smooth") {
                    val models = File(testContext.filesDir, "models/sensevoice")
                    val start = System.nanoTime()
                    val pointer = GpuAudioNative.createAsr(File(models, "model.int8.onnx").path, File(models, "tokens.txt").path, backend, smooth)
                    val loaded = System.nanoTime()
                    try {
                        val text = GpuAudioNative.recognize(pointer, pcm, "zh")
                        val inferenceMs = (System.nanoTime() - loaded) / 1e6
                        check(text.contains("你好") && text.contains("小爱")) { "识别结果不符: $text" }
                        JSONObject().put("text", text).put("backend", backend).put("smooth", smooth)
                            .put("device", GpuAudioNative.asrDevice(pointer))
                            .put("loadMs", (loaded - start) / 1e6).put("inferenceMs", inferenceMs)
                    } finally { GpuAudioNative.releaseAsr(pointer) }
                }
                record("声纹 $backend smooth=$smooth") {
                    val model = File(testContext.filesDir, "models/voiceprint/${VoiceprintModelFiles.EMBEDDING_FILE_NAME}")
                    val start = System.nanoTime()
                    val pointer = GpuAudioNative.createVoiceprint(model.path, backend, smooth)
                    val loaded = System.nanoTime()
                    try {
                        val embedding = GpuAudioNative.extract(pointer, pcm)
                        val inferenceMs = (System.nanoTime() - loaded) / 1e6
                        check(embedding.size == 512 && embedding.all { it.isFinite() })
                        val original = baseline.values.firstOrNull()
                        val cosine = original?.let { VoiceprintSimilarity.cosine(it, embedding) } ?: 1f
                        check(cosine != null && cosine > 0.99f) { "GPU后端声纹数值偏差: $cosine" }
                        baseline["$backend-$smooth"] = embedding
                        JSONObject().put("dim", embedding.size).put("cosine", cosine).put("backend", backend)
                            .put("smooth", smooth).put("device", GpuAudioNative.voiceprintDevice(pointer))
                            .put("loadMs", (loaded - start) / 1e6).put("inferenceMs", inferenceMs)
                    } finally { GpuAudioNative.releaseVoiceprint(pointer) }
                }
            }
            record("历史CPU声纹格式兼容（仅测试APK中的独立参考）") {
                val model = File(testContext.filesDir, "models/voiceprint/${VoiceprintModelFiles.EMBEDDING_FILE_NAME}")
                val reference = SpeakerEmbeddingExtractor(null, SpeakerEmbeddingExtractorConfig(model = model.path, numThreads = 1, debug = false, provider = "cpu"))
                try {
                    val stream = reference.createStream()
                    val embedding = try { stream.acceptWaveform(pcm, 16000); stream.inputFinished(); reference.compute(stream) }
                        finally { stream.release() }
                    val scores = baseline.mapValues { VoiceprintSimilarity.cosine(embedding, it.value) ?: -1f }
                    check(scores.isNotEmpty() && scores.values.all { it > 0.99f }) { "历史CPU声纹不兼容: $scores" }
                    JSONObject().put("cosines", JSONObject(scores))
                } finally { reference.release() }
            }
            record("正式Kotlin引擎换代、临时库匹配与多人分段") {
                try {
                    val models = File(testContext.filesDir, "models")
                    check(AsrEngine.configureGpu(GpuAudioOptions()))
                    check(VoiceprintEngine.configureGpu(GpuAudioOptions()))
                    check(AsrEngine.load(testContext, File(models, "sensevoice/model.int8.onnx"), File(models, "sensevoice/tokens.txt")))
                    check(AsrEngine.recognize(pcm).contains("小爱"))
                    check(VoiceprintEngine.load(testContext, File(models, "voiceprint/${VoiceprintModelFiles.EMBEDDING_FILE_NAME}").path,
                        File(models, "voiceprint/${VoiceprintModelFiles.SEGMENTATION_FILE_NAME}").path, 0.3f, true))
                    // 两个OpenGL上下文同时存活时切换其中一个，验证共享display仍有效。
                    check(AsrEngine.configureGpu(GpuAudioOptions("vulkan-mrt4-fp16", true)))
                    check(AsrEngine.recognize(pcm).contains("小爱"))
                    val embedding = VoiceprintEngine.extract(pcm)
                    VoiceprintEngine.setDb(mapOf("gpu-test-speaker" to embedding))
                    check(VoiceprintEngine.configureGpu(GpuAudioOptions("vulkan-mrt4-fp16", true)))
                    val match = VoiceprintEngine.match(VoiceprintEngine.extract(pcm))
                    check(match.speaker == "gpu-test-speaker")
                    val segments = VoiceprintEngine.diarize(pcm)
                    check(segments.isNotEmpty()) { "真实音频分段为空" }
                    JSONObject().put("speaker", match.speaker).put("score", match.similarityScore).put("segments", segments.size)
                        .put("asrBackend", AsrEngine.gpuOptions().backend).put("voiceprintBackend", VoiceprintEngine.options().backend)
                } finally { AsrEngine.release(); VoiceprintEngine.releaseGpu() }
            }
            record("移动LLM CPU文本与图片") {
                val model = File(testContext.filesDir, "models/llm/active")
                val engine = MnnLlmEngine { CpuCluster.detect().policy(2, 0, true) }
                check(engine.load(model)) { "LLM CPU加载失败" }
                try {
                    val runtime = engine.runtimeInfo()
                    check(runtime.getString("backend") == "cpu" && runtime.getString("visualBackend") == "cpu")
                    val listener = object : MnnLlmEngine.NativeProgressListener {
                        override fun onProgress(text: String?, endOfPrompt: Boolean) = false
                    }
                    fun generate(text: String): String = engine.generate(JSONArray().put(JSONObject()
                        .put("role", "user").put("content", text)).toString(), 160, JSONObject().put("enable_thinking", true), listener)
                    val text = generate("1+1等于几？请简短回答。")
                    check(text.contains("2") || text.contains("二")) { "CPU文本答案异常: $text" }
                    val image = File(directory, "red.png")
                    val bitmap = Bitmap.createBitmap(128, 128, Bitmap.Config.ARGB_8888)
                    bitmap.eraseColor(Color.RED); image.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }; bitmap.recycle()
                    val visual = generate("<img>${image.absolutePath}</img>图片主要是什么颜色？")
                    check(visual.contains("红") || visual.contains("red", true)) { "图片颜色未识别: $visual" }
                    JSONObject().put("runtime", runtime).put("text", text).put("imageText", visual)
                } finally { engine.release() }
            }
        } catch (failure: Throwable) { report.put(JSONObject().put("name", "设备测试准备").put("ok", false).put("error", failure.toString())) }
        return saveReport().put("finished", true).also { File(directory, "report.json").writeText(it.toString(2)) }.toString()
    }
}

/** 帧统计只覆盖当前单项加载/推理，避免把一次短样本误当作长稳性能。 */
private class FrameProbe : Choreographer.FrameCallback {
    private val handler = Handler(Looper.getMainLooper())
    private val intervals = mutableListOf<Double>()
    private var previous = 0L
    private var active = false
    private fun onMain(operation: () -> Unit) {
        val done = CountDownLatch(1)
        handler.post { try { operation() } finally { done.countDown() } }
        check(done.await(10, TimeUnit.SECONDS)) { "UI帧统计超时" }
    }
    fun start() = onMain { active = true; Choreographer.getInstance().postFrameCallback(this) }
    override fun doFrame(frameTimeNanos: Long) {
        if (!active) return
        if (previous != 0L) intervals.add((frameTimeNanos - previous) / 1e6)
        previous = frameTimeNanos
        Choreographer.getInstance().postFrameCallback(this)
    }
    fun stop(): JSONObject {
        onMain { active = false; Choreographer.getInstance().removeFrameCallback(this) }
        val sorted = intervals.sorted()
        return JSONObject().put("count", sorted.size).put("averageMs", if (sorted.isEmpty()) 0.0 else sorted.average())
            .put("p95Ms", sorted.getOrNull(((sorted.size - 1) * 0.95).toInt()) ?: 0.0)
            .put("maxMs", sorted.lastOrNull() ?: 0.0).put("over33Ms", sorted.count { it > 33.0 })
    }
}
