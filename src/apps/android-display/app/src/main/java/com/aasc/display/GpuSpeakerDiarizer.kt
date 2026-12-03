package com.aasc.display

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.nio.FloatBuffer
import kotlin.math.min

/** Pyannote只做轻量语音分割；说话人特征和聚类比较复用正式GPU提取器，避免第二份CPU声纹模型。 */
class GpuSpeakerDiarizer(path: String) : AutoCloseable {
    private val environment = OrtEnvironment.getEnvironment()
    private val session = OrtSession.SessionOptions().use { options ->
        options.setIntraOpNumThreads(1); options.setInterOpNumThreads(1)
        environment.createSession(path, options)
    }
    private val metadata = session.metadata.customMetadata
    private val window = metadata["window_size"]?.toIntOrNull() ?: 160000
    private val field = metadata["receptive_field_size"]?.toIntOrNull() ?: 991
    private val stride = metadata["receptive_field_shift"]?.toIntOrNull() ?: 270

    fun process(samples: FloatArray, requestedCount: Int, extract: (FloatArray) -> FloatArray): List<VoiceprintEngine.Segment> {
        val regions = mutableListOf<Pair<IntRange, Int>>()
        var offset = 0
        while (offset < samples.size) {
            val length = min(window, samples.size - offset)
            val chunk = FloatArray(maxOf(length, 16000))
            samples.copyInto(chunk, 0, offset, offset + length)
            OnnxTensor.createTensor(environment, FloatBuffer.wrap(chunk), longArrayOf(1, 1, chunk.size.toLong())).use { tensor ->
                session.run(mapOf(session.inputNames.first() to tensor)).use { output ->
                    val result = output[0] as OnnxTensor
                    val shape = result.info.shape
                    check(shape.size == 3 && shape[2] == 7L) { "分割模型输出格式无效" }
                    val scores = result.floatBuffer
                    var active = -1; var start = 0
                    for (frame in 0..shape[1].toInt()) {
                        val time = min(length, (field / 2 + frame * stride))
                        var speaker = -1
                        if (frame < shape[1] && time < length) {
                            var best = 0
                            for (index in 1..6) if (scores.get(frame * 7 + index) > scores.get(frame * 7 + best)) best = index
                            // 重叠语音不用于建立单人声纹，保持原有门控的保守语义。
                            if (best in 1..3) speaker = best - 1
                        }
                        if (speaker != active) {
                            if (active >= 0 && time - start >= 4800) regions += (offset + start until offset + time) to active
                            active = speaker; start = time
                        }
                    }
                }
            }
            offset += length
        }
        val centers = mutableListOf<FloatArray>()
        val result = mutableListOf<VoiceprintEngine.Segment>()
        for ((range, _) in regions) {
            val embedding = extract(samples.copyOfRange(range.first, range.last + 1))
            val matches = centers.map { VoiceprintSimilarity.cosine(embedding, it) ?: -1f }
            val best = matches.indices.maxByOrNull { matches[it] }
            val maximum = if (requestedCount > 0) requestedCount else VoiceprintSpeakerCount.MAX
            val index = when {
                best != null && (matches[best] >= 0.5f || centers.size >= maximum) -> best
                else -> { centers += embedding; centers.lastIndex }
            }
            val previous = result.lastOrNull()
            val start = range.first / 16000f; val end = (range.last + 1) / 16000f
            if (previous != null && previous.speakerIndex == index && start - previous.end <= 0.15f) {
                result[result.lastIndex] = previous.copy(end = end)
            } else result += VoiceprintEngine.Segment(start, end, index)
        }
        return result
    }
    override fun close() { session.close() }
}
