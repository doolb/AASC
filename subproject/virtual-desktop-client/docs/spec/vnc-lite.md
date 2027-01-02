# VNC 独立轻量版实现伪代码（.NET Framework 4.7.1）

## 1. 单文件内嵌依赖加载

```text
Program.Main()
    注册 AppDomain.CurrentDomain.AssemblyResolve
        请求 BouncyCastle.Cryptography → 读取内嵌 GZip 资源 "embedded/BouncyCastle.Cryptography.dll.gz"
        解压到 byte[] → Assembly.Load(bytes)（只加载一次并缓存）
    若参数含 "--cleanup-old" → 尝试删除同目录 "<currentExe>.old"（忽略占用重试 5 次）
    启动 WinForms 主窗体 MainForm
```

## 2. RFB 协议与 GDI 渲染

```text
共享协议核心（与主客户端同源逻辑，兼容 net471）：
    RfbClient / RfbPixels / RfbClipboard / VncNegotiation / NativeKeys / NativeGeometry
    zlib 连续流（Z_SYNC_FLUSH）：使用 BouncyCastle Zlib Inflater / Deflater，跨矩形保留字典
    Tight JPEG：使用 System.Drawing.Bitmap + LockBits(Format32bppArgb) 直接行拷贝进 PixelSurface
    凭据存储：DesktopPasswordStore（advapi32.dll CredReadW/CredWriteW/CredDeleteW，前缀 AASC.VncLite/desktop/）

WinForms 画布 CanvasControl：
    双缓冲关闭背景擦除，OnPaint 直接通过 P/Invoke StretchDIBits 将 PixelSurface 的 32-bit 顶向下像素绘制到窗口客户区
    Dirty 通知节流合并到 UI 线程 Invalidate()
    IME 输入：WndProc 拦截 WM_IME_COMPOSITION(GCS_RESULTSTR) 与 WM_CHAR，过滤组合期单键，只提交最终 Unicode 文本
    焦点恢复（Activated）：检查系统剪贴板序号变化，非远端回显且在发送方向开启时触发一次自动 Offer
    敏感文本确认：非阻塞投递到 UI 窗体弹出「仅本次复制 / 取消」（默认取消、隐藏正文），批准后校验会话/版本再发送或写入
```

## 3. RSA-3072 签名检查与单文件自替换更新

```text
LiteUpdater.CheckAsync(lanRoot, wanRoot, currentSerial)
    并发 GET <root>/vnc-lite-update.json（禁止重定向，超时 6s）
    解析 { payload(base64), signature(base64) }
    从 UpdateKey.Public (DER SPKI) 解析 RSA Modulus/Exponent 构造 RSACryptoServiceProvider
    VerifyData(payloadBytes, SHA256, signatureBytes) → 失败直接拒绝
    解析 ReleaseInfo(platform=="vnc-lite", serial, version, bytes, sha256)
    若 latest.serial <= currentSerial → 返回 null（已是最新）
    返回 UpdatePlan(latest, 有效镜像源列表)

LiteUpdater.DownloadAndApplyAsync(plan)
    按源顺序下载 <sha256>.exe 到 <exeDir>/<sha256>.part（支持 Range 续传）
    计算全量 SHA-256 与字节数 → 不一致则删除 .part 并切换下一个源
    复制/移动至 <exePath>.new
    try:
        若存在旧 <exePath>.old 则删除
        File.Move(<exePath>, <exePath>.old)
        File.Move(<exePath>.new, <exePath>)
    catch:
        若 <exePath> 不存在且 <exePath>.old 存在 → File.Move(<exePath>.old, <exePath>) 回滚
        抛出明确错误
    Process.Start(<exePath>, "--cleanup-old")
    Application.Exit()
```
