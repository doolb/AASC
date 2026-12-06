package com.aasc.display

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Test

class RemoteModelManagerTest {
    @Test
    fun cacheHitAndSameSizeCorruptionRedownloads() {
        val root = Files.createTempDirectory("aasc-remote-model-").toFile()
        val state = ModelServerState("model-v1")
        val server = startServer(state)
        try {
            val manager = RemoteModelManager()
            val directory = File(root, "yolo11n")
            val first = ensure(manager, server, directory)
            assertTrue(first.changed)

            val modelFile = File(directory, "yolo11n.onnx")
            modelFile.writeText("damaged")
            val second = ensure(manager, server, directory)

            assertTrue(second.changed)
            assertEquals("model-v1", modelFile.readText())
            assertEquals(2, state.downloadCount.get())
        } finally {
            server.stop(0)
            root.deleteRecursively()
        }
    }

    @Test
    fun failedUpdateKeepsPreviousCompleteCache() {
        val root = Files.createTempDirectory("aasc-remote-model-").toFile()
        val state = ModelServerState("model-v1")
        val server = startServer(state)
        try {
            val manager = RemoteModelManager()
            val directory = File(root, "yolo11n")
            ensure(manager, server, directory)
            state.body = "model-v2"
            state.failDownloads.set(true)

            assertThrows(Exception::class.java) {
                ensure(manager, server, directory)
            }

            assertEquals("model-v1", File(directory, "yolo11n.onnx").readText())
            assertTrue(File(directory, ".manifest.json").readText().contains(state.sha256("model-v1")))
        } finally {
            server.stop(0)
            root.deleteRecursively()
        }
    }

    @Test
    fun rollbackRestoresPreviousDirectoryAfterSuccessfulSwap() {
        val root = Files.createTempDirectory("aasc-remote-model-").toFile()
        val state = ModelServerState("model-v1")
        val server = startServer(state)
        try {
            val manager = RemoteModelManager()
            val directory = File(root, "yolo11n")
            ensure(manager, server, directory)
            state.body = "model-v2"

            val updated = ensure(manager, server, directory)
            assertEquals("model-v2", File(directory, "yolo11n.onnx").readText())
            val restored = manager.rollbackInstall(updated)

            assertTrue(restored != null)
            assertEquals("model-v1", File(directory, "yolo11n.onnx").readText())
        } finally {
            server.stop(0)
            root.deleteRecursively()
        }
    }

    @Test
    fun incrementalUpdateReusesUnchangedWeightAndPreservesRollback() {
        val root = Files.createTempDirectory("aasc-remote-model-inc-").toFile()
        val weightDownloads = AtomicInteger(0)
        val configDownloads = AtomicInteger(0)
        var weightBody = "large-llm-weight-payload-unchanged"
        var configBody = """{"penalty":1.1}"""
        val helper = ModelServerState(weightBody)

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            val path = exchange.requestURI.path
            val bodyBytes = when (path) {
                "/manifest" -> """
                    {"status":"success","models":[{"id":"qwen","files":[
                      {"name":"llm.mnn.weight","size":${weightBody.toByteArray().size},"sha256":"${helper.sha256(weightBody)}"},
                      {"name":"config.json","size":${configBody.toByteArray().size},"sha256":"${helper.sha256(configBody)}"}
                    ]}]}
                """.trimIndent().toByteArray()
                "/model/qwen/llm.mnn.weight" -> {
                    weightDownloads.incrementAndGet()
                    weightBody.toByteArray()
                }
                "/model/qwen/config.json" -> {
                    configDownloads.incrementAndGet()
                    configBody.toByteArray()
                }
                else -> null
            }
            if (bodyBytes == null) {
                exchange.sendResponseHeaders(404, 0)
                exchange.responseBody.close()
            } else {
                exchange.sendResponseHeaders(200, bodyBytes.size.toLong())
                exchange.responseBody.use { it.write(bodyBytes) }
            }
        }
        server.start()
        try {
            val manager = RemoteModelManager()
            val directory = File(root, "active")
            val first = manager.ensureModel(
                baseUrl = "http://127.0.0.1:${server.address.port}",
                manifestPath = "/manifest",
                downloadPath = "/model",
                modelId = "qwen",
                directory = directory
            )
            assertTrue(first.changed)
            manager.finalizeInstall(first)
            assertEquals(1, weightDownloads.get())
            assertEquals(1, configDownloads.get())

            // 仅修改 config.json，llm.mnn.weight 未变更，应直接复用而不触发重新下载
            configBody = """{"penalty":1.1,"presence_penalty":1.0}"""
            val second = manager.ensureModel(
                baseUrl = "http://127.0.0.1:${server.address.port}",
                manifestPath = "/manifest",
                downloadPath = "/model",
                modelId = "qwen",
                directory = directory
            )
            assertTrue(second.changed)
            assertEquals(1, weightDownloads.get())
            assertEquals(2, configDownloads.get())
            assertEquals(weightBody, File(directory, "llm.mnn.weight").readText())
            assertEquals(configBody, File(directory, "config.json").readText())

            // 回滚后旧版 config.json 与复用过的 llm.mnn.weight 均保持完好
            val restored = manager.rollbackInstall(second)
            assertTrue(restored != null)
            assertEquals("""{"penalty":1.1}""", File(directory, "config.json").readText())
            assertEquals(weightBody, File(directory, "llm.mnn.weight").readText())
        } finally {
            server.stop(0)
            root.deleteRecursively()
        }
    }

    @Test
    fun rejectsNonLoopbackHttpModelServer() {
        val manager = RemoteModelManager()
        val root = Files.createTempDirectory("aasc-remote-model-").toFile()
        try {
            assertThrows(IllegalArgumentException::class.java) {
                manager.ensureModel(
                    baseUrl = "http://192.168.1.39:8081",
                    manifestPath = "/manifest",
                    downloadPath = "/model",
                    modelId = "yolo11n",
                    directory = File(root, "yolo11n")
                )
            }
        } finally {
            root.deleteRecursively()
        }
    }

    private fun ensure(manager: RemoteModelManager, server: HttpServer, directory: File): RemoteModelInstall =
        manager.ensureModel(
            baseUrl = "http://127.0.0.1:${server.address.port}",
            manifestPath = "/manifest",
            downloadPath = "/model",
            modelId = "yolo11n",
            directory = directory
        )

    private fun startServer(state: ModelServerState): HttpServer {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange -> handle(exchange, state) }
        server.start()
        return server
    }

    private fun handle(exchange: HttpExchange, state: ModelServerState) {
        val requestPath = exchange.requestURI.path
        val isManifest = requestPath == "/manifest"
        val isModel = requestPath == "/model/yolo11n/yolo11n.onnx"
        if (isModel) state.downloadCount.incrementAndGet()
        val status = if (isModel && state.failDownloads.get()) 503 else if (isManifest || isModel) 200 else 404
        val body = when {
            status != 200 -> ByteArray(0)
            isManifest -> state.manifest().toByteArray()
            else -> state.body.toByteArray()
        }
        exchange.sendResponseHeaders(status, body.size.toLong())
        exchange.responseBody.use { it.write(body) }
    }

    private class ModelServerState(var body: String) {
        val failDownloads = AtomicBoolean(false)
        val downloadCount = AtomicInteger(0)

        fun sha256(value: String): String {
            val file = Files.createTempFile("aasc-model-hash-", ".onnx").toFile()
            return try {
                file.writeText(value)
                ModelHash.sha256(file)
            } finally {
                file.delete()
            }
        }

        fun manifest(): String {
            val value = body
            return """
                {"status":"success","models":[{"id":"yolo11n","files":[{"name":"yolo11n.onnx","size":${value.toByteArray().size},"sha256":"${sha256(value)}"}]}]}
            """.trimIndent()
        }
    }
}
