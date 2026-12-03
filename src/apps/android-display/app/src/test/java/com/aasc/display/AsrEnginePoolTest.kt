package com.aasc.display

import java.io.File
import java.util.Collections
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeoutException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.fail
import org.junit.Assert.assertTrue
import org.junit.Test

class AsrEnginePoolTest {

    @Test
    fun 小核组在绑定线程中创建多线程引擎且每次只识别一条() {
        val factoryThread = mutableListOf<String>()
        val masks = Collections.synchronizedList(mutableListOf<Long>())
        val counts = mutableListOf<Int>()
        val active = AtomicInteger(0)
        val maxActive = AtomicInteger(0)
        val factory = object : AsrEnginePool.RecognizerFactory {
            override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
                counts += numThreads
                factoryThread += Thread.currentThread().name
                assertEquals(listOf(15L), masks.toList())
                return object : AsrEnginePool.Recognizer {
                    override fun recognize(samples: FloatArray): String {
                        assertEquals(factoryThread.single(), Thread.currentThread().name)
                        val currentActive = active.incrementAndGet()
                        maxActive.updateAndGet { maxOf(it, currentActive) }
                        try {
                            Thread.sleep(30)
                            return samples.first().toInt().toString()
                        } finally { active.decrementAndGet() }
                    }
                    override fun release() = Unit
                }
            }
        }
        val policy = CpuTopology((0..3).map { it to 1200000L } + listOf(4 to 2400000L)).policy(0, 4)
        val pool = AsrEnginePool.configure(policy, File("model"), File("tokens"),
            recognizerFactory = factory, affinityApplier = { masks.add(it); true })
        val callers = Executors.newFixedThreadPool(3)
        try {
            val results = (1..3).map { n -> callers.submit(Callable { pool.recognize(floatArrayOf(n.toFloat())) }) }
            assertEquals(listOf("1", "2", "3"), results.map { it.get(3, TimeUnit.SECONDS) }.sorted())
            assertEquals(listOf(4), counts)
            assertEquals(1, maxActive.get())
            assertEquals(listOf(15L, 15L, 15L, 15L), masks.toList())
        } finally { pool.retire(); callers.shutdownNow() }
    }

    @Test
    fun 两大核四小核最多同时识别三条且保留小核四线程配置() {
        val running = CountDownLatch(3)
        val finish = CountDownLatch(1)
        val threadCounts = mutableListOf<Int>()
        val releaseCount = AtomicInteger(0)
        val factory = object : AsrEnginePool.RecognizerFactory {
            override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
                threadCounts += numThreads
                return object : AsrEnginePool.Recognizer {
                    override fun recognize(samples: FloatArray): String {
                        running.countDown()
                        assertTrue(finish.await(3, TimeUnit.SECONDS))
                        return samples.first().toInt().toString()
                    }
                    override fun release() { releaseCount.incrementAndGet() }
                }
            }
        }
        val policy = CpuTopology((0..3).map { it to 1200000L } + (4..5).map { it to 2400000L }).policy(2, 4)
        val pool = AsrEnginePool.configure(policy, File("model"), File("tokens"),
            recognizerFactory = factory, affinityApplier = { true })
        val callers = Executors.newFixedThreadPool(4)
        try {
            val first = (1..3).map { n -> callers.submit(Callable { pool.recognize(floatArrayOf(n.toFloat())) }) }
            assertTrue(running.await(2, TimeUnit.SECONDS))
            val fourth = callers.submit(Callable { pool.recognize(floatArrayOf(4f)) })
            assertEquals(listOf(1, 1, 4), threadCounts)
            assertFalse(fourth.isDone)
            finish.countDown()
            assertEquals(listOf("1", "2", "3"), first.map { it.get(3, TimeUnit.SECONDS) }.sorted())
            assertEquals("4", fourth.get(3, TimeUnit.SECONDS))
        } finally { finish.countDown(); pool.retire(); callers.shutdownNow() }
        assertEquals(3, releaseCount.get())
    }

    @Test
    fun 并发上限等于大小核数量且超过后排队() {
        val recognizer = RecordingRecognizerFactory(operationDelayMs = 120)
        val policy = CpuTopology(
            listOf(
                0 to 1200000L,
                1 to 1200000L,
                2 to 2400000L
            )
        ).policy(bigCoreCount = 1, littleCoreCount = 1)
        val pool = AsrEnginePool.configure(
            policy = policy,
            modelFile = File("model.int8.onnx"),
            tokensFile = File("tokens.txt"),
            recognizerFactory = recognizer,
            affinityApplier = { true }
        )
        val startLine = CountDownLatch(1)
        val executor = Executors.newFixedThreadPool(3)

        try {
            val futures = (1..3).map { index ->
                executor.submit(Callable<String> {
                    assertTrue(startLine.await(2, TimeUnit.SECONDS))
                    pool.recognize(floatArrayOf(index.toFloat()))
                })
            }
            startLine.countDown()
            val results = futures.map { it.get(2, TimeUnit.SECONDS) }

            assertEquals(listOf("ok-1", "ok-2", "ok-3"), results.sorted())
            assertEquals(2, recognizer.maxConcurrentObserved.get())
        } finally {
            pool.retire()
            executor.shutdownNow()
        }
    }

    @Test
    fun affinity失败不会让识别请求失败且slot会归还() {
        val recognizer = RecordingRecognizerFactory(operationDelayMs = 1)
        val affinityMasks = Collections.synchronizedList(mutableListOf<Long>())
        val policy = CpuTopology(listOf(0 to 1200000L)).policy(bigCoreCount = 0, littleCoreCount = 1)
        val pool = AsrEnginePool.configure(
            policy = policy,
            modelFile = File("model.int8.onnx"),
            tokensFile = File("tokens.txt"),
            recognizerFactory = recognizer,
            affinityApplier = { mask ->
                affinityMasks.add(mask)
                false
            }
        )

        try {
            assertEquals("ok-1", pool.recognize(floatArrayOf(1f)))
            assertEquals("ok-2", pool.recognize(floatArrayOf(2f)))
            assertEquals(listOf(1L, 1L, 1L), affinityMasks.toList())
        } finally {
            pool.retire()
        }
    }

    @Test
    fun 预热会让每个recognizer_slot至少执行一次真实识别() {
        val recognizerCalls = AtomicInteger(0)
        val factory = object : AsrEnginePool.RecognizerFactory {
            override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
                return object : AsrEnginePool.Recognizer {
                    override fun recognize(samples: FloatArray): String {
                        recognizerCalls.incrementAndGet()
                        return ""
                    }

                    override fun release() = Unit
                }
            }
        }
        val policy = CpuTopology(
            listOf(0 to 1200000L, 1 to 2400000L)
        ).policy(bigCoreCount = 1, littleCoreCount = 1)
        val pool = AsrEnginePool.configure(
            policy = policy,
            modelFile = File("model.int8.onnx"),
            tokensFile = File("tokens.txt"),
            recognizerFactory = factory,
            affinityApplier = { true }
        )

        try {
            pool.warmup(FloatArray(1600))
            assertEquals(2, recognizerCalls.get())
        } finally {
            pool.retire()
        }
    }

    @Test
    fun retire后旧池已排队请求仍会被旧slot服务() {
        val firstStarted = CountDownLatch(1)
        val releaseFirst = CountDownLatch(1)
        val recognizer = BlockingFirstRecognizerFactory(firstStarted, releaseFirst)
        val policy = CpuTopology(listOf(0 to 1200000L)).policy(bigCoreCount = 0, littleCoreCount = 1)
        val pool = AsrEnginePool.configure(
            policy = policy,
            modelFile = File("model.int8.onnx"),
            tokensFile = File("tokens.txt"),
            recognizerFactory = recognizer,
            affinityApplier = { true }
        )
        val executor = Executors.newFixedThreadPool(2)

        try {
            val first = executor.submit(Callable { pool.recognize(floatArrayOf(1f)) })
            assertTrue(firstStarted.await(2, TimeUnit.SECONDS))
            // 明确在 retire 前接纳第二条请求，避免用线程调度快慢决定是否已进入旧池。
            pool.retain()
            val second = executor.submit(Callable {
                try { pool.recognizeRetained(floatArrayOf(2f)) } finally { pool.releaseRetain() }
            })

            pool.retire()
            assertFalse("第二个请求应先在旧池队列等待", second.isDone)
            releaseFirst.countDown()

            assertEquals("ok-1", first.get(2, TimeUnit.SECONDS))
            assertEquals("ok-2", second.get(2, TimeUnit.SECONDS))
            assertEquals(1, recognizer.releaseCount.get())
        } catch (e: TimeoutException) {
            releaseFirst.countDown()
            throw e
        } finally {
            pool.retire()
            executor.shutdownNow()
        }
    }

    @Test
    fun recognizer构造发生OOM时释放已经创建的slot() {
        val releaseCount = AtomicInteger(0)
        val factory = object : AsrEnginePool.RecognizerFactory {
            private val createCount = AtomicInteger(0)

            override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
                if (createCount.incrementAndGet() == 2) throw OutOfMemoryError("test oom")
                return object : AsrEnginePool.Recognizer {
                    override fun recognize(samples: FloatArray): String = "ok"

                    override fun release() {
                        releaseCount.incrementAndGet()
                    }
                }
            }
        }
        val policy = CpuTopology(
            listOf(0 to 1200000L, 1 to 2400000L)
        ).policy(bigCoreCount = 1, littleCoreCount = 1)

        try {
            AsrEnginePool.configure(
                policy = policy,
                modelFile = File("model.int8.onnx"),
                tokensFile = File("tokens.txt"),
                recognizerFactory = factory,
                affinityApplier = { true }
            )
            fail("应向上层报告模型构造 OOM")
        } catch (error: OutOfMemoryError) {
            assertEquals(1, releaseCount.get())
        }
    }

    @Test
    fun 预热途中退休仍完成所有槽且拒绝新请求() {
        val started = CountDownLatch(1)
        val finish = CountDownLatch(1)
        val released = AtomicInteger(0)
        val calls = AtomicInteger(0)
        val factory = object : AsrEnginePool.RecognizerFactory {
            override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
                return object : AsrEnginePool.Recognizer {
                    override fun recognize(samples: FloatArray): String {
                        if (calls.incrementAndGet() == 1) {
                            started.countDown()
                            assertTrue(finish.await(2, TimeUnit.SECONDS))
                        }
                        return ""
                    }
                    override fun release() { released.incrementAndGet() }
                }
            }
        }
        val pool = AsrEnginePool.configure(CpuTopology(listOf(0 to 1200000L, 4 to 2400000L)).policy(1, 1),
            File("model"), File("tokens"), recognizerFactory = factory, affinityApplier = { true }, preferBigCores = true)
        val caller = Executors.newSingleThreadExecutor()
        try {
            val warmup = caller.submit(Callable { pool.warmup(FloatArray(1600)) })
            assertTrue(started.await(2, TimeUnit.SECONDS))
            pool.retire()
            finish.countDown()
            warmup.get(3, TimeUnit.SECONDS)
            assertEquals(2, calls.get())
            assertEquals(2, released.get())
            try {
                pool.recognize(floatArrayOf(1f))
                fail("已退休的池不能再接纳新请求")
            } catch (_: IllegalStateException) { /* 退休后明确拒绝，避免阻塞在已释放的空队列 */ }
        } finally { finish.countDown(); pool.retire(); caller.shutdownNow() }
    }

    @Test
    fun 优先派单保留一大一小且切换偏好不重建引擎() {
        val created = AtomicInteger(0)
        val released = AtomicInteger(0)
        val factory = object : AsrEnginePool.RecognizerFactory {
            override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
                val id = created.getAndIncrement()
                return object : AsrEnginePool.Recognizer {
                    override fun recognize(samples: FloatArray): String = id.toString()
                    override fun release() { released.incrementAndGet() }
                }
            }
        }
        val policy = AsrWorkerPlanner.selectCpus(CpuTopology(listOf(0 to 1200000L, 4 to 2400000L)), 1, 1)
        val pool = AsrEnginePool.configure(policy, File("model"), File("tokens"),
            recognizerFactory = factory, affinityApplier = { true }, preferBigCores = true)
        try {
            assertEquals(listOf(16L, 1L), pool.workerPlans.map { it.cpuMask })
            assertEquals("0", pool.recognize(floatArrayOf(1f)))
            assertEquals("0", pool.recognize(floatArrayOf(1f)))
            pool.setPreferBigCores(false)
            assertEquals("1", pool.recognize(floatArrayOf(1f)))
            assertEquals("0", pool.recognize(floatArrayOf(1f)))
            pool.setPreferBigCores(true)
            assertEquals("0", pool.recognize(floatArrayOf(1f)))
            assertEquals(2, created.get())
        } finally { pool.retire() }
        assertEquals(2, released.get())
    }

    @Test
    fun 大核忙时派小核并在两槽全忙时等待() {
        val bigStarted = CountDownLatch(1)
        val littleStarted = CountDownLatch(1)
        val finishBig = CountDownLatch(1)
        val finishLittle = CountDownLatch(1)
        val created = AtomicInteger(0)
        val factory = object : AsrEnginePool.RecognizerFactory {
            override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
                val id = created.getAndIncrement()
                return object : AsrEnginePool.Recognizer {
                    override fun recognize(samples: FloatArray): String {
                        val request = samples.first().toInt()
                        if (request == 1) { bigStarted.countDown(); assertTrue(finishBig.await(5, TimeUnit.SECONDS)) }
                        if (request == 2) { littleStarted.countDown(); assertTrue(finishLittle.await(5, TimeUnit.SECONDS)) }
                        return "$id-$request"
                    }
                    override fun release() = Unit
                }
            }
        }
        val policy = AsrWorkerPlanner.selectCpus(CpuTopology(listOf(0 to 1200000L, 4 to 2400000L)), 1, 1)
        val pool = AsrEnginePool.configure(policy, File("model"), File("tokens"),
            recognizerFactory = factory, affinityApplier = { true }, preferBigCores = true)
        val callers = Executors.newFixedThreadPool(3)
        try {
            val first = callers.submit(Callable { pool.recognize(floatArrayOf(1f)) })
            assertTrue(bigStarted.await(3, TimeUnit.SECONDS))
            val second = callers.submit(Callable { pool.recognize(floatArrayOf(2f)) })
            assertTrue(littleStarted.await(3, TimeUnit.SECONDS))
            val entered = CountDownLatch(1)
            val third = callers.submit(Callable { entered.countDown(); pool.recognize(floatArrayOf(3f)) })
            assertTrue(entered.await(3, TimeUnit.SECONDS))
            assertFalse(third.isDone)
            finishBig.countDown()
            assertEquals("0-1", first.get(3, TimeUnit.SECONDS))
            assertEquals("0-3", third.get(3, TimeUnit.SECONDS))
            finishLittle.countDown()
            assertEquals("1-2", second.get(3, TimeUnit.SECONDS))
        } finally { finishBig.countDown(); finishLittle.countDown(); pool.retire(); callers.shutdownNow() }
    }

    @Test
    fun 开启优先大核时每槽预热恰好一次且异常不丢槽() {
        val created = AtomicInteger(0)
        val calls = listOf(AtomicInteger(0), AtomicInteger(0))
        val failOnce = java.util.concurrent.atomic.AtomicBoolean(true)
        val factory = object : AsrEnginePool.RecognizerFactory {
            override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
                val id = created.getAndIncrement()
                return object : AsrEnginePool.Recognizer {
                    override fun recognize(samples: FloatArray): String {
                        calls[id].incrementAndGet()
                        if (failOnce.compareAndSet(true, false)) throw IllegalStateException("预热模拟异常")
                        return id.toString()
                    }
                    override fun release() = Unit
                }
            }
        }
        val policy = AsrWorkerPlanner.selectCpus(CpuTopology(listOf(0 to 1200000L, 4 to 2400000L)), 1, 1)
        val pool = AsrEnginePool.configure(policy, File("model"), File("tokens"),
            recognizerFactory = factory, affinityApplier = { true }, preferBigCores = true)
        try {
            try { pool.warmup(FloatArray(1600)); fail("预热异常必须报告") } catch (_: IllegalStateException) { }
            calls.forEach { it.set(0) }
            pool.warmup(FloatArray(1600))
            assertEquals(listOf(1, 1), calls.map { it.get() })
        } finally { pool.retire() }
    }

    @Test
    fun 同一池两个预热调用不会各占部分槽互相等待() {
        val created = AtomicInteger(0)
        val calls = listOf(AtomicInteger(0), AtomicInteger(0))
        val firstBigStarted = CountDownLatch(1)
        val allowFirstBig = CountDownLatch(1)
        val factory = object : AsrEnginePool.RecognizerFactory {
            override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
                val id = created.getAndIncrement()
                return object : AsrEnginePool.Recognizer {
                    override fun recognize(samples: FloatArray): String {
                        if (id == 0 && calls[id].incrementAndGet() == 1) {
                            firstBigStarted.countDown()
                            assertTrue(allowFirstBig.await(5, TimeUnit.SECONDS))
                        } else if (id != 0) calls[id].incrementAndGet()
                        return ""
                    }
                    override fun release() = Unit
                }
            }
        }
        val pool = AsrEnginePool.configure(AsrWorkerPlanner.selectCpus(CpuTopology(listOf(0 to 1200000L, 4 to 2400000L)), 1, 1),
            File("model"), File("tokens"), recognizerFactory = factory, affinityApplier = { true }, preferBigCores = true)
        val callers = Executors.newFixedThreadPool(2)
        try {
            val first = callers.submit(Callable { pool.warmup(FloatArray(1600)) })
            assertTrue(firstBigStarted.await(3, TimeUnit.SECONDS))
            val entered = CountDownLatch(1)
            val second = callers.submit(Callable { entered.countDown(); pool.warmup(FloatArray(1600)) })
            assertTrue(entered.await(3, TimeUnit.SECONDS))
            allowFirstBig.countDown()
            first.get(5, TimeUnit.SECONDS)
            second.get(5, TimeUnit.SECONDS)
            assertEquals(listOf(2, 2), calls.map { it.get() })
        } finally { allowFirstBig.countDown(); pool.retire(); callers.shutdownNow() }
    }

    private class RecordingRecognizerFactory(
        private val operationDelayMs: Long
    ) : AsrEnginePool.RecognizerFactory {
        private val active = AtomicInteger(0)
        val maxConcurrentObserved = AtomicInteger(0)

        override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
            return object : AsrEnginePool.Recognizer {
                override fun recognize(samples: FloatArray): String {
                    val nowActive = active.incrementAndGet()
                    maxConcurrentObserved.updateAndGet { previous -> maxOf(previous, nowActive) }
                    try {
                        Thread.sleep(operationDelayMs)
                        return "ok-${samples.first().toInt()}"
                    } finally {
                        active.decrementAndGet()
                    }
                }

                override fun release() = Unit
            }
        }
    }

    private class BlockingFirstRecognizerFactory(
        private val firstStarted: CountDownLatch,
        private val releaseFirst: CountDownLatch
    ) : AsrEnginePool.RecognizerFactory {
        private val calls = AtomicInteger(0)
        val releaseCount = AtomicInteger(0)

        override fun create(modelFile: File, tokensFile: File, language: String, numThreads: Int): AsrEnginePool.Recognizer {
            return object : AsrEnginePool.Recognizer {
                override fun recognize(samples: FloatArray): String {
                    val call = calls.incrementAndGet()
                    if (call == 1) {
                        firstStarted.countDown()
                        assertTrue(releaseFirst.await(2, TimeUnit.SECONDS))
                    }
                    return "ok-${samples.first().toInt()}"
                }

                override fun release() {
                    releaseCount.incrementAndGet()
                }
            }
        }
    }
}
