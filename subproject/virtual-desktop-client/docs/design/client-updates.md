# 客户端内更新

Windows x64 和 Android arm64 启动检查，在公网页提供检查、自动下载开关、局域网地址、进度、取消与安装入口。默认从 arch0 的 withplugin/AASC/Tools 下 NativeWpf 或 AndroidClient 的 updates 下载。并行读取两份小清单以识别过期镜像，优先本地同版本包，公网可独立兜底。只信任内置公钥签名的对应平台清单。禁止降级。用户确认前不安装，连接中不重启。Windows 独立更新器仅替换发行文件，启动失败恢复。Android 调系统安装器，保留包名、签名和应用数据。Streamer 保持原有检查。

Windows 优先文件增量。实际文件哈希一致则复用，变化或缺失才请求内容寻址对象，失败可退完整 ZIP。只清除旧清单中不再发行且原样未改的文件。

已在 WPF db127838a507 和 Android v5 实现。版本序号分别使用出包毫秒时间和 Android versionCode。两端使用专用的 RSA 公钥，Android 另由系统校验证书。实测结果见[自测](../self-test.md)。
