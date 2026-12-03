package com.aasc.asr

// CPU 大小核拓扑识别与核心选择工具（按 cpuinfo_max_freq 划分大核/小核，支持 4+4 / 1+3+4 / 1+4+3 等异构架构）。
enum class CpuCoreMode(val label: String) {
    AUTO("自动"),
    BIG("大核"),
    LITTLE("小核")
}

data class CpuTopology(
    val allCores: IntArray,
    val bigCores: IntArray,
    val littleCores: IntArray,
    val maxFreqsKhz: IntArray
) {
    fun maxCountFor(mode: CpuCoreMode): Int = when (mode) {
        CpuCoreMode.AUTO -> allCores.size.coerceAtLeast(1)
        CpuCoreMode.BIG -> bigCores.size.coerceAtLeast(1)
        CpuCoreMode.LITTLE -> littleCores.size.coerceAtLeast(1)
    }

    // 返回要绑定的物理核心列表；AUTO 模式返回全部核心（不限制大/小核）。
    fun selectAffinityCores(mode: CpuCoreMode, threadCount: Int): IntArray {
        val clamped = threadCount.coerceIn(1, maxCountFor(mode))
        return when (mode) {
            CpuCoreMode.AUTO -> allCores
            CpuCoreMode.BIG -> bigCores.copyOfRange(0, clamped.coerceAtMost(bigCores.size))
            CpuCoreMode.LITTLE -> littleCores.copyOfRange(0, clamped.coerceAtMost(littleCores.size))
        }
    }

    companion object {
        fun detect(): CpuTopology {
            val freqs = if (VulkanAsrNative.isLibraryLoaded) {
                try { VulkanAsrNative.nativeGetCpuMaxFreqs() } catch (_: Throwable) { IntArray(0) }
            } else {
                IntArray(0)
            }
            if (freqs.isNotEmpty()) return fromMaxFreqs(freqs)
            val n = Runtime.getRuntime().availableProcessors().coerceAtLeast(1)
            return fromMaxFreqs(IntArray(n) { 0 })
        }

        fun fromMaxFreqs(freqs: IntArray): CpuTopology {
            val n = freqs.size.coerceAtLeast(1)
            val all = IntArray(n) { it }
            val valid = freqs.filter { it > 0 }
            if (valid.isNotEmpty()) {
                val minFreq = valid.min()
                val maxFreq = valid.max()
                if (maxFreq > minFreq) {
                    val little = all.filter { freqs[it] == minFreq }.toIntArray()
                    // 大核按最高主频降序排列，1+3+4 架构选 1 核时优先超大核
                    val big = all.filter { freqs[it] > minFreq }
                        .sortedWith(compareByDescending<Int> { freqs[it] }.thenBy { it })
                        .toIntArray()
                    return CpuTopology(all, big, little, freqs.copyOf())
                }
            }
            // 同构或无法读取频率时的兜底划分
            val half = (n / 2).coerceAtLeast(1)
            val little = all.copyOfRange(0, half)
            val big = if (half < n) all.copyOfRange(half, n) else all
            return CpuTopology(all, big, little, freqs.copyOf())
        }
    }
}
