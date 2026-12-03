package com.aasc.display

import android.app.Activity
import android.content.pm.PackageManager
import android.os.Bundle
import android.widget.TextView
import dalvik.system.DexClassLoader
import java.io.File

/** 复用DeX中的应用进程加载同签名测试APK，避免Instrumentation触发三星迁屏重启。 */
class GpuInferenceTestActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val status = TextView(this).apply { text = "GPU真机验收运行中，请保留当前DeX显示屏。"; setPadding(24, 24, 24, 24) }
        setContentView(status)
        val runId = intent.getStringExtra("runId") ?: return finish()
        Thread({
            try {
                val testPackage = "$packageName.test"
                check(packageManager.checkSignatures(packageName, testPackage) == PackageManager.SIGNATURE_MATCH) {
                    "测试APK必须与当前debug APK使用相同签名"
                }
                val testApk = packageManager.getApplicationInfo(testPackage, 0).sourceDir
                val loader = DexClassLoader(testApk, codeCacheDir.path, null, classLoader)
                val testClass = loader.loadClass("com.aasc.display.GpuInferenceInstrumentation")
                val runner = testClass.getDeclaredConstructor().newInstance()
                val result = testClass.getMethod("executeTests", android.content.Context::class.java, String::class.java)
                    .invoke(runner, applicationContext, runId) as String
                runOnUiThread { status.text = result }
            } catch (failure: Throwable) {
                val report = org.json.JSONObject().put("runId", runId).put("finished", true)
                    .put("results", org.json.JSONArray().put(org.json.JSONObject()
                        .put("name", "DeX测试入口").put("ok", false).put("error", failure.toString())))
                File(filesDir, "gpu-test").mkdirs()
                File(filesDir, "gpu-test/report.json").writeText(report.toString(2))
                runOnUiThread { status.text = report.toString(2) }
                android.util.Log.e("GpuInferenceTest", "DeX验收失败", failure)
            }
        }, "gpu-device-tests").start()
    }
}
