package com.aasc.mnntest

import android.os.Debug
import android.os.Process
import java.io.File
import java.util.Locale

object TestMetrics {
    /** PSS覆盖本测试进程；native heap单列，不能与PSS相加。 */
    fun capture(): String {
        val memory = Debug.MemoryInfo()
        Debug.getMemoryInfo(memory)
        val cpus = try {
            File("/proc/self/task/${Process.myTid()}/status").useLines { lines ->
                lines.firstOrNull { it.startsWith("Cpus_allowed_list:") }?.substringAfter(':')?.trim()
            }
        } catch (_: Exception) { null }
        return String.format(Locale.ROOT, "本进程PSS %.1f MiB · native heap %.1f MiB\n工作线程允许CPU %s",
            memory.totalPss / 1024.0, Debug.getNativeHeapAllocatedSize() / 1048576.0, cpus ?: "未读取")
    }
}
