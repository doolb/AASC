package com.aasc.mnntest

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.aasc.display.CpuPolicy
import com.aasc.display.CpuAffinity
import com.aasc.display.MnnLlmEngine
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** 只适配请求，不修改主工程JNI；图片先在worker验证并转PNG，防止解码失败静默退化。 */
class NativeTestEngine : TestEngine {
    companion object {
        private val ownership = Any()
        private var owner: NativeTestEngine? = null
    }
    private var policy: CpuPolicy? = null
    private val engine = MnnLlmEngine { policy }
    private var affinityApplied = false
    override fun load(directory: File, policy: CpuPolicy) = synchronized(ownership) {
        check(owner == null || owner === this) { "上一会话正在退出，请稍后重试" }
        if (owner === this) release()
        owner = this
        this.policy = policy
        affinityApplied = CpuAffinity.applyCurrentThread(policy.cpuMask)
        try {
            check(engine.load(directory)) { "MNN native模型加载失败" }
            bindWorkers()
        } catch (error: Throwable) { release(); throw error }
    }
    override fun generate(request: TestRequest, onChunk: (String) -> Boolean): String {
        bindWorkers()
        val png = request.image?.let { decodeImage(it) }
        try {
            val prompt = (png?.let { "<img>${it.absolutePath}</img>\n" } ?: "") + request.text
            val messages = JSONArray().put(JSONObject().put("role", "user").put("content", prompt))
            return engine.generate(messages.toString(), request.maxTokens,
                JSONObject().put("enable_thinking", request.thinking),
                object : MnnLlmEngine.NativeProgressListener {
                    override fun onProgress(text: String?, endOfPrompt: Boolean): Boolean =
                        onChunk(if (endOfPrompt) "" else text.orEmpty())
                })
        } finally { png?.delete() }
    }
    private fun decodeImage(source: File): File {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(source.absolutePath, bounds)
        check(bounds.outWidth > 0 && bounds.outHeight > 0) { "所选文件不是可解码图片" }
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1024) sample *= 2
        val bitmap = BitmapFactory.decodeFile(source.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: error("图片解码失败")
        val png = File.createTempFile("mnn-image-", ".png", source.parentFile)
        try {
            png.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) { "图片转换失败" } }
            return png
        } catch (error: Throwable) { png.delete(); throw error }
        finally { bitmap.recycle() }
    }
    override fun cancel() = engine.cancel()
    override fun release() = synchronized(ownership) {
        if (owner === this) {
            engine.release()
            NativePoolControl.reset()
            owner = null
        }
    }
    override fun description(): String = if (affinityApplied) "绑核已应用" else "绑核失败，使用系统调度"
    private fun bindWorkers() {
        val selected = checkNotNull(policy)
        val status = JSONObject(NativePoolControl.workerStatus(selected.totalCoreCount, selected.cpuMask, true))
        check(status.getInt("threadCount") == selected.totalCoreCount) { "MNN实际线程数未更新" }
        val workers = status.getJSONArray("workers")
        affinityApplied = (0 until workers.length()).all { i ->
            val worker = workers.getJSONObject(i)
            val cpus = worker.getJSONArray("cpus")
            worker.getBoolean("ok") && (0 until cpus.length()).map { cpus.getInt(it) }.toSet() == selected.selectedCpus.toSet()
        }
    }
}
