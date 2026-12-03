package com.aasc.display

import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * ASR 空闲槽调度器：核数量由外部规划，这里只决定领取哪个已经空闲的槽。
 *
 * 选择与移除在同一把锁内完成，避免两个请求拿到同一个 recognizer。
 * 没有空闲大核时立即使用其他空闲槽；所有槽都忙时等待条件变量，不自旋等待大核。
 */
internal class AsrSlotScheduler<T : Any>(
    initialSlots: Collection<T>,
    private val isBigCore: (T) -> Boolean,
    preferBigCores: Boolean
) {
    private val lock = ReentrantLock()
    private val available = lock.newCondition()
    private val idleSlots = ArrayList(initialSlots)
    private var preferBig = preferBigCores

    @Throws(InterruptedException::class)
    fun take(): T {
        lock.lockInterruptibly()
        try {
            while (idleSlots.isEmpty()) available.await()
            val index = if (preferBig) idleSlots.indexOfFirst(isBigCore).coerceAtLeast(0) else 0
            return idleSlots.removeAt(index)
        } finally {
            lock.unlock()
        }
    }

    fun offer(slot: T) {
        lock.withLock {
            // 同类大核也按归还先后轮换；关闭偏好时整队列恢复普通 FIFO 领取。
            idleSlots.add(slot)
            available.signal()
        }
    }

    fun setPreferBigCores(value: Boolean) {
        lock.withLock { preferBig = value }
    }

    fun drainTo(target: MutableCollection<T>) {
        lock.withLock {
            target.addAll(idleSlots)
            idleSlots.clear()
        }
    }
}
