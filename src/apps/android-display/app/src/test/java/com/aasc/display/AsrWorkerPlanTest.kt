package com.aasc.display

import org.junit.Assert.assertEquals
import org.junit.Test

class AsrWorkerPlanTest {
    private val topology = CpuTopology((0..3).map { it to 1200000L } + (4..7).map { it to 2400000L })

    @Test
    fun ASR选核严格保留一大一小不使用其他能力的总核数优先规则() {
        val selected = AsrWorkerPlanner.selectCpus(topology, 1, 1)
        assertEquals(listOf(4), selected.bigCpus)
        assertEquals(listOf(0), selected.littleCpus)
        assertEquals(listOf("big", "little"), AsrWorkerPlanner.plan(selected).map { it.group })
        // 共享原语保留原行为，防止ASR修复同时改变TTS或LLM策略。
        assertEquals(listOf(4, 5), topology.policy(1, 1, preferBigCores = true).bigCpus)
    }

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
