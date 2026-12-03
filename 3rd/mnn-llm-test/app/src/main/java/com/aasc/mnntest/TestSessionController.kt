package com.aasc.mnntest

import com.aasc.display.CpuPolicy
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

interface TestEngine {
    fun load(directory: File, policy: CpuPolicy)
    fun generate(request: TestRequest, onChunk: (String) -> Boolean): String
    fun cancel()
    fun release()
    fun description(): String = ""
}
data class TestRequest(val text: String, val image: File?, val thinking: Boolean, val maxTokens: Int)
data class SessionView(
    val phase: String = "unloaded", val status: String = "等待准备模型", val output: String = "",
    val metrics: String = "", val cpu: String = "尚未加载"
) {
    val busy: Boolean get() = phase in setOf("preparing", "loading", "generating", "releasing")
}

/** 单worker串行控制所有指针变更；取消只在generating阶段调用，和释放共享短临界区。 */
class TestSessionController(
    private val engine: TestEngine,
    private val prepareModel: () -> File,
    private val memory: () -> String = { "" },
    observer: (SessionView) -> Unit
) {
    private val lock = Any()
    private val worker = Executors.newSingleThreadExecutor { task -> Thread(task, "mnn-test-worker") }
    private var observer: ((SessionView) -> Unit)? = observer
    private var view = SessionView()
    private var closed = false
    private var cancelled = AtomicBoolean(false)
    private var loadedPolicy: CpuPolicy? = null
    private var directory: File? = null
    private var prepareMs = 0L
    private var loadMs = 0L

    fun snapshot(): SessionView = synchronized(lock) { view }
    private fun publish(next: SessionView) = synchronized(lock) {
        view = next
        if (!closed) observer?.invoke(next)
    }
    private fun elapsed(start: Long) = (System.nanoTime() - start) / 1_000_000

    fun start(policy: CpuPolicy?, request: TestRequest? = null): Boolean = synchronized(lock) {
        if (closed || view.busy) return false
        require(request == null || policy != null)
        require(policy == null || policy.totalCoreCount > 0) { "至少选择一个可用CPU" }
        val token = AtomicBoolean(false)
        cancelled = token
        publish(view.copy(phase = if (directory == null) "preparing" else "loading", status = "准备中…", output = if (request != null) "" else view.output))
        worker.execute {
            try {
                if (directory == null) {
                    val start = System.nanoTime()
                    directory = prepareModel()
                    prepareMs = elapsed(start)
                }
                if (policy != null && !token.get()) {
                    if (loadedPolicy != policy) {
                        publish(snapshot().copy(phase = "loading", status = "加载模型…"))
                        synchronized(lock) { engine.release(); loadedPolicy = null }
                        val start = System.nanoTime()
                        engine.load(directory!!, policy)
                        loadMs = elapsed(start)
                        synchronized(lock) { loadedPolicy = policy }
                    }
                    publish(snapshot().copy(cpu = "已选CPU ${policy.selectedCpus} · ${policy.totalCoreCount}线程\n${engine.description()}"))
                }
                var firstMs: Long? = null
                var generateMs = 0L
                if (request != null && !token.get()) {
                    publish(snapshot().copy(phase = "generating", status = "生成中…"))
                    val start = System.nanoTime()
                    val raw = StringBuilder()
                    var lastPaint = 0L
                    val result = engine.generate(request) { chunk ->
                        if (token.get()) true else {
                            raw.append(chunk)
                            val visible = VisibleOutput.render(raw.toString(), request.thinking)
                            if (firstMs == null && visible.isNotBlank()) firstMs = elapsed(start)
                            if (elapsed(start) - lastPaint >= 80 || snapshot().output.isEmpty()) {
                                publish(snapshot().copy(output = visible))
                                lastPaint = elapsed(start)
                            }
                            token.get()
                        }
                    }
                    generateMs = elapsed(start)
                    if (!token.get()) publish(snapshot().copy(output = VisibleOutput.render(result, request.thinking)))
                }
                publish(snapshot().copy(
                    phase = if (loadedPolicy == null) "unloaded" else "ready",
                    status = if (token.get()) "已停止" else if (policy == null) "模型文件已就绪" else "就绪",
                    metrics = "模型准备 ${prepareMs}ms · 最近加载 ${loadMs}ms\n首可见输出 ${firstMs?.let { "${it}ms" } ?: "—"} · 本次生成 ${generateMs}ms\n${memory()}"
                ))
            } catch (error: Throwable) {
                synchronized(lock) { engine.release(); loadedPolicy = null }
                publish(snapshot().copy(phase = "error", status = error.message ?: error.javaClass.simpleName, metrics = memory()))
            } finally { request?.image?.delete() }
        }
        true
    }

    fun cancel(): Unit = synchronized(lock) {
        if (!view.busy) return
        cancelled.set(true)
        if (view.phase == "generating") engine.cancel()
        publish(view.copy(status = "正在停止，等待当前原生步骤结束…"))
    }
    fun release(): Boolean = synchronized(lock) {
        if (closed || view.busy) return false
        publish(view.copy(phase = "releasing", status = "释放模型…"))
        worker.execute {
            try {
                synchronized(lock) { engine.release(); loadedPolicy = null }
                publish(snapshot().copy(phase = "unloaded", status = "模型已释放", cpu = "尚未加载", metrics = memory()))
            } catch (error: Throwable) { publish(snapshot().copy(phase = "error", status = error.message ?: "释放失败")) }
        }
        true
    }
    fun close(): Unit = synchronized(lock) {
        if (closed) return
        cancel()
        closed = true
        observer = null
        worker.execute { synchronized(lock) { engine.release(); loadedPolicy = null } }
        worker.shutdown()
    }
}
