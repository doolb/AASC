package com.aasc.display

/**
 * 根据当前可用内存决定 ASR recognizer 数量。
 *
 * 共享模型基础开销只计一次，额外 session 和组内推理线程单独预留可写工作内存。
 * 不能承载全部核组时回退一个槽；仅小核组时仍保留它的全部推理线程，不暗中改为单线程。
 * 这些是保守的准入估计，不代表 native arena 的硬内存上限。
 */
object AsrMemoryPolicy {
    const val DEFAULT_SHARED_MODEL_BUDGET_BYTES = 400L * 1024 * 1024
    const val ADDITIONAL_WORKER_BUDGET_BYTES = 192L * 1024 * 1024
    const val ADDITIONAL_THREAD_BUDGET_BYTES = 16L * 1024 * 1024

    fun chooseSlots(
        availableBytes: Long,
        requestedSlots: Int,
        sharedModelBudgetBytes: Long = DEFAULT_SHARED_MODEL_BUDGET_BYTES,
        additionalInferenceThreads: Int = 0
    ): Int {
        val requested = requestedSlots.coerceAtLeast(1)
        val budget = sharedModelBudgetBytes.coerceAtLeast(1L)
        if (availableBytes < budget) return 0
        val remaining = availableBytes - budget
        val threadBudget = additionalInferenceThreads.coerceAtLeast(0).toLong() * ADDITIONAL_THREAD_BUDGET_BYTES
        if (requested == 1) return if (remaining >= threadBudget) 1 else 0
        val extraBudget = (requested - 1).toLong() * ADDITIONAL_WORKER_BUDGET_BYTES + threadBudget
        return if (remaining >= extraBudget) requested else 1
    }
}
