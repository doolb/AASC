package com.aasc.mnntest

import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID

/** 仅首次物化完整可信模型；同进程多Activity的准备操作串行，避免共享目录换代冲突。 */
class BundledModelInstaller(private val files: File, private val asset: (String) -> InputStream) {
    companion object { private val installLock = Any() }
    fun prepare(progress: (String) -> Unit = {}): File = synchronized(installLock) {
        val manifestText = asset("model-manifest.json").bufferedReader().use { it.readText() }
        val manifest = JSONObject(manifestText)
        val entries = manifest.getJSONArray("files")
        val revision = MessageDigest.getInstance("SHA-256").digest(manifestText.toByteArray()).hex()
        val root = File(files, "qwen35-model")
        val ready = File(root, "ready.sha256")
        // 进程在首次复制/原子切换间被杀时恢复旧模型；严格限定本安装器的UUID目录。
        fun owned(kind: String) = files.listFiles().orEmpty().filter {
            it.isDirectory && it.name.matches(Regex("qwen35-$kind-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"))
        }
        owned("prepare").forEach { it.deleteRecursively() }
        if (!root.exists()) owned("backup").maxByOrNull { it.lastModified() }?.let {
            check(it.renameTo(root)) { "模型备份无法恢复" }
        }
        val valid = ready.isFile && ready.readText() == revision && (0 until entries.length()).all {
            val item = entries.getJSONObject(it)
            val target = File(root, item.getString("name"))
            target.isFile && target.length() == item.getLong("size")
        }
        if (valid) { owned("backup").forEach { it.deleteRecursively() }; return root }
        val stage = File(files, "qwen35-prepare-${UUID.randomUUID()}")
        val backup = File(files, "qwen35-backup-${UUID.randomUUID()}")
        check(stage.mkdirs()) { "无法创建模型准备目录" }
        try {
            for (index in 0 until entries.length()) {
                val item = entries.getJSONObject(index)
                val name = item.getString("name")
                check(name.matches(Regex("[a-zA-Z0-9_.-]+")) && name !in listOf(".", "..")) { "模型文件名非法" }
                progress("校验模型 ${index + 1}/${entries.length()} · $name")
                val digest = MessageDigest.getInstance("SHA-256")
                var size = 0L
                asset("model/$name").use { source ->
                    File(stage, name).outputStream().use { output ->
                        val buffer = ByteArray(256 * 1024)
                        while (true) {
                            val count = source.read(buffer)
                            if (count < 0) break
                            size += count
                            check(size <= item.getLong("size")) { "$name 超出声明大小" }
                            digest.update(buffer, 0, count)
                            output.write(buffer, 0, count)
                        }
                    }
                }
                check(size == item.getLong("size") && digest.digest().hex() == item.getString("sha256")) { "$name 校验失败" }
            }
            File(stage, "ready.sha256").writeText(revision)
            if (root.exists()) check(root.renameTo(backup)) { "旧模型目录无法备份" }
            if (!stage.renameTo(root)) {
                if (backup.exists()) check(backup.renameTo(root)) { "模型目录恢复失败" }
                error("模型目录无法切换")
            }
            backup.deleteRecursively()
            owned("backup").forEach { it.deleteRecursively() }
            root
        } finally { stage.deleteRecursively() }
    }
    private fun ByteArray.hex() = joinToString("") { "%02x".format(it.toInt() and 255) }
}
