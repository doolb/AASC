package com.aasc.mnntest

import android.app.Activity
import android.app.Instrumentation
import android.app.ActivityOptions
import android.content.Intent
import android.content.Context
import android.hardware.display.DisplayManager
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Bundle
import com.aasc.display.CpuCluster
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import android.widget.EditText
import android.widget.Button
import android.widget.Switch

/** 设备验收单独运行，不向正式服务发消息；结果写本测试应用私有文件供ADB读取。 */
class DeviceSmokeInstrumentation : Instrumentation() {
    private var uiOnly = false
    override fun onCreate(arguments: Bundle?) {
        uiOnly = arguments?.getString("ui_only") == "true"
        super.onCreate(arguments); start()
    }
    override fun onStart() {
        val results = JSONArray()
        val engine = NativeTestEngine()
        var safeToRelease = true
        try {
            // 保持测试应用可见，避免后台cpuset限制使大核亲和性验收失真。
            val displays = targetContext.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
            val display = if (displays.displays.any { it.displayId == 2 }) 2 else 0
            val monitor = addMonitor(MainActivity::class.java.name, null, false)
            runOnMainSync {
                targetContext.startActivity(Intent(targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
                    ActivityOptions.makeBasic().setLaunchDisplayId(display).toBundle())
            }
            waitForIdleSync()
            if (uiOnly) {
                val activity = waitForMonitorWithTimeout(monitor, 30000) ?: error("测试界面未启动")
                removeMonitor(monitor)
                fun views(): List<View> {
                    val all = mutableListOf<View>()
                    fun visit(view: View) {
                        all.add(view)
                        if (view is ViewGroup) for (i in 0 until view.childCount) visit(view.getChildAt(i))
                    }
                    visit(activity.findViewById(android.R.id.content))
                    return all
                }
                fun waitReady(label: String) {
                    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(150)
                    while (true) {
                        var ready = false
                        runOnMainSync { ready = views().filterIsInstance<Button>().first { it.text == label }.isEnabled }
                        if (ready) return
                        check(System.nanoTime() < deadline) { "界面等待超时：$label" }
                        Thread.sleep(100)
                    }
                }
                waitReady("开始")
                runOnMainSync {
                    val screen = views()
                    val mode = screen.filterIsInstance<Switch>().single()
                    check(mode.isChecked && !mode.isEnabled) { "本版须固定开启思考" }
                    screen.filterIsInstance<EditText>().first { it.hint.toString().contains("最大输出") }.setText("16")
                    screen.filterIsInstance<Button>().first { it.text == "开始" }.performClick()
                }
                waitReady("开始")
                val result = JSONObject().put("ok", true).put("thinkingEnabled", true)
                runOnMainSync {
                    val screen = views().filterIsInstance<TextView>()
                    val output = screen.single { it.isTextSelectable }.text.toString()
                    check(output.isNotBlank()) { "界面未显示生成内容" }
                    result.put("output", output)
                    result.put("metrics", screen.first { it.text.toString().startsWith("模型准备 ") }.text.toString())
                    result.put("cpu", screen.first { it.text.toString().contains("已选CPU") }.text.toString())
                    screen.filterIsInstance<Button>().first { it.text == "释放" }.performClick()
                }
                waitReady("开始")
                File(targetContext.filesDir, "ui-smoke.json").writeText(result.toString(2))
                finish(Activity.RESULT_OK, Bundle().apply { putString("stream", result.toString(2)) })
                return
            }
            removeMonitor(monitor)
            val directory = BundledModelInstaller(targetContext.filesDir) { targetContext.assets.open(it) }.prepare()
            val topology = CpuCluster.detect()
            val policies = listOf(2 to 0, minOf(4, topology.bigCpus.size) to 0, 1 to 1, 0 to 1).map { (b, l) -> topology.policy(b, l, false) }
            for ((index, policy) in policies.withIndex()) {
                engine.release()
                val loadStart = System.nanoTime()
                engine.load(directory, policy)
                val loadMs = (System.nanoTime() - loadStart) / 1_000_000
                val started = System.nanoTime()
                val output = engine.generate(TestRequest("1加1等于几？请只回答数字。", null, false, 16)) { false }
                check(output.isNotBlank()) { "CPU组合${index}返回空文本" }
                check(!VisibleOutput.render(output, false).contains("<think"))
                val pool = JSONObject(NativePoolControl.workerStatus(policy.totalCoreCount, policy.cpuMask, false))
                check(pool.getInt("threadCount") == policy.totalCoreCount) { "MNN实际线程数不匹配" }
                val nativeWorkers = pool.getJSONArray("workers")
                for (i in 0 until nativeWorkers.length()) {
                    val worker = nativeWorkers.getJSONObject(i)
                    val cpus = worker.getJSONArray("cpus")
                    check(worker.getBoolean("ok") && (0 until cpus.length()).map { cpus.getInt(it) }.toSet() == policy.selectedCpus.toSet()) {
                        "MNN参与计算的线程亲和性不匹配：$worker"
                    }
                }
                results.put(JSONObject().put("case", "text-$index").put("cpus", JSONArray(policy.selectedCpus))
                    .put("loadMs", loadMs).put("generateMs", (System.nanoTime() - started) / 1_000_000)
                    .put("text", output).put("nativeWorkers", nativeWorkers).put("metrics", TestMetrics.capture()))
                report("CPU组合$index ${policy.selectedCpus} 文本及worker亲和性通过")
            }
            engine.release(); engine.load(directory, policies[0])
            val bitmap = Bitmap.createBitmap(224, 224, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.RED) }
            val image = File(targetContext.cacheDir, "smoke-red.png")
            image.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }; bitmap.recycle()
            try {
                val text = engine.generate(TestRequest("图片主要是什么颜色？", image, false, 24)) { false }
                check(text.isNotBlank()) { "图片推理返回空文本" }
                results.put(JSONObject().put("case", "image").put("text", text).put("metrics", TestMetrics.capture()))
                report("图片推理完成")
            } finally { image.delete() }
            val thought = engine.generate(TestRequest("请计算2乘3。", null, true, 24)) { false }
            check(thought.isNotBlank())
            results.put(JSONObject().put("case", "thinking-on").put("text", thought))
            report("思考开启完成")
            val started = CountDownLatch(1)
            val stopped = CountDownLatch(1)
            var cancelledText = ""
            var generationError: Throwable? = null
            val thread = Thread {
                try { cancelledText = engine.generate(TestRequest("请详细解释从1到100的每个数字。", null, true, 512)) { started.countDown(); false } }
                catch (error: Throwable) { generationError = error }
                finally { stopped.countDown() }
            }
            safeToRelease = false
            thread.start(); check(started.await(120, TimeUnit.SECONDS)) { "取消用例未开始输出" }
            engine.cancel(); check(stopped.await(60, TimeUnit.SECONDS)) { "取消后未停止" }
            safeToRelease = true
            generationError?.let { throw it }
            results.put(JSONObject().put("case", "cancel").put("textLength", cancelledText.length))
            report("取消生成通过")
            val again = engine.generate(TestRequest("请回答：你好。", null, false, 16)) { false }
            check(again.isNotBlank())
            results.put(JSONObject().put("case", "after-cancel").put("text", again))
            report("取消后重跑通过")
            engine.release()
            val summary = JSONObject().put("ok", true).put("cases", results).put("releasedMetrics", TestMetrics.capture())
            File(targetContext.filesDir, "device-smoke.json").writeText(summary.toString(2))
            finish(Activity.RESULT_OK, Bundle().apply { putString("stream", summary.toString(2)) })
        } catch (error: Throwable) {
            val summary = JSONObject().put("ok", false).put("error", error.stackTraceToString()).put("cases", results)
            File(targetContext.filesDir, "device-smoke.json").writeText(summary.toString(2))
            finish(Activity.RESULT_CANCELED, Bundle().apply { putString("stream", summary.toString(2)) })
        } finally { if (safeToRelease) engine.release() }
    }
    private fun report(text: String) = sendStatus(0, Bundle().apply { putString("stream", "$text\n") })
}
