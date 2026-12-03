package com.aasc.display

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test

class SpeechInferenceLifecycleTest {
    @Test fun startsDisabledUntilAuthoritativeConfigArrives() {
        assertNull(SpeechInferenceLifecycle().capture())
    }
    @Test fun disablingAndReenablingInvalidatesPreviousDownloads() {
        val lifecycle = SpeechInferenceLifecycle()
        val old = lifecycle.configure(true)
        lifecycle.configure(false); val fresh = lifecycle.configure(true)
        assertFalse(lifecycle.isCurrent(old)); assertTrue(lifecycle.isCurrent(fresh))
        assertNull(lifecycle.prepare(old, { fail("未创建资源不应释放") }) { fail("旧下载不得加载") })
    }
    @Test fun preparingModelIsRetiredWhenDisabledDuringLoad() {
        val lifecycle = SpeechInferenceLifecycle()
        val ticket = lifecycle.configure(true)
        var retired = false
        val value = lifecycle.prepare(ticket, { retired = true }) {
            lifecycle.configure(false)
            "已创建的原生句柄"
        }
        assertNull(value); assertTrue(retired)
    }
    @Test fun disablingDoesNotWaitForInferenceAndInFlightResultIsKept() {
        val lifecycle = SpeechInferenceLifecycle(); val ticket = lifecycle.configure(true)
        val entered = CountDownLatch(1); val finish = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(2)
        try {
            val result = pool.submit<String?> { lifecycle.execute(ticket) { entered.countDown(); finish.await(); "识别结果" } }
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            pool.submit<Long> { lifecycle.configure(false) }.get(1, TimeUnit.SECONDS)
            assertFalse(lifecycle.enabled)
            finish.countDown(); assertEquals("识别结果", result.get(5, TimeUnit.SECONDS))
        } finally { finish.countDown(); pool.shutdownNow() }
    }
    @Test fun releaseCannotDestroyResourcesAfterReenable() {
        val lifecycle = SpeechInferenceLifecycle()
        lifecycle.configure(true); lifecycle.configure(false); lifecycle.configure(true)
        lifecycle.releaseIfDisabled { fail("新配置重新启用后不得执行旧关闭释放") }
    }
    @Test fun cancelledDownloadDoesNotStartNetworkRequest() {
        try {
            ModelDownloader.downloadCancellable("http://127.0.0.1:1/never", java.io.File("unused"), null, { false }) { }
            fail("关闭设备必须取消下载")
        } catch (_: java.util.concurrent.CancellationException) { }
    }
}
