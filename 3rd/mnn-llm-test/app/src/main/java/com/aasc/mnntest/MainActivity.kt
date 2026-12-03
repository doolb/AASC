package com.aasc.mnntest

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.widget.*
import com.aasc.display.CpuCluster
import java.io.File
import java.util.concurrent.Executors

/** 原生独立测试界面：模型状态与输出可复制，输入不进入正式端聊天或服务配置。 */
class MainActivity : Activity() {
    private val topology = CpuCluster.detect()
    private lateinit var controller: TestSessionController
    private lateinit var status: TextView
    private lateinit var metrics: TextView
    private lateinit var output: TextView
    private lateinit var cpuStatus: TextView
    private lateinit var prompt: EditText
    private lateinit var big: EditText
    private lateinit var little: EditText
    private lateinit var tokens: EditText
    private lateinit var thinking: Switch
    private lateinit var imageLabel: TextView
    private lateinit var run: Button
    private lateinit var load: Button
    private lateinit var release: Button
    private lateinit var stop: Button
    private lateinit var pick: Button
    private var image: File? = null
    @Volatile private var alive = true
    private var importing = false
    private val importer = Executors.newSingleThreadExecutor()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val scroll = ScrollView(this)
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (16 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.rgb(246, 248, 252))
        }
        scroll.addView(page)
        setContentView(scroll)
        fun label(text: String, size: Float = 15f): TextView = TextView(this).also {
            it.text = text; it.textSize = size; it.setPadding(0, 8, 0, 8); page.addView(it)
        }
        fun field(hint: String, value: String, number: Boolean = false): EditText {
            label(hint)
            return EditText(this).also {
            it.hint = hint; it.setText(value)
            it.inputType = if (number) InputType.TYPE_CLASS_NUMBER else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            page.addView(it)
            }
        }
        fun row(vararg buttons: Pair<String, () -> Unit>): List<Button> {
            val layout = LinearLayout(this)
            page.addView(layout)
            return buttons.map { (name, action) -> Button(this).also {
                it.text = name; it.setOnClickListener { action() }
                layout.addView(it, LinearLayout.LayoutParams(0, -2, 1f))
            } }
        }
        label("Qwen3.5 · MNN 独立测试", 23f)
        label("0.8B Claude Opus 蒸馏版 · 本地文本与图片推理\n每次运行使用独立上下文")
        status = label("准备模型文件…")
        cpuStatus = label("设备大核 ${topology.bigCpus} · 小核 ${topology.littleCpus}")
        big = field("大核数", minOf(2, topology.bigCpus.size).toString(), true)
        little = field("小核数", if (topology.bigCpus.isEmpty()) "1" else "0", true)
        label("核数修改在下一次加载/运行时生效")
        tokens = field("最大输出token数（1–2048）", "128", true)
        thinking = Switch(this).apply { text = "思考模式：开启"; isChecked = true; isEnabled = false; page.addView(this) }
        prompt = field("输入测试问题", "请用一句话介绍你自己。")
        imageLabel = label("未选择图片")
        val imageButtons = row("选择图片" to { startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            type = "image/*"; addCategory(Intent.CATEGORY_OPENABLE)
        }, 10) }, "移除图片" to { image?.delete(); image = null; imageLabel.text = "未选择图片" })
        pick = imageButtons[0]
        val controls = row("加载" to { perform(false) }, "开始" to { perform(true) }, "停止" to { controller.cancel() }, "释放" to { controller.release() })
        load = controls[0]; run = controls[1]; stop = controls[2]; release = controls[3]
        row("清空输出" to { output.text = "" })
        metrics = label("尚无本次运行统计")
        output = label("", 17f).apply { setTextIsSelectable(true); minLines = 6 }
        controller = TestSessionController(NativeTestEngine(), {
            BundledModelInstaller(filesDir) { assets.open(it) }.prepare()
        }, TestMetrics::capture) { view -> runOnUiThread { if (alive) render(view) } }
        controller.start(null)
    }
    private fun render(view: SessionView) {
        status.text = view.status
        metrics.text = view.metrics
        output.text = view.output
        cpuStatus.text = "设备大核 ${topology.bigCpus} · 小核 ${topology.littleCpus}\n${view.cpu}"
        listOf(run, load, release).forEach { it.isEnabled = !view.busy && !importing }
        pick.isEnabled = !importing
        stop.isEnabled = view.busy
    }
    private fun perform(generate: Boolean) {
        try {
            val b = big.text.toString().toIntOrNull() ?: error("请输入大核数")
            val l = little.text.toString().toIntOrNull() ?: error("请输入小核数")
            check(b in 0..topology.bigCpus.size && l in 0..topology.littleCpus.size && b + l > 0) { "核数须在设备范围内，且至少选择一个核" }
            val policy = topology.policy(b, l, false)
            val count = tokens.text.toString().toIntOrNull() ?: error("请输入最大输出token数")
            check(count in 1..2048) { "最大输出token数须为1–2048" }
            val request = if (generate) {
                val text = prompt.text.toString().trim()
                check(text.isNotEmpty() || image != null) { "请输入问题或选择图片" }
                // 每次提交持有自己的一份小型图片，之后移除/重选不会删除运行中请求的输入。
                val copy = image?.let { source -> File.createTempFile("request-", ".image", cacheDir).also { source.copyTo(it, overwrite = true) } }
                TestRequest(text.ifEmpty { "请描述这张图片。" }, copy, thinking.isChecked, count)
            } else null
            if (!controller.start(policy, request)) { request?.image?.delete(); toast("当前步骤尚未结束") }
        } catch (error: Exception) { toast(error.message ?: "输入无效") }
    }
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        val uri = data?.data ?: return
        if (requestCode != 10 || resultCode != RESULT_OK) return
        importing = true
        render(controller.snapshot())
        importer.execute {
            val target = File.createTempFile("selected-", ".image", cacheDir)
            try {
                contentResolver.openInputStream(uri)?.use { source -> target.outputStream().use { out ->
                    val buffer = ByteArray(65536)
                    var size = 0L
                    while (true) {
                        val n = source.read(buffer); if (n < 0) break
                        size += n; check(size <= 20 * 1024 * 1024) { "图片文件不能超过20MiB" }
                        out.write(buffer, 0, n)
                    }
                } } ?: error("无法读取图片")
                runOnUiThread {
                    if (alive) {
                        image?.delete(); image = target; imageLabel.text = "已选择图片（${target.length() / 1024} KiB）"
                        importing = false; render(controller.snapshot())
                    } else target.delete()
                }
            } catch (error: Exception) {
                target.delete()
                runOnUiThread { if (alive) { importing = false; render(controller.snapshot()); toast(error.message ?: "图片读取失败") } }
            }
        }
    }
    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()
    override fun onDestroy() {
        alive = false
        controller.close()
        importer.shutdown()
        image?.delete()
        super.onDestroy()
    }
}
