package com.aasc.mnntest

import com.aasc.display.CpuPolicy
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class SessionTest {
    private fun policy(cpu: Int) = CpuPolicy(listOf(cpu), emptyList(), 1L shl cpu, 1, 0, false, null)
    private class Fake : TestEngine {
        val loads = AtomicInteger()
        val calls = AtomicInteger()
        val cancels = AtomicInteger()
        var action: ((TestRequest, (String) -> Boolean) -> String)? = null
        var loading: (() -> Unit)? = null
        override fun load(directory: File, policy: CpuPolicy) { loads.incrementAndGet(); loading?.invoke() }
        override fun generate(request: TestRequest, onChunk: (String) -> Boolean): String {
            calls.incrementAndGet()
            return action?.invoke(request, onChunk) ?: "回答".also { onChunk(it) }
        }
        override fun cancel() { cancels.incrementAndGet() }
        override fun release() {}
    }
    private fun awaitIdle(queue: LinkedBlockingQueue<SessionView>): SessionView {
        repeat(20) {
            val view = queue.poll(2, TimeUnit.SECONDS) ?: error("状态超时")
            if (!view.busy) return view
        }
        error("未返回空闲状态")
    }
    private val request = TestRequest("问题", null, false, 8)

    @Test fun thoughtChunksNeverLeak() {
        assertEquals("", VisibleOutput.render("<thi", false))
        assertEquals("", VisibleOutput.render("<thinking>秘密</think", false))
        assertEquals("答案", VisibleOutput.render("<think>秘密</think>答案", false))
        assertEquals("答案", VisibleOutput.render("<thinking>秘密</thinking>答案", false))
        assertEquals("<think>内容", VisibleOutput.render("<think>内容", true))
    }
    @Test fun samePolicyReusesEngineAndChangeReloads() {
        val fake = Fake(); val queue = LinkedBlockingQueue<SessionView>()
        val session = TestSessionController(fake, { File("model") }, observer = { queue.offer(it) })
        try {
            assertTrue(session.start(policy(4), request)); assertEquals("回答", awaitIdle(queue).output)
            assertTrue(session.start(policy(4), request)); awaitIdle(queue)
            assertEquals(1, fake.loads.get())
            assertTrue(session.start(policy(0), request)); awaitIdle(queue)
            assertEquals(2, fake.loads.get())
        } finally { session.close() }
    }
    @Test fun duplicateRejectedAndCancelledOutputIgnored() {
        val fake = Fake(); val queue = LinkedBlockingQueue<SessionView>()
        val entered = CountDownLatch(1); val proceed = CountDownLatch(1)
        fake.action = { _, emit -> entered.countDown(); check(proceed.await(3, TimeUnit.SECONDS)); assertTrue(emit("迟到")); "迟到完整返回" }
        val session = TestSessionController(fake, { File("model") }, observer = { queue.offer(it) })
        try {
            assertTrue(session.start(policy(4), request)); assertTrue(entered.await(3, TimeUnit.SECONDS))
            assertFalse(session.start(policy(0), request)); assertFalse(session.release())
            session.cancel(); proceed.countDown()
            val view = awaitIdle(queue)
            assertEquals("已停止", view.status); assertEquals("", view.output)
            assertEquals(1, fake.cancels.get()); assertEquals(1, fake.calls.get())
        } finally { proceed.countDown(); session.close() }
    }
    @Test fun cancelWhileLoadingDoesNotTouchIncompleteNativePointer() {
        val fake = Fake(); val queue = LinkedBlockingQueue<SessionView>()
        val entered = CountDownLatch(1); val proceed = CountDownLatch(1)
        fake.loading = { entered.countDown(); check(proceed.await(3, TimeUnit.SECONDS)) }
        val session = TestSessionController(fake, { File("model") }, observer = { queue.offer(it) })
        try {
            session.start(policy(4), request); assertTrue(entered.await(3, TimeUnit.SECONDS))
            session.cancel(); assertEquals(0, fake.cancels.get()); proceed.countDown()
            assertEquals("已停止", awaitIdle(queue).status); assertEquals(0, fake.calls.get())
        } finally { proceed.countDown(); session.close() }
    }
    @Test fun closeSuppressesLateObserverAndRejectsNewWork() {
        val fake = Fake(); val observed = AtomicInteger()
        val entered = CountDownLatch(1); val proceed = CountDownLatch(1); val done = CountDownLatch(1)
        fake.action = { _, emit -> entered.countDown(); proceed.await(3, TimeUnit.SECONDS); emit("迟到"); done.countDown(); "迟到" }
        val session = TestSessionController(fake, { File("model") }, observer = { observed.incrementAndGet() })
        session.start(policy(4), request); assertTrue(entered.await(3, TimeUnit.SECONDS))
        session.close(); val count = observed.get(); proceed.countDown(); assertTrue(done.await(3, TimeUnit.SECONDS))
        assertFalse(session.start(policy(4), request)); assertEquals(count, observed.get())
    }
    @Test fun preparationFailureCanRetry() {
        val attempts = AtomicInteger(); val queue = LinkedBlockingQueue<SessionView>(); val fake = Fake()
        val session = TestSessionController(fake, { if (attempts.incrementAndGet() == 1) error("校验失败") else File("model") }, observer = { queue.offer(it) })
        try {
            session.start(policy(4), request); assertEquals("error", awaitIdle(queue).phase)
            session.start(policy(4), request); assertEquals("ready", awaitIdle(queue).phase)
        } finally { session.close() }
    }
}
