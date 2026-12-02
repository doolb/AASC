package com.aasc.display

/**
 * ASR 的工作槽与推理线程分开规划。
 * 每个大核独立接收音频；全部选中的小核组成一个槽，在同一条音频内协作计算。
 */
data class AsrWorkerPlan(val cpuMask: Long, val numThreads: Int, val group: String)

object AsrWorkerPlanner {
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
