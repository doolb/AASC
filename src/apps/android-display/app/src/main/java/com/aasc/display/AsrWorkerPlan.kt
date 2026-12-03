package com.aasc.display

/**
 * ASR 的工作槽与推理线程分开规划。
 * 每个大核独立接收音频；全部选中的小核组成一个槽，在同一条音频内协作计算。
 */
data class AsrWorkerPlan(val cpuMask: Long, val numThreads: Int, val group: String)

/** CPU 策略、实际工作槽和派单偏好一起读取，避免观测到配置换代的中间状态。 */
data class AsrRuntimeSnapshot(
    val policy: CpuPolicy,
    val workers: List<AsrWorkerPlan>,
    val preferBigCores: Boolean
)

object AsrWorkerPlanner {
    /** ASR 严格保留配置核数；优先大核只交给空闲槽调度器，不改变选核类别。 */
    fun selectCpus(topology: CpuTopology, bigCoreCount: Int, littleCoreCount: Int): CpuPolicy =
        topology.policy(bigCoreCount, littleCoreCount, preferBigCores = false)

    fun plan(policy: CpuPolicy): List<AsrWorkerPlan> {
        val big = policy.bigCpus.distinct().sorted()
        val little = policy.littleCpus.distinct().filterNot { it in big }.sorted()
        val workers = big.map { AsrWorkerPlan(1L shl it, 1, "big") }.toMutableList()
        if (little.isNotEmpty()) {
            val mask = little.fold(0L) { previous, cpu -> previous or (1L shl cpu) }
            workers += AsrWorkerPlan(mask, little.size, "little")
        }
        return workers.ifEmpty { listOf(AsrWorkerPlan(0L, 1, "fallback")) }
    }
}
