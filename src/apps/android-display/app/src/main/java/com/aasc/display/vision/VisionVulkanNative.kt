package com.aasc.display.vision

/**
 * Android 显示端自研 Vulkan NC4HW4-FP16(uvec2) 视觉推理 JNI 桥接。
 * 加载 libaasc_gpu_jni.so 失败或设备无硬件 Vulkan 时自动返回 null，由上层无缝回退 ONNX Runtime CPU。
 */
object VisionVulkanNative {
    data class TensorOutput(val values: FloatArray, val shape: LongArray)

    private val libraryLoaded: Boolean = runCatching {
        System.loadLibrary("aasc_gpu_jni")
        true
    }.getOrDefault(false)

    class SessionHandle internal constructor(private var pointer: Long) : AutoCloseable {
        @Synchronized
        fun run(input: FloatArray, dims: LongArray): TensorOutput {
            check(pointer != 0L) { "Vulkan 视觉会话已释放" }
            val shapeOut = LongArray(8)
            val values = nativeRunSession(pointer, input, dims, shapeOut)
                ?: error("Vulkan 视觉推理执行失败")
            val rank = shapeOut[0].toInt().coerceIn(0, 7)
            val shape = LongArray(rank) { idx -> shapeOut[idx + 1] }
            return TensorOutput(values, shape)
        }

        @Synchronized
        override fun close() {
            if (pointer != 0L) {
                nativeReleaseSession(pointer)
                pointer = 0L
            }
        }
    }

    fun isLibraryLoaded(): Boolean = libraryLoaded

    fun openSession(modelPath: String): SessionHandle? {
        if (!libraryLoaded || modelPath.isBlank()) return null
        return runCatching {
            val ptr = nativeCreateSession(modelPath)
            if (ptr != 0L) SessionHandle(ptr) else null
        }.getOrNull()
    }

    fun deviceName(): String {
        if (!libraryLoaded) return ""
        return runCatching { nativeDeviceName().orEmpty() }.getOrDefault("")
    }

    @JvmStatic
    private external fun nativeCreateSession(modelPath: String): Long

    @JvmStatic
    private external fun nativeRunSession(pointer: Long, input: FloatArray, dims: LongArray, shapeOut: LongArray): FloatArray?

    @JvmStatic
    private external fun nativeDeviceName(): String?

    @JvmStatic
    private external fun nativeReleaseSession(pointer: Long)
}
