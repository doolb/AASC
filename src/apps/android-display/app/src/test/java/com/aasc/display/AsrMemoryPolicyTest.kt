package com.aasc.display

import org.junit.Assert.assertEquals
import org.junit.Test

class AsrMemoryPolicyTest {

    @Test
    fun 共享预算充足时保留请求的核组数量() {
        assertEquals(
            3,
            AsrMemoryPolicy.chooseSlots(
                availableBytes = 1400L * 1024 * 1024,
                requestedSlots = 3,
                sharedModelBudgetBytes = 400L * 1024 * 1024
            )
        )
    }

    @Test
    fun 不能承载多slot但能承载单slot时回退一个() {
        assertEquals(
            1,
            AsrMemoryPolicy.chooseSlots(
                availableBytes = 700L * 1024 * 1024,
                requestedSlots = 3,
                sharedModelBudgetBytes = 400L * 1024 * 1024
            )
        )
    }

    @Test
    fun 连单slot也不能承载时返回零() {
        assertEquals(
            0,
            AsrMemoryPolicy.chooseSlots(
                availableBytes = 399L * 1024 * 1024,
                requestedSlots = 3,
                sharedModelBudgetBytes = 400L * 1024 * 1024
            )
        )
    }

    @Test
    fun 两大核四小核只计一次模型预算并预留组内线程开销() {
        val mib = 1024L * 1024
        assertEquals(3, AsrMemoryPolicy.chooseSlots(832 * mib, 3, additionalInferenceThreads = 3))
        assertEquals(1, AsrMemoryPolicy.chooseSlots(831 * mib, 3, additionalInferenceThreads = 3))
        assertEquals(2, AsrMemoryPolicy.chooseSlots(640 * mib, 2, additionalInferenceThreads = 3))
    }

    @Test
    fun 单小核组内部线程预算不足时报错而非暗中减少线程() {
        val mib = 1024L * 1024
        assertEquals(0, AsrMemoryPolicy.chooseSlots(447 * mib, 1, additionalInferenceThreads = 3))
        assertEquals(1, AsrMemoryPolicy.chooseSlots(448 * mib, 1, additionalInferenceThreads = 3))
    }

    @Test
    fun 极大基础预算不会加法溢出后错误放行() {
        assertEquals(1, AsrMemoryPolicy.chooseSlots(Long.MAX_VALUE, 3, sharedModelBudgetBytes = Long.MAX_VALUE))
        assertEquals(0, AsrMemoryPolicy.chooseSlots(Long.MAX_VALUE, 1,
            sharedModelBudgetBytes = Long.MAX_VALUE, additionalInferenceThreads = 1))
    }
}
