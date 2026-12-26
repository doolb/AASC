# 任务执行文档：修复 Android Release APK 启动即闪退

- **时间**：2026-12-26
- **目标**：定位并修复新版 Android 签名 APK 打开即闪退问题，在真机复验通过后重新发布并同步各端下载/备份目录。

## 1. 需求与现象

- 用户反馈最新发布的 `virtual-desktop-client-android-arm64.apk` 安装后点击打开立即闪退。
- 此前 `Debug` 构建的旧包可正常启动，而近期 Phase 4B 与纯 APK 管理台版本切换为 `dotnet publish -c Release -p:RunAOTCompilation=false` 打包。

## 2. 根因分析（真机 `adb logcat` 实证）

- 在 `arch0` 连接的真机（`192.168.1.6:5555`）上使用隔离包 `com.aasc.virtualdesktopclient.validation`（`-p:VdTestProfile=true`，不触碰正式包及用户数据）复现并捕获崩溃堆栈：
  - `java.lang.UnsatisfiedLinkError: No implementation found for boolean crc6476820796901764d1.TransferDocumentProvider.n_onCreate()`
- 检查 `Microsoft.Android.Sdk.Linux/36.1.135/tools/Xamarin.Android.Common.targets` 与生成的 JCW：
  - `Release` 模式下 `AndroidIncludeDebugSymbols=false`，使 `_AndroidUseMarshalMethods` 默认变为 `true`；
  - 编译器移除所有 JCW（包括 `ClipboardImageProvider`、`TransferDocumentProvider`、`UnifiedActivity`）中的 `static { mono.android.Runtime.register(...); }`；
  - 项目为动态加载原厂协议程序集设置了 `<AndroidLinkMode>None</AndroidLinkMode>`，导致静态 JNI Marshal 导出未生成，进程刚进入 `ActivityThread.installContentProviders` 即崩溃。

## 3. 设计与伪代码（Spec）

- 已同步更新：
  - `subproject/virtual-desktop-client/docs/design/unified-client.md`
  - `subproject/virtual-desktop-client/docs/spec/unified-client.md`
- 核心策略：在 `android/Client.Android.csproj` 显式配置 `<AndroidEnableMarshalMethods>false</AndroidEnableMarshalMethods>`，保证 `Release` 与 `Debug` 构建均保留 `mono.android.Runtime.register` 注册机制；重编前清理 `android/obj/Release` 避免旧 JCW 增量缓存残留。

## 4. 受影响模块与文件

- `subproject/virtual-desktop-client/android/Client.Android.csproj`
- `subproject/virtual-desktop-client/docs/design/unified-client.md`
- `subproject/virtual-desktop-client/docs/spec/unified-client.md`
- `subproject/virtual-desktop-client/docs/changelog.md`
- `subproject/virtual-desktop-client/docs/todo.md`

## 5. 自测、兼容性与性能评估

- **自测用例**：
  1. 清理 `android/obj/Release` 后以 `-c Release -p:RunAOTCompilation=false` 编译生产 APK，核对 `ClipboardImageProvider.java` 包含 `mono.android.Runtime.register`。
  2. 编译签名 `apksigner verify --print-certs` 证书指纹仍为 `c83a55a60cb3a85d763c558a41c453bcf1e3d7a997b56f1cfb970daddc198cf6`，支持覆盖安装不丢用户绑定数据。
  3. 使用隔离测试包 `com.aasc.virtualdesktopclient.validation` 安装到真机 `192.168.1.6:5555` 启动，验证 `pidof` 存活、`UnifiedActivity` 位于前台、`logcat -b crash` 为空，并清理测试包。
  4. 公网 `http://120.79.245.103/mnt/virtual-desktop/virtual-desktop-client-android-arm64.apk` 返回 HTTP 200 且文件大小、SHA-256 与 `manifest.json`、本地产物一致。
- **兼容性**：覆盖 Android 9+（minSdk 28, targetSdk 36, arm64-v8a），不改变包名、签名、数据目录或任何业务协议。
- **性能**：仅恢复常规 JNI `Runtime.register`（与此前稳定版本一致），无额外运行时开销或内存回退。

## 6. 风险评估与预计工时

- **风险**：低。修改仅作用于 Android MSBuild JCW 代码生成属性；唯一注意点是增量构建不会自动重建旧 JCW，必须清理 `android/obj/Release`。
- **预计工时**：0.5 小时（含根因定位、修复、真机验证与全渠道重新发布）。
