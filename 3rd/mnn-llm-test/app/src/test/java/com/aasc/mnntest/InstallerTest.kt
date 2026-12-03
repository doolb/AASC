package com.aasc.mnntest

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.nio.file.Files
import java.security.MessageDigest

class InstallerTest {
    @Test fun verifiedInstallReusesReadyDirectory() {
        val root = Files.createTempDirectory("mnn-install").toFile()
        try {
            val data = "weights".toByteArray()
            val sha = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it.toInt() and 255) }
            val manifest = JSONObject().put("files", JSONArray().put(JSONObject().put("name", "model.weight").put("size", data.size).put("sha256", sha))).toString()
            var reads = 0
            val installer = BundledModelInstaller(root) { name ->
                ByteArrayInputStream(if (name == "model-manifest.json") manifest.toByteArray() else { reads++; data })
            }
            val installed = installer.prepare()
            assertEquals("weights", installed.resolve("model.weight").readText())
            assertEquals(installed, installer.prepare()); assertEquals(1, reads)
            val backup = root.resolve("qwen35-backup-12345678-1234-1234-1234-123456789abc")
            assertTrue(installed.renameTo(backup))
            val partial = root.resolve("qwen35-prepare-12345678-1234-1234-1234-123456789abc")
            partial.mkdirs(); partial.resolve("partial.weight").writeText("partial")
            val unrelated = root.resolve("qwen35-prepare-keep").apply { mkdirs() }
            assertEquals(installed, installer.prepare())
            assertFalse(backup.exists()); assertFalse(partial.exists()); assertTrue(unrelated.exists())
            assertEquals(1, reads)
        } finally { root.deleteRecursively() }
    }
    @Test fun corruptAssetDoesNotPublishReadyDirectory() {
        val root = Files.createTempDirectory("mnn-install").toFile()
        try {
            val manifest = """{"files":[{"name":"model.weight","size":1,"sha256":"invalid"}]}"""
            val installer = BundledModelInstaller(root) { name -> ByteArrayInputStream(if (name == "model-manifest.json") manifest.toByteArray() else byteArrayOf(1)) }
            try { installer.prepare(); fail("应拒绝摘要错误") } catch (_: IllegalStateException) {}
            assertFalse(root.resolve("qwen35-model").exists())
            assertTrue(root.listFiles()!!.isEmpty())
        } finally { root.deleteRecursively() }
    }
}
