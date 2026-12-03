package com.aasc.display

// 伪代码：docs/spec/device-speech-inference.md中的设备配置与模型生命周期。
/** 启用意图立即生效；执行锁只串行化原生任务与释放，不让关闭配置等待模型推理。 */
class SpeechInferenceLifecycle {
    private val stateLock = Any()
    private val executionLock = Any()
    @Volatile var enabled = false
        private set
    @Volatile private var generation = 0L

    fun configure(next: Boolean): Long = synchronized(stateLock) {
        if (enabled != next) { generation += 1L; enabled = next }
        generation
    }
    fun capture(): Long? = synchronized(stateLock) { generation.takeIf { enabled } }
    fun isCurrent(ticket: Long): Boolean = enabled && generation == ticket

    /** 下载完成后再校验代次；关闭再开启时，旧准备任务不能复活或覆盖新引擎。 */
    fun <T> prepare(ticket: Long, retire: () -> Unit, action: () -> T): T? = synchronized(executionLock) {
        if (!isCurrent(ticket)) return@synchronized null
        val result = action()
        if (isCurrent(ticket)) result else { retire(); null }
    }
    /** 已进入原生执行的任务正常结束，尚未开始的旧代次任务明确拒绝。 */
    fun <T> execute(ticket: Long, action: () -> T): T? = synchronized(executionLock) {
        if (!isCurrent(ticket)) null else action()
    }
    fun releaseIfDisabled(action: () -> Unit) = synchronized(executionLock) { if (!enabled) action() }
}
