package com.aasc.display

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class VoiceprintGpuClusteringTest {
    @Test fun autoMergesSimilarRegionsAndSeparatesDistinctSpeakers() {
        val labels = VoiceprintGpuClustering.assign(listOf(floatArrayOf(1f, 0f), floatArrayOf(0f, 1f), floatArrayOf(0.99f, 0.01f)), 0)
        assertArrayEquals(intArrayOf(0, 1, 0), labels)
    }
    @Test fun knownCountIsFixedEvenWhenAllRegionsHaveSimilarEmbeddings() {
        val labels = VoiceprintGpuClustering.assign(List(3) { floatArrayOf(1f, 0f) }, 2)
        assertEquals(2, labels.toSet().size)
    }
    @Test fun singleSpeakerSettingMergesDistinctRegions() {
        assertArrayEquals(intArrayOf(0, 0), VoiceprintGpuClustering.assign(listOf(floatArrayOf(1f, 0f), floatArrayOf(0f, 1f)), 1))
    }
    @Test fun statusReadsDoNotWaitForActiveInferenceLocks() {
        // 先完成纯状态对象初始化，不创建任何原生模型。
        AsrEngine.gpuOptions(); VoiceprintEngine.options()
        val locked = java.util.concurrent.CountDownLatch(1)
        val release = java.util.concurrent.CountDownLatch(1)
        val holder = Thread {
            synchronized(AsrEngine) { synchronized(VoiceprintEngine) {
                locked.countDown(); release.await()
            } }
        }
        val reader = java.util.concurrent.Executors.newSingleThreadExecutor()
        holder.start()
        try {
            check(locked.await(5, java.util.concurrent.TimeUnit.SECONDS))
            reader.submit<Boolean> {
                AsrEngine.gpuOptions(); AsrEngine.isLoaded; AsrEngine.currentPolicy(); AsrEngine.runtimeSnapshot(); VoiceprintEngine.options(); true
            }.get(1, java.util.concurrent.TimeUnit.SECONDS)
        } finally { release.countDown(); holder.join(5000); reader.shutdownNow() }
    }
    @Test fun emptyAndInsufficientRegionsRemainBounded() {
        assertEquals(0, VoiceprintGpuClustering.assign(emptyList(), 0).size)
        assertArrayEquals(intArrayOf(0), VoiceprintGpuClustering.assign(listOf(floatArrayOf(1f, 0f)), 5))
    }
}
