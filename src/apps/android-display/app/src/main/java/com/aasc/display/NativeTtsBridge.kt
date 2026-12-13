package com.aasc.display

/**
 * 自研纯 C++17 晓晓 TTS 原生桥接（libaasc_tts.so）。
 * 文本前端、声学推理、Sonic 变速与 WAV 封装均在原生层完成，零第三方依赖且免授权。
 */
internal object NativeTtsBridge {

    init {
        System.loadLibrary("aasc_tts")
    }

    /** 加载只读 mmap 语言前端资源与 weights.bin 声学权重，返回共享原生句柄。 */
    external fun nativeCreate(modelDir: String, weightsDir: String, winSaturate: Boolean): Long

    /** 线程安全合成：支持 plain 文本与显式 SSML，返回 Riff24Khz16BitMonoPcm WAV 字节。 */
    external fun nativeSynthesize(handle: Long, text: String, speed: Int): ByteArray

    /** 释放共享原生句柄。 */
    external fun nativeDestroy(handle: Long)
}
