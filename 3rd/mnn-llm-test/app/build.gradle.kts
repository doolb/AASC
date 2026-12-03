plugins { id("com.android.application") }

val repository = rootProject.file("../..")
val sharedAndroid = repository.resolve("src/apps/android-display/app/src/main")
val mnnRevision = "d407447ed56c4121a11ccbd266dc184ca1ead0c2"
val mnnRoot = repository.resolve("3rd/android-mnnllm-prebuilt/$mnnRevision")

// 仅同步明确依赖的三个文件，主工程始终是唯一维护来源，不引入显示端其他模块。
val syncSharedMnnSources = tasks.register<Sync>("syncSharedMnnSources") {
    from(sharedAndroid.resolve("java")) {
        include("com/aasc/display/MnnLlmEngine.kt", "com/aasc/display/CpuCluster.kt", "com/aasc/display/CpuAffinity.kt")
    }
    into(layout.buildDirectory.dir("generated/source/sharedMnn"))
}
android {
    namespace = "com.aasc.mnntest"
    compileSdk = 34
    ndkVersion = "28.2.13676358"
    defaultConfig {
        applicationId = "com.aasc.mnntest"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
        testInstrumentationRunner = "com.aasc.mnntest.DeviceSmokeInstrumentation"
        ndk { abiFilters += "arm64-v8a" }
        externalNativeBuild {
            cmake { arguments += listOf("-DAASC_MNN_ROOT=${mnnRoot.absolutePath}", "-DAASC_MNN_REVISION=$mnnRevision") }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    externalNativeBuild {
        cmake { path = file("src/main/cpp/CMakeLists.txt") }
    }
    sourceSets.getByName("main") {
        kotlin.directories += layout.buildDirectory.dir("generated/source/sharedMnn").get().asFile.absolutePath
        assets.srcDir(rootProject.layout.buildDirectory.dir("generated/model-assets").get().asFile)
    }
    packaging.jniLibs.useLegacyPackaging = true
    androidResources.noCompress += listOf("mnn", "weight", "txt")
    testOptions.unitTests.isReturnDefaultValues = true
}
tasks.named("preBuild") { dependsOn(syncSharedMnnSources) }
tasks.configureEach {
    if (name.startsWith("compile") && name.endsWith("Kotlin")) dependsOn(syncSharedMnnSources)
}
dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
