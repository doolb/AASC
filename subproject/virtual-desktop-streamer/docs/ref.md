# 外部参考

- [dnlib 官方源码](https://github.com/0xd4d/dnlib)：本工程使用固定版本 4.5.0；[元数据保留选项](https://github.com/0xd4d/dnlib/blob/master/src/DotNet/Writer/Metadata.cs) 说明 RID、字符串及签名堆偏移的保护范围。
- [dnSpyEx 6.6.0 官方发布](https://github.com/dnSpyEx/dnSpy/releases/tag/v6.6.0)：调试机使用 netframework 便携版，ZIP SHA-256 `2eadb7f4931ad1882d10477cf57185d288cacc6e3abf9958e7ae73c0a0f31dd1`，安装目录 `D:\AASC-Tools\dnSpyEx-6.6.0`。

- 统一入口依赖：用户现有 `VirtualDesktop.Net.dll` SHA-256 `afc3e72f4779c9d5279dc9c410e064c9b09d681a670984e0e5d6b795b05b3313`；不随源码提交。
- WebView2、LibreHardwareMonitor、PresentMon 版本和许可证分别由 csproj / 本机打包清单管理，工作进程不开放附加服务端口。

- [WebView2 官方下载](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) 与 [固定版分发说明](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution)：本机使用 x64 158.0.4370.45，微软签名 Valid，CAB SHA-256 `a7d41bc8b51f5594130113c8e218742a2762fbc74c4ee4c2a4e59b9ec172aff5`，只解压到 D 盘，不入 Git。
