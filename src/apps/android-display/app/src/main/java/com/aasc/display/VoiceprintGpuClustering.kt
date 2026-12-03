package com.aasc.display

/** 对GPU声纹做平均连接聚类；已知人数固定簇数，AUTO沿用0.5相似度阈值。 */
object VoiceprintGpuClustering {
    fun assign(embeddings: List<FloatArray>, requestedCount: Int): IntArray {
        require(requestedCount in VoiceprintSpeakerCount.AUTO..VoiceprintSpeakerCount.MAX)
        val count = embeddings.size
        if (count == 0) return IntArray(0)
        val similarities = Array(count) { FloatArray(count) { -1f } }
        val members = Array(count) { mutableListOf(it) }
        for (a in 0 until count) for (b in a + 1 until count) {
            val score = VoiceprintSimilarity.cosine(embeddings[a], embeddings[b]) ?: -1f
            similarities[a][b] = score; similarities[b][a] = score
        }
        val target = if (requestedCount == VoiceprintSpeakerCount.AUTO) 1 else minOf(requestedCount, count)
        var remaining = count
        while (remaining > target) {
            var first = -1; var second = -1; var best = -Float.MAX_VALUE
            for (a in 0 until count) if (members[a].isNotEmpty()) {
                for (b in a + 1 until count) if (members[b].isNotEmpty() && similarities[a][b] > best) {
                    first = a; second = b; best = similarities[a][b]
                }
            }
            if (first < 0 || (requestedCount == VoiceprintSpeakerCount.AUTO && best < 0.5f)) break
            val sizeA = members[first].size; val sizeB = members[second].size
            for (other in 0 until count) if (other != first && other != second && members[other].isNotEmpty()) {
                val score = (similarities[first][other] * sizeA + similarities[second][other] * sizeB) / (sizeA + sizeB)
                similarities[first][other] = score; similarities[other][first] = score
            }
            members[first].addAll(members[second]); members[second].clear(); remaining--
        }
        val labels = IntArray(count)
        var label = 0
        for (group in members) if (group.isNotEmpty()) {
            for (index in group) labels[index] = label
            label++
        }
        return labels
    }
}
