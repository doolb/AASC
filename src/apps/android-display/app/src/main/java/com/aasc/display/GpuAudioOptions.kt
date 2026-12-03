package com.aasc.display

/** 语音GPU参数不复用CPU亲和性字段，缺失配置时始终使用明确默认值。 */
data class GpuAudioOptions(val backend: String = "opengl-mrt4-fp16", val smooth: Boolean = false) {
    init { require(backend in setOf("opengl-mrt4-fp16", "vulkan-mrt4-fp16")) { "GPU后端无效" } }
}
