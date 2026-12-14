package com.aasc.display

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class OfflineUpdateManagerTest {

    @get:Rule
    val temporaryFolder = TemporaryFolder()

    @Test
    fun 同依赖版本且lock一致时只更新服务代码() {
        val manifest = manifest(codeVersion = 3, dependencyVersion = 1, lock = LOCK_A)

        assertEquals(
            OfflineUpdateManager.ServiceUpdatePlan.CODE_ONLY,
            OfflineUpdateManager.planServiceUpdate(InstalledServiceVersion(2, 1, LOCK_A), manifest)
        )
    }

    @Test
    fun 依赖版本变化时将代码和依赖作为一个release整体应用() {
        val manifest = manifest(codeVersion = 3, dependencyVersion = 2, lock = LOCK_B)

        assertEquals(
            OfflineUpdateManager.ServiceUpdatePlan.ALL,
            OfflineUpdateManager.planServiceUpdate(InstalledServiceVersion(2, 1, LOCK_A), manifest)
        )
    }

    @Test
    fun codeOnly优先使用已校验的热更依赖而不是legacyRoot() {
        val root = temporaryFolder.newFolder("server-root")
        val dependencyDirectory = File(root, "updates/dependencies/dependencies-v4")
        check(File(dependencyDirectory, "node_modules").mkdirs())
        File(dependencyDirectory, ".offline-update-verified.json").writeText(
            """{"kind":"dependencies","version":4,"sha256":"${DEPENDENCY_SHA256}"}"""
        )

        val resolution = OfflineUpdateManager.resolveCodeOnlyDependencyDirectory(
            root = root,
            dependencyVersion = 4,
            dependencySha256 = DEPENDENCY_SHA256,
            previousDependencyVersion = 4,
            previousLegacyDependencies = true
        )

        assertEquals(File(dependencyDirectory, "node_modules").absolutePath, resolution.directory.absolutePath)
        assertFalse(resolution.legacyDependencies)
    }

    @Test
    fun codeOnly热更依赖校验失败时保留legacyRoot兼容回退() {
        val root = temporaryFolder.newFolder("server-root")
        val dependencyDirectory = File(root, "updates/dependencies/dependencies-v4")
        check(File(dependencyDirectory, "node_modules").mkdirs())
        File(dependencyDirectory, ".offline-update-verified.json").writeText(
            """{"kind":"dependencies","version":4,"sha256":"${"0".repeat(64)}"}"""
        )

        val resolution = OfflineUpdateManager.resolveCodeOnlyDependencyDirectory(
            root = root,
            dependencyVersion = 4,
            dependencySha256 = DEPENDENCY_SHA256,
            previousDependencyVersion = 4,
            previousLegacyDependencies = true
        )

        assertEquals(File(root, "node_modules").absolutePath, resolution.directory.absolutePath)
        assertTrue(resolution.legacyDependencies)
    }

    @Test
    fun 过期清单和dependencyOnly变化都不能降级或单独切换依赖() {
        val stale = manifest(codeVersion = 2, dependencyVersion = 1, lock = LOCK_A)
        val dependencyOnly = manifest(codeVersion = 3, dependencyVersion = 2, lock = LOCK_B)

        assertEquals(
            OfflineUpdateManager.ServiceUpdatePlan.CURRENT,
            OfflineUpdateManager.planServiceUpdate(InstalledServiceVersion(3, 2, LOCK_B), stale)
        )
        assertEquals(
            OfflineUpdateManager.ServiceUpdatePlan.NEEDS_ALL,
            OfflineUpdateManager.planServiceUpdate(InstalledServiceVersion(3, 1, LOCK_A), dependencyOnly)
        )
    }

    @Test
    fun 下载空间预算使用溢出安全的大小比较() {
        assertTrue(OfflineUpdateManager.hasEnoughSpace(500, 100, 200, 100))
        assertFalse(OfflineUpdateManager.hasEnoughSpace(399, 100, 200, 100))
        assertFalse(OfflineUpdateManager.hasEnoughSpace(Long.MAX_VALUE, Long.MAX_VALUE, 1, 1))
    }

    @Test
    fun API28归档签名读取会合并现代和旧版证书来源() {
        val method = OfflineUpdateManager::class.java.declaredMethods.firstOrNull {
            it.name == "mergeSignerSha256Digests" && it.parameterTypes.size == 2
        }
        assertTrue("应提供归档签名摘要合并方法", method != null)

        val merged = method!!.invoke(
            null,
            setOf("modern"),
            setOf("legacy")
        ) as Set<*>

        assertEquals(setOf("modern", "legacy"), merged)
    }

    @Test
    fun 热更域名解析后使用IP替换主机并保留路径端口() {
        val method = OfflineUpdateManager::class.java.declaredMethods.firstOrNull {
            it.name == "replaceUpdateUrlHost" && it.parameterTypes.size == 2
        }
        assertTrue("应提供热更 URL 主机替换方法", method != null)

        val rewritten = method!!.invoke(
            null,
            "http://c.aasc.us:8080/mnt/aasc-offline/",
            "120.79.245.103"
        ) as String

        assertEquals("http://120.79.245.103:8080/mnt/aasc-offline/", rewritten)
    }

    @Test
    fun minApk模型兼容指纹与Node发布器规范化结果一致() {
        val compatibility = """{"schemaVersion":1,"modelCompatibilitySha256":"31b71f35b06ce06a77b31a3ebc22a1963af3705cbc36d6014b24d5adece8c20a"}"""
        val modelManifest = """{"models":[{"modelId":"m","revision":"r","assetPrefix":"ignored","files":[{"name":"a_b","assetPath":"display-models/m/a_b","size":2,"sha256":"${"b".repeat(64)}"},{"name":"a-b","assetPath":"display-models/m/a-b","size":1,"sha256":"${"a".repeat(64)}"}]}]}"""

        val result = OfflineUpdateManager.parseModelCompatibility(compatibility, modelManifest)

        assertEquals("31b71f35b06ce06a77b31a3ebc22a1963af3705cbc36d6014b24d5adece8c20a", result.first)
        assertEquals(listOf("m"), result.second)
    }

    @Test
    fun minApk模型兼容指纹不匹配时拒绝安装() {
        val compatibility = """{"schemaVersion":1,"modelCompatibilitySha256":"${"0".repeat(64)}"}"""
        val modelManifest = """{"models":[{"modelId":"m","revision":"r","files":[{"name":"weights.bin","size":4,"sha256":"${"a".repeat(64)}"}]}]}"""

        try {
            OfflineUpdateManager.parseModelCompatibility(compatibility, modelManifest)
            fail("预期模型兼容指纹不匹配时抛出异常")
        } catch (_: IllegalArgumentException) {
            // 指纹不匹配必须在下载 APK 或请求 PackageInstaller 前被拒绝。
        }
    }

    @Test
    fun ZIP相对路径阻止绝对路径穿越盘符和反斜杠() {
        assertTrue(OfflineUpdateManager.isSafeArchivePath("src/apps/server/app.js"))
        assertFalse(OfflineUpdateManager.isSafeArchivePath("../outside.js"))
        assertFalse(OfflineUpdateManager.isSafeArchivePath("/data/local/tmp/file"))
        assertFalse(OfflineUpdateManager.isSafeArchivePath("C:/data/file"))
        assertFalse(OfflineUpdateManager.isSafeArchivePath("src\\outside.js"))
    }

    @Test
    fun 组件白名单接受去除目录斜杠后的根目录并继续拒绝跨组件路径() {
        assertTrue(OfflineUpdateManager.isAllowedComponentEntry("code", "src"))
        assertTrue(OfflineUpdateManager.isAllowedComponentEntry("code", "src/apps/server"))
        assertTrue(OfflineUpdateManager.isAllowedComponentEntry("dependencies", "node_modules"))
        assertTrue(OfflineUpdateManager.isAllowedComponentEntry("dependencies", "node_modules/express"))
        assertFalse(OfflineUpdateManager.isAllowedComponentEntry("code", "src/apps/android-display"))
        assertFalse(OfflineUpdateManager.isAllowedComponentEntry("code", "node_modules"))
        assertFalse(OfflineUpdateManager.isAllowedComponentEntry("dependencies", "src"))
    }

    @Test
    fun dataRepair只允许根目录repair脚本() {
        assertTrue(OfflineUpdateManager.isAllowedComponentEntry("dataRepair", "repair.js"))
        assertFalse(OfflineUpdateManager.isAllowedComponentEntry("dataRepair", "src/repair.js"))
        assertFalse(OfflineUpdateManager.isAllowedComponentEntry("dataRepair", "config.json"))
    }

    @Test
    fun dataRepair按repairId读取已应用状态() {
        val root = temporaryFolder.newFolder("server-root")
        val stateDirectory = File(root, "data-repair")
        check(stateDirectory.mkdirs())
        File(stateDirectory, "state.json").writeText(
            """{"dataVersion":1,"appliedRepairs":[{"repairId":"repair-1"}]}"""
        )
        val artifact = OfflineUpdateArtifact(5, "data/data-repair-v5.zip", 10, "a".repeat(64))
        val repair = OfflineDataRepairArtifact(
            repairVersion = 5,
            repairId = "repair-1",
            artifact = artifact,
            requiredCodeVersion = 4,
            requiredApkVersionCode = null,
            requiredDataVersion = 0,
            targetDataVersion = 1,
            scriptSha256 = "b".repeat(64),
            capabilities = listOf("config"),
            sensitive = false
        )

        assertTrue(OfflineUpdateManager.isDataRepairApplied(root, repair))
    }

    @Test
    fun ZIP展开前校验路径并验证实际写入大小() {
        val archive = temporaryFolder.newFile("code.zip")
        ZipOutputStream(FileOutputStream(archive)).use { zip ->
            zip.putNextEntry(ZipEntry("src/apps/server/app.js"))
            zip.write("server code".toByteArray())
            zip.closeEntry()
        }
        val destination = temporaryFolder.newFolder("expanded")

        val expandedBytes = OfflineUpdateManager.extractZipArchive(archive, destination)

        assertEquals("server code".length.toLong(), expandedBytes)
        assertEquals("server code", File(destination, "src/apps/server/app.js").readText())
    }

    @Test(expected = IllegalArgumentException::class)
    fun ZIP穿越路径在写入前被拒绝() {
        val archive = temporaryFolder.newFile("traversal.zip")
        ZipOutputStream(FileOutputStream(archive)).use { zip ->
            zip.putNextEntry(ZipEntry("../outside.txt"))
            zip.write("unsafe".toByteArray())
            zip.closeEntry()
        }

        OfflineUpdateManager.extractZipArchive(archive, temporaryFolder.newFolder("safe"))
    }

    @Test
    fun pendingHealth期间保留候选和previous版本供回滚() {
        val root = temporaryFolder.newFolder("pending-release")
        createReleaseDirectories(root, codeVersion = 5, dependencyVersion = 7, pendingHealth = true)
        val oldCode = File(root, "updates/code/code-v4")
        val oldDependencies = File(root, "updates/dependencies/dependencies-v6")
        check(oldCode.mkdirs())
        check(oldDependencies.mkdirs())

        assertFalse(OfflineUpdateManager.hasObsoleteReleaseDirectories(root))
        assertEquals(0, OfflineUpdateManager.cleanupObsoleteReleaseDirectories(root))
        assertTrue(oldCode.isDirectory)
        assertTrue(oldDependencies.isDirectory)
        assertTrue(File(root, "updates/active-release.json").readText().contains("\"pendingHealth\":true"))
    }

    @Test
    fun 健康release清理旧代码依赖并保留活动版本及其他Offline数据() {
        val root = temporaryFolder.newFolder("healthy-release")
        createReleaseDirectories(root, codeVersion = 5, dependencyVersion = 7, pendingHealth = false)
        val activeCode = File(root, "updates/code/code-v5/src/active.js")
        val activeDependencies = File(root, "updates/dependencies/dependencies-v7/node_modules/active.js")
        check(activeCode.parentFile.mkdirs())
        check(activeDependencies.parentFile.mkdirs())
        activeCode.writeText("active code")
        activeDependencies.writeText("active dependency")
        val oldCode = File(root, "updates/code/code-v4/src/old.js")
        val oldDependencies = File(root, "updates/dependencies/dependencies-v6/node_modules/old.js")
        check(oldCode.parentFile.mkdirs())
        check(oldDependencies.parentFile.mkdirs())
        oldCode.writeText("old code")
        oldDependencies.writeText("old dependency")
        val invalidName = File(root, "updates/code/code-v05")
        check(invalidName.mkdirs())
        val staging = File(root, "updates/.staging-retain")
        check(staging.mkdirs())
        val repair = File(root, "updates/data-repair/data-repair-v2/repair.js")
        check(repair.parentFile.mkdirs())
        repair.writeText("repair")
        val apk = File(root, "updates/apk/aasc-display-offline-min-v35.apk")
        check(apk.parentFile.mkdirs())
        apk.writeText("apk")
        val model = File(root, "models/llm/model.bin")
        check(model.parentFile.mkdirs())
        model.writeText("model")

        assertTrue(OfflineUpdateManager.hasObsoleteReleaseDirectories(root))
        assertEquals(2, OfflineUpdateManager.cleanupObsoleteReleaseDirectories(root))
        assertTrue(activeCode.isFile)
        assertTrue(activeDependencies.isFile)
        assertFalse(File(root, "updates/code/code-v4").exists())
        assertFalse(File(root, "updates/dependencies/dependencies-v6").exists())
        assertTrue(invalidName.isDirectory)
        assertTrue(staging.isDirectory)
        assertTrue(repair.isFile)
        assertTrue(apk.isFile)
        assertTrue(model.isFile)
        assertFalse(OfflineUpdateManager.hasObsoleteReleaseDirectories(root))
    }

    @Test
    fun 含符号链接的旧版本目录整棵跳过且链接目标保持() {
        val root = temporaryFolder.newFolder("symlink-release")
        createReleaseDirectories(root, codeVersion = 5, dependencyVersion = 7, pendingHealth = false)
        val activeCode = File(root, "updates/code/code-v5")
        val activeDependencies = File(root, "updates/dependencies/dependencies-v7")
        check(activeCode.mkdirs())
        check(activeDependencies.mkdirs())
        val oldCode = File(root, "updates/code/code-v4")
        check(oldCode.mkdirs())
        val linkTarget = temporaryFolder.newFolder("linked-target")
        val targetFile = File(linkTarget, "keep.txt").apply { writeText("keep") }
        val link = File(oldCode, "linked-target")
        Files.createSymbolicLink(link.toPath(), linkTarget.toPath())
        val oldDependencies = File(root, "updates/dependencies/dependencies-v6")
        check(oldDependencies.mkdirs())

        assertTrue(OfflineUpdateManager.hasObsoleteReleaseDirectories(root))
        assertEquals(1, OfflineUpdateManager.cleanupObsoleteReleaseDirectories(root))
        assertTrue(oldCode.isDirectory)
        assertTrue(Files.isSymbolicLink(link.toPath()))
        assertEquals("keep", targetFile.readText())
        assertFalse(oldDependencies.exists())
    }

    @Test
    fun 缺少可信activeRelease或当前release待健康时不清理任何版本() {
        val root = temporaryFolder.newFolder("no-release-pointer")
        val old = File(root, "updates/code/code-v1")
        check(old.mkdirs())
        assertEquals(0, OfflineUpdateManager.cleanupObsoleteReleaseDirectories(root))
        assertTrue(old.isDirectory)

        createReleaseDirectories(root, codeVersion = 2, dependencyVersion = 3, pendingHealth = true)
        assertEquals(0, OfflineUpdateManager.cleanupObsoleteReleaseDirectories(root))
        assertTrue(old.isDirectory)
    }

    @Test
    fun dns解析超时在限定时间内抛出IOException不阻塞() {
        val start = System.currentTimeMillis()
        try {
            OfflineUpdateManager.resolveHostAddressesWithTimeout("slow.invalid", timeoutMs = 150L) {
                Thread.sleep(3_000L)
                emptyList()
            }
            org.junit.Assert.fail("应当抛出 DNS 超时异常")
        } catch (error: java.io.IOException) {
            val elapsed = System.currentTimeMillis() - start
            assertTrue("超时应包含超时提示: ${error.message}", error.message.orEmpty().contains("超时"))
            assertTrue("超时不应阻塞过久: ${elapsed}ms", elapsed < 1_500L)
        }
    }

    @Test
    fun extractZipArchive回调解压条目进度() {
        val zipFile = temporaryFolder.newFile("progress-sample.zip")
        java.util.zip.ZipOutputStream(zipFile.outputStream()).use { zos ->
            for (i in 1..3) {
                val payload = "entry-$i".toByteArray()
                val entry = java.util.zip.ZipEntry("dir/file$i.txt").apply { size = payload.size.toLong() }
                zos.putNextEntry(entry)
                zos.write(payload)
                zos.closeEntry()
            }
        }
        val dest = temporaryFolder.newFolder("progress-dest")
        val events = mutableListOf<Pair<Int, Int>>()
        val expanded = OfflineUpdateManager.extractZipArchive(zipFile, dest) { done, total, _ ->
            events += done to total
        }
        assertTrue(expanded > 0L)
        assertTrue("至少回调一次完成进度", events.isNotEmpty())
        assertEquals(3 to 3, events.last())
    }

    private fun createReleaseDirectories(root: File, codeVersion: Int, dependencyVersion: Int, pendingHealth: Boolean) {
        val updates = File(root, "updates")
        check(updates.mkdirs() || updates.isDirectory)
        File(updates, "active-release.json").writeText(
            """{"schemaVersion":1,"codeVersion":$codeVersion,"dependencyVersion":$dependencyVersion,"lockSha256":"${LOCK_A}","legacyDependencies":false,"pendingHealth":$pendingHealth,"previous":null}"""
        )
    }

    private fun manifest(codeVersion: Int, dependencyVersion: Int, lock: String): OfflineUpdateManifest {
        val code = OfflineUpdateArtifact(
            version = codeVersion,
            relativeUrl = "code/code-v$codeVersion.zip",
            size = 10,
            sha256 = "a".repeat(64),
            requiredDependencyVersion = dependencyVersion,
            requiredLockSha256 = lock
        )
        val dependencies = OfflineUpdateArtifact(
            version = dependencyVersion,
            relativeUrl = "dependencies/dependencies-v$dependencyVersion.zip",
            size = 20,
            sha256 = "b".repeat(64),
            lockSha256 = lock
        )
        return OfflineUpdateManifest(code, dependencies, null)
    }

    companion object {
        private val LOCK_A = "c".repeat(64)
        private val LOCK_B = "d".repeat(64)
        private val DEPENDENCY_SHA256 = "b".repeat(64)
    }
}
