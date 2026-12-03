import java.util.Properties
import java.security.MessageDigest

// APK profile 使用 Gradle 属性切换包名、Node 内置能力和独立中间目录。
val offlineBuild = project.findProperty("aascOffline")
    ?.toString()
    ?.equals("true", ignoreCase = true) == true
val embeddedNodeBuild = project.findProperty("aascEmbeddedNode")
    ?.toString()
    ?.equals("true", ignoreCase = true)
    ?: true
val updateOnlyBuild = project.findProperty("aascUpdateOnly")
    ?.toString()
    ?.equals("true", ignoreCase = true) == true
val apkVersionCodeText = project.findProperty("aascVersionCode")?.toString()?.trim().orEmpty()
val apkVersionCode = if (apkVersionCodeText.isEmpty()) 1 else apkVersionCodeText.toIntOrNull()
    ?: error("aascVersionCode 必须是大于 0 的整数")
check(apkVersionCode > 0) { "aascVersionCode 必须是大于 0 的整数" }
val apkVersionName = project.findProperty("aascVersionName")?.toString()?.trim().orEmpty()
val apkProfile = project.findProperty("aascProfile")?.toString()?.trim().orEmpty()
check(!updateOnlyBuild || (offlineBuild && embeddedNodeBuild && apkProfile == "allserver-min")) {
    "update-only APK 必须使用 allserver-min offline profile"
}
val configuredBuildDirectory = project.findProperty("aascBuildDirectory")
    ?.toString()
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
if (configuredBuildDirectory != null) {
    layout.buildDirectory.set(file(configuredBuildDirectory))
}
val nodeRuntimeAssetsDirectory = project.findProperty("aascNodeRuntimeAssetsDir")
    ?.toString()
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?.let { file(it) }
val nodeRuntimeJniLibsDirectory = project.findProperty("aascNodeRuntimeJniLibsDir")
    ?.toString()
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?.let { file(it) }
val defaultMnnRevision = "d407447ed56c4121a11ccbd266dc184ca1ead0c2"
// 保留上游 AAR 作为可校验输入；正式依赖由 npm 原生准备步骤生成，避免重复打包原库。
val sharedAsrAar = rootProject.file("../../../build/android-asr-shared/sherpa-onnx-aasc-shared.aar")
check(sharedAsrAar.isFile) {
    "ASR 共享权重原生库尚未准备，请先执行 npm run prepare:android-asr-shared"
}
val sharedAsrManifest = rootProject.file("../../../build/android-asr-shared/manifest.json")
val sharedAsrManifestText = sharedAsrManifest.takeIf { it.isFile }?.readText().orEmpty()
fun asrManifestDigest(name: String): String? =
    Regex("\"${Regex.escape(name)}\"\\s*:\\s*\"([a-f0-9]{64})\"").find(sharedAsrManifestText)?.groupValues?.get(1)
val asrNdkRoot = System.getenv("AASC_ASR_NDK_ROOT")?.takeIf { it.isNotBlank() }
    ?: "${System.getenv("ANDROID_HOME") ?: "/opt/android-sdk"}/ndk/28.2.13676358"
val asrInputDigest = MessageDigest.getInstance("SHA-256")
for (input in listOf(
    rootProject.file("../../../scripts/ops/prepare-android-asr-shared.js"),
    rootProject.file("native-asr/shared-sensevoice-weights.h"),
    rootProject.file("native-asr/shared-weights-jni.cc"),
    file("$asrNdkRoot/source.properties")
)) {
    check(input.isFile) { "ASR 构建输入缺失: $input" }
    asrInputDigest.update(input.readBytes())
}
val asrFingerprint = asrInputDigest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
check(asrManifestDigest("fingerprint") == asrFingerprint) {
    "ASR 共享原生库未覆盖最新源码，请先执行 npm run prepare:android-asr-shared"
}
val asrArtifactDigest = MessageDigest.getInstance("SHA-256")
sharedAsrAar.inputStream().use { stream ->
    val buffer = ByteArray(65536)
    while (true) {
        val count = stream.read(buffer)
        if (count < 0) break
        asrArtifactDigest.update(buffer, 0, count)
    }
}
check(asrManifestDigest("aarSha256") == asrArtifactDigest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }) {
    "ASR 共享原生库摘要不匹配，请重新执行 npm run prepare:android-asr-shared"
}
val mnnRevision = project.findProperty("aascMnnRevision")
    ?.toString()
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?: System.getenv("AASC_MNN_REVISION")?.trim()?.takeIf { it.isNotEmpty() }
    ?: defaultMnnRevision
val defaultMnnRoot = rootProject.file("../../../3rd/android-mnnllm-prebuilt/$mnnRevision")
val mnnRoot = project.findProperty("aascMnnRoot")
    ?.toString()
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?: System.getenv("AASC_MNN_ROOT")?.trim()?.takeIf { it.isNotEmpty() }
    ?: defaultMnnRoot.absolutePath
val mnnRootDirectory = file(mnnRoot)
check(mnnRootDirectory.resolve("manifest.json").isFile || mnnRootDirectory.resolve("CMakeLists.txt").isFile) {
    "MNN 预编译包或源码 checkout 不存在: ${mnnRootDirectory.absolutePath}（revision=$mnnRevision）"
}

// AGP 9.0+ 内置 Kotlin 支持，无需 org.jetbrains.kotlin.android 插件
plugins {
    id("com.android.application")
}

// Release 签名只允许读取本机忽略配置或环境变量，避免把私钥和密码提交到仓库。
val androidLocalProperties = Properties()
val androidLocalPropertiesFile = rootProject.file("local.properties")
if (androidLocalPropertiesFile.isFile) {
    androidLocalPropertiesFile.inputStream().use { androidLocalProperties.load(it) }
}

fun configuredSigningValue(propertyName: String, environmentName: String): String {
    val localValue = androidLocalProperties.getProperty(propertyName)?.trim()
    return localValue?.takeIf { it.isNotEmpty() }
        ?: System.getenv(environmentName)?.trim().orEmpty()
}

val releaseStoreFile = androidLocalProperties.getProperty("aasc.release.storeFile")
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?.let { rootProject.file(it) }
    ?: rootProject.file("${System.getProperty("user.home")}/.android/aasc-release.keystore")
val releaseStorePassword = configuredSigningValue(
    "aasc.release.storePassword",
    "AASC_RELEASE_STORE_PASSWORD"
)
val releaseKeyAlias = configuredSigningValue(
    "aasc.release.keyAlias",
    "AASC_RELEASE_KEY_ALIAS"
)
val releaseKeyPassword = configuredSigningValue(
    "aasc.release.keyPassword",
    "AASC_RELEASE_KEY_PASSWORD"
)

// 只在 Release 任务执行时校验，保证普通 debug 构建仍可使用默认 debug 签名。
val releaseTaskRequested = gradle.startParameter.taskNames.any {
    it.contains("release", ignoreCase = true)
}
if (releaseTaskRequested) {
    check(releaseStoreFile.isFile) {
        "固定 Release keystore 不存在: ${releaseStoreFile.absolutePath}"
    }
    check(releaseStorePassword.isNotBlank()) {
        "缺少 Release keystore 密码，请配置 aasc.release.storePassword 或 AASC_RELEASE_STORE_PASSWORD"
    }
    check(releaseKeyAlias.isNotBlank()) {
        "缺少 Release key alias，请配置 aasc.release.keyAlias 或 AASC_RELEASE_KEY_ALIAS"
    }
    check(releaseKeyPassword.isNotBlank()) {
        "缺少 Release key 密码，请配置 aasc.release.keyPassword 或 AASC_RELEASE_KEY_PASSWORD"
    }
}

android {
    namespace = "com.aasc.display"
    compileSdk = 34

   defaultConfig {
        applicationId = when {
            offlineBuild -> "com.aasc.display.offline"
            apkProfile == "noserver" -> "com.aasc.display.noserver"
            else -> "com.aasc.display"
        }
        // Microsoft Embedded Speech SDK -> azure-core 1.58.1 使用 MethodHandle，D8 要求 Android 8.0+
        minSdk = 26
        targetSdk = 34
        versionCode = apkVersionCode
        testInstrumentationRunner = "com.aasc.display.GpuInferenceInstrumentation"
        versionName = apkVersionName.ifEmpty {
            when {
                offlineBuild -> "0.1.0-offline"
                apkProfile == "noserver" -> "0.1.0-noserver"
                else -> "0.1.0"
            }
        }
        manifestPlaceholders["appLabel"] = when {
            offlineBuild -> "AASC 显示端 Offline"
            apkProfile == "noserver" -> "AASC 显示端 Noserver"
            else -> "AASC 显示端"
        }
        resValue("bool", "aasc_offline_mode", offlineBuild.toString())
        resValue("bool", "aasc_embedded_node", embeddedNodeBuild.toString())
        resValue("bool", "aasc_update_only_mode", updateOnlyBuild.toString())
        // Microsoft Embedded Speech SDK 仅提供 arm64-v8a 原生库
        ndk {
            abiFilters += "arm64-v8a"
        }
        // CMake 参数属于 defaultConfig.externalNativeBuild，而不是用于绑定
        // CMakeLists.txt 的 android.externalNativeBuild 配置块。
        externalNativeBuild {
            cmake {
                arguments += listOf(
                    "-DAASC_MNN_ROOT=$mnnRoot",
                    "-DAASC_MNN_REVISION=$mnnRevision"
                )
            }
        }
   }

   signingConfigs {
       // 独立 Release 身份与 debug 身份隔离；固定文件缺失时由上面的校验阻止构建。
       create("aascRelease") {
           storeFile = releaseStoreFile
           storePassword = releaseStorePassword
           keyAlias = releaseKeyAlias
           keyPassword = releaseKeyPassword
       }
   }

   buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("aascRelease")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        resValues = true
    }
    // AGP 9 内置 Kotlin：jvmTarget 跟随 compileOptions（默认对齐），无需额外配置
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
        }
    }
    // Node Runtime 和 AASC 服务器运行包由 profile 编排器生成；noserver 不添加这些资产。
    sourceSets {
        getByName("main") {
            if (embeddedNodeBuild) {
                assets.srcDir(nodeRuntimeAssetsDirectory ?: file("$buildDir/generated/node-runtime/assets"))
                jniLibs.srcDir(nodeRuntimeJniLibsDirectory ?: file("$buildDir/generated/node-runtime/jniLibs"))
            }
        }
    }
    packaging {
        jniLibs {
            // sherpa-onnx 1.12.35 与 ORT Java 都携带同名库；二者均基于 ORT 1.23.2，正式 APK 只保留一份。
            pickFirsts += "lib/arm64-v8a/libonnxruntime.so"
            // 目标设备为旧版 Android，必须将内置 Node 库解压到 nativeLibraryDir 后交给 ProcessBuilder 执行。
            useLegacyPackaging = true
            doNotStrip += "lib/arm64-v8a/libaasc_node.so"
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.12.0")
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation("androidx.webkit:webkit:1.11.0")
    // SAF 文档树遍历与 DocumentFile 封装，避免把 content:// URI 当作普通文件路径处理。
    implementation("androidx.documentfile:documentfile:1.1.0")
    // sherpa-onnx Android AAR：官方不上传 Maven Central，改用 GitHub release 产物 vendored 到 libs/
    // 来源: https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.12.35/sherpa-onnx-1.12.35.aar
    // SHA-256: 43cfb818461da559016bd10647c95192f4683c02792b9d9116aba30e2324858e
   implementation(files(sharedAsrAar))
    // Microsoft Cognitive Services Speech SDK（嵌入式离线 TTS）：vendored AAR
    // 来源：Microsoft Cognitive Services Speech Embedded SDK 1.51.2，AAR 已归档到 app/libs/
    implementation(files("libs/client-sdk-embedded-1.51.2.aar"))
    // SDK 依赖 azure-core（仅传输层，不传递其他 azure 依赖以减小体积）
    implementation("com.azure:azure-core:1.58.1")
    // RapidOCR/YOLO11n 通过同一 ORT Java API 执行；native 重复库由 APK 打包阶段验证。
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.23.2")
    implementation("org.opencv:opencv:4.9.0")
    implementation("androidx.exifinterface:exifinterface:1.3.7")
   testImplementation("junit:junit:4.13.2")
    // JVM 单元测试中 android.jar 的 org.json 是 stub（抛 "not mocked"），
    // 引入真实实现以覆盖 android.jar 的桩实现
    testImplementation("org.json:json:20240303")
}
