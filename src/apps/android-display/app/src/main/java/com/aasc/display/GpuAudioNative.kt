package com.aasc.display

/** 正式语音GPU桥。只加载正式构建的原生库，加载失败由能力状态明确报告。 */
object GpuAudioNative {
    init { System.loadLibrary("aasc_gpu_jni") }
    external fun createAsr(model: String, tokens: String, backend: String, smooth: Boolean): Long
    external fun recognize(pointer: Long, samples: FloatArray, language: String): String
    external fun asrDevice(pointer: Long): String
    external fun releaseAsr(pointer: Long)
    external fun createVoiceprint(model: String, backend: String, smooth: Boolean): Long
    external fun extract(pointer: Long, samples: FloatArray): FloatArray
    external fun voiceprintDevice(pointer: Long): String
    external fun releaseVoiceprint(pointer: Long)
}
