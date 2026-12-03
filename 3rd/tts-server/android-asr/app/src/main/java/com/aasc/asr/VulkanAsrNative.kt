package com.aasc.asr

// JNI 桥接：调用自研 Vulkan Compute Shader ONNX 运行时与 CPU 大小核绑核接口（libvk_asr.so）。
// 单个 .so 内置 FP32（Vulkan 1.1 通用）与 FP16（新骁龙 Adreno 6xx/7xx/8xx 自动启用）着色器，无需按机型重编译。
object VulkanAsrNative {
    val isLibraryLoaded: Boolean = try {
        System.loadLibrary("vk_asr")
        true
    } catch (_: Throwable) {
        false
    }

    @JvmStatic
    external fun nativeCreate(modelPath: String, tokensPath: String): Long

    // gpuMode: 0=AUTO, 1=VULKAN_MRT4, 2=OPENGL_MRT4_FP16, 3=OPENGL_MRT4_FP32,
    //          4=VULKAN_COMPUTE_INT8_DOT, 5=VULKAN_COMPUTE_FP16, 6=VULKAN_COMPUTE_FP32
    @JvmStatic
    external fun nativeCreateWithMode(modelPath: String, tokensPath: String, gpuMode: Int): Long

    @JvmStatic
    external fun nativeCreateWithOptions(modelPath: String, tokensPath: String, gpuMode: Int, lowPriority: Boolean): Long

    @JvmStatic
    external fun nativeGetBackendInfo(handle: Long): String

    @JvmStatic
    external fun nativeRecognize(handle: Long, samples: FloatArray, language: String, useItn: Boolean): String

    @JvmStatic
    external fun nativeRelease(handle: Long)

    @JvmStatic
    external fun nativeGetCpuMaxFreqs(): IntArray

    @JvmStatic
    external fun nativeListSelfTids(): IntArray

    @JvmStatic
    external fun nativeSetThreadAffinity(tids: IntArray?, cpuIds: IntArray): Boolean

    // GPU Voiceprint (3D-Speaker ERes2Net-base) JNI:
    // vpMode: 0=AUTO (OpenGL MRT4-FP16 -> Vulkan Compute), 1=OPENGL_MRT4_FP16, 2=VULKAN_COMPUTE
    @JvmStatic
    external fun nativeVpCreate(modelPath: String, vpMode: Int): Long

    @JvmStatic
    external fun nativeVpGetBackendInfo(handle: Long): String

    @JvmStatic
    external fun nativeVpGetDim(handle: Long): Int

    @JvmStatic
    external fun nativeVpExtract(handle: Long, samples: FloatArray): FloatArray?

    @JvmStatic
    external fun nativeVpRelease(handle: Long)
}
