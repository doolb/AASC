package com.aasc.display

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TtsEngineAudioOutputTest {

    @Test
    fun ttsEngine已切换为自研纯Cpp原生引擎且不引用微软闭源SDK或授权密钥() {
        val engineSrc = locateSource("TtsEngine.kt").readText()
        val poolSrc = locateSource("TtsEnginePool.kt").readText()
        val combined = "$engineSrc\n$poolSrc"

        assertFalse(
            "TtsEngine/TtsEnginePool 不得再引用微软闭源 Speech SDK",
            combined.contains("com.microsoft.cognitiveservices.speech")
        )
        assertFalse(
            "TtsEngine 不得硬编码嵌入式语音授权密钥",
            engineSrc.contains("TTS_KEY")
        )
        assertTrue(
            "TtsEnginePool 必须通过 NativeTtsBridge 静默生成 WAV 字节",
            poolSrc.contains("NativeTtsBridge.nativeSynthesize")
        )
        assertTrue(
            "TtsEnginePool 释放最后一个槽位时必须销毁原生句柄",
            poolSrc.contains("NativeTtsBridge.nativeDestroy")
        )
    }

    private fun locateSource(fileName: String): File {
        val candidates = listOf(
            File("src/main/java/com/aasc/display/$fileName"),
            File("app/src/main/java/com/aasc/display/$fileName"),
            File("../../src/apps/android-display/app/src/main/java/com/aasc/display/$fileName")
        )
        return candidates.firstOrNull { it.isFile }
            ?: throw IllegalStateException("找不到 $fileName 源文件")
    }
}
