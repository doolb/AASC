package com.aasc.display

import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AsrSlotSchedulerTest {
    @Test
    fun 大核归还到队尾后仍优先于空闲小核() {
        val scheduler = AsrSlotScheduler(listOf("big", "little"), { it.startsWith("big") }, true)
        repeat(4) {
            assertEquals("big", scheduler.take())
            scheduler.offer("big")
        }
    }

    @Test
    fun 同类大核按归还先后轮换() {
        val scheduler = AsrSlotScheduler(listOf("big1", "little", "big2"), { it.startsWith("big") }, true)
        assertEquals("big1", scheduler.take())
        scheduler.offer("big1")
        assertEquals("big2", scheduler.take())
    }

    @Test
    fun 原位切换偏好后关闭模式恢复FIFO() {
        val scheduler = AsrSlotScheduler(listOf("little", "big"), { it == "big" }, false)
        scheduler.setPreferBigCores(true)
        assertEquals("big", scheduler.take())
        scheduler.offer("big")
        scheduler.setPreferBigCores(false)
        assertEquals("little", scheduler.take())
        assertEquals("big", scheduler.take())
    }

    @Test
    fun 大核忙时立即用小核且全忙时等待归还() {
        val scheduler = AsrSlotScheduler(listOf("big", "little"), { it == "big" }, true)
        assertEquals("big", scheduler.take())
        assertEquals("little", scheduler.take())
        val executor = Executors.newSingleThreadExecutor()
        val entered = CountDownLatch(1)
        try {
            val waiting = executor.submit(Callable {
                entered.countDown()
                scheduler.take()
            })
            assertTrue(entered.await(3, TimeUnit.SECONDS))
            assertFalse(waiting.isDone)
            scheduler.offer("little")
            assertEquals("little", waiting.get(3, TimeUnit.SECONDS))
        } finally { executor.shutdownNow() }
    }

    @Test
    fun 只有小核或回退槽时开启偏好也能立即派单() {
        for (slot in listOf("little", "fallback")) {
            val scheduler = AsrSlotScheduler(listOf(slot), { it == "big" }, true)
            assertEquals(slot, scheduler.take())
        }
    }

    @Test
    fun 等待中断不会吞掉之后归还的槽() {
        val scheduler = AsrSlotScheduler<String>(emptyList(), { it == "big" }, true)
        val entered = CountDownLatch(1)
        val interrupted = AtomicBoolean(false)
        val thread = Thread {
            entered.countDown()
            try { scheduler.take() } catch (_: InterruptedException) { interrupted.set(true) }
        }
        thread.start()
        assertTrue(entered.await(3, TimeUnit.SECONDS))
        thread.interrupt()
        thread.join(3000)
        assertFalse(thread.isAlive)
        assertTrue(interrupted.get())
        scheduler.offer("big")
        assertEquals("big", scheduler.take())
    }

    @Test
    fun 并发领取不会把同一槽派给两个请求() {
        val scheduler = AsrSlotScheduler(listOf("big", "little"), { it == "big" }, true)
        val executor = Executors.newFixedThreadPool(2)
        val start = CountDownLatch(1)
        try {
            val requests = (1..2).map { executor.submit(Callable { start.await(); scheduler.take() }) }
            start.countDown()
            assertEquals(setOf("big", "little"), requests.map { it.get(3, TimeUnit.SECONDS) }.toSet())
        } finally { executor.shutdownNow() }
    }
}
