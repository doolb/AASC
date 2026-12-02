package com.aasc.display

import org.junit.Assert.assertEquals
import org.junit.Test

class AsrWorkerPlanTest {
    private val topology = CpuTopology((0..3).map { it to 1200000L } + (4..7).map { it to 2400000L })

    @Test
    fun 两个大核独立且四个小核协作时只有三个音频槽() {
        assertEquals(
            listOf(AsrWorkerPlan(16L, 1, "big"), AsrWorkerPlan(32L, 1, "big"), AsrWorkerPlan(15L, 4, "little")),
            AsrWorkerPlanner.plan(topology.policy(2, 4))
        )
    }

    @Test
    fun 只有小核时多个小核共用一个多线程槽() {
        assertEquals(listOf(AsrWorkerPlan(15L, 4, "little")), AsrWorkerPlanner.plan(topology.policy(0, 4)))
    }

    @Test
    fun 只有大核时每个大核一个单线程槽() {
        assertEquals(3, AsrWorkerPlanner.plan(topology.policy(3, 0)).size)
        assertEquals(listOf(1, 1, 1), AsrWorkerPlanner.plan(topology.policy(3, 0)).map { it.numThreads })
    }

    @Test
    fun 拓扑无可用核心时保留自动调度单线程槽() {
        assertEquals(listOf(AsrWorkerPlan(0L, 1, "fallback")), AsrWorkerPlanner.plan(CpuTopology(emptyList()).policy(1, 1)))
    }
}
