# VNC 独立轻量版（.NET Framework 4.7 单 EXE）

## 1. 目标与边界

提供可独立分发、双击即用的 Windows 轻量 VNC 客户端 `VDVncLite.exe`（发布固定名 `virtual-desktop-vnc-lite-win.exe`）：

- **运行环境**：仅依赖 Windows 10/11 系统预装的 `.NET Framework 4.7.1+`，无需安装 .NET 10 运行时，无外部 DLL 目录。
- **单文件方案（方案 B）**：将 `BouncyCastle.Cryptography.dll`（`net461`）经 GZip 压缩内嵌为单 EXE 托管资源，启动时通过 `AppDomain.AssemblyResolve` 按需解压到内存加载，单文件体积约 2 MB，完整保留与主客户端一致的 `X509Vnc`、`TLSVnc`、`VncAuth`（仅回环）及连续 zlib 解压能力。
- **连接范围**：聚焦 **TCP 直连 VNC**（RFB 3.8），不含公网反向网关、WebRTC、RDP 与 scrcpy 栈。
- **界面与渲染**：采用 WinForms + 原生 GDI 32-bit DIB（`StretchDIBits`）脏区绘制，支持自适应/原始大小、全屏（F11）、键鼠、中文 IME（`WM_IME_COMPOSITION`/`WM_CHAR`）、Ctrl+Alt+Del、暂停输入、显示号换算（显示号 1 → 5901）。
- **凭据与收藏**：复用与主客户端一致的本机收藏格式（独立存放在 `%LOCALAPPDATA%\AASC\VDVncLite\profiles.json`），默认不保存密码，勾选「记住密码」并出画后存入 Windows 凭据管理器（`advapi32.dll`）。
- **中文剪贴板增强**：支持 RFB Extended Clipboard UTF-8 双向同步、跨窗口复制后切回自动同步，以及命中敏感文本规则时弹窗询问「仅本次复制 / 取消」。

## 2. 独立自动更新

- 复用现有 RSA-3072 + SHA-256 签名私钥（`scripts/sign-update.cjs` 新增 `vnc-lite` 平台），生成 `vnc-lite-update.json` 与 `<sha256>.exe`，同步发布至局域网镜像与公网下载目录，不干扰现有完整版 WPF 与 Android 更新通道。
- 客户端内置只读 SPKI 公钥（与 `UpdateKey.Public` 一致），先并发查询局域网镜像与公网源的 `vnc-lite-update.json`，验证签名与单调版本号（`serial`）后优先走局域网下载、失败回退公网，支持 HTTP Range 断点续传与下载后全量 SHA-256 校验。
- **单文件无黑框原地更新**：
  1. 校验新 EXE 写入同目录 `<exe>.new`；
  2. 将运行中的旧 EXE 重命名为 `<exe>.old`（Windows 允许重命名运行中映像）；
  3. 将 `<exe>.new` 原子改名为正式 EXE 名；
  4. 启动新进程并附带 `--cleanup-old`，新进程启动后清理 `<exe>.old`；若中间任一步失败自动回滚 `<exe>.old` 并提示手动重试。
