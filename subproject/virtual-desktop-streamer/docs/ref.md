# 外部参考

- [dnlib 官方源码](https://github.com/0xd4d/dnlib)：本工程使用固定版本 4.5.0；[元数据保留选项](https://github.com/0xd4d/dnlib/blob/master/src/DotNet/Writer/Metadata.cs) 说明 RID、字符串及签名堆偏移的保护范围。
- [dnSpyEx 6.6.0 官方发布](https://github.com/dnSpyEx/dnSpy/releases/tag/v6.6.0)：调试机使用 netframework 便携版，ZIP SHA-256 `2eadb7f4931ad1882d10477cf57185d288cacc6e3abf9958e7ae73c0a0f31dd1`，安装目录 `D:\AASC-Tools\dnSpyEx-6.6.0`。

- 统一入口依赖：用户现有 `VirtualDesktop.Net.dll` SHA-256 `afc3e72f4779c9d5279dc9c410e064c9b09d681a670984e0e5d6b795b05b3313`；不随源码提交。
- WebView2、LibreHardwareMonitor、PresentMon 版本和许可证分别由 csproj / 本机打包清单管理，工作进程不开放附加服务端口。

- [WebView2 官方下载](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) 与 [固定版分发说明](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution)：本机使用 x64 158.0.4370.45，微软签名 Valid，CAB SHA-256 `a7d41bc8b51f5594130113c8e218742a2762fbc74c4ee4c2a4e59b9ec172aff5`，只解压到 D 盘，不入 Git。


## 网页 WebRTC

- [SIPSorcery 官方源码](https://github.com/sipsorcery-org/sipsorcery)、[NuGet 10.0.17](https://www.nuget.org/packages/SIPSorcery/10.0.17)：ICE/DTLS/RTP/SRTP 与 H264 传输，锁定版本及依赖见 BrowserMedia/packages.lock.json。实际包许可含 BSD3 与额外地域限制，完整文本随组件 licenses 分发，不能简称没有附加条件的 BSD。
- [Concentus 官方项目](https://github.com/lostromb/concentus)、[NuGet 2.2.3](https://www.nuget.org/packages/Concentus/2.2.3)：受管 Opus 编码，保留实际包 LICENSE。
- [RFC8834](https://www.rfc-editor.org/rfc/rfc8834.html)、[RFC6184](https://www.rfc-editor.org/rfc/rfc6184.html)：WebRTC RTP/SRTP 与 H264 RTP 封装、SDP profile/level 和分包模式；实际编码能力仍以浏览器与宿主协商为准。

- [RFC8836 实时媒体拥塞控制要求](https://www.rfc-editor.org/rfc/rfc8836.html)：低延迟、速率适应与避免队列堆积的设计依据；本实现使用应用层接收反馈，不宣称完整GoogCC。
- [WebRTC统计标准](https://www.w3.org/TR/webrtc-stats/)：浏览器接收端packetsLost、jitter、framesDecoded和候选对RTT指标。

- HttpListener 通配前缀与 HTTP.sys 规则：https://learn.microsoft.com/en-us/dotnet/api/system.net.httplistenerprefixcollection.add?view=netframework-4.7.1 （0.0.0.0 内部映射 + 前缀，不作为请求连接目标）。

- [DXC v1.9.2609官方发布](https://github.com/microsoft/DirectXShaderCompiler/releases/tag/v1.9.2609)：cs_6_0解码核工具链，构建ZIP固定SHA256及白名单提取，许可与散列见`tools/Dx12DecodeProbe/third-party-notices.txt`。
- [OpenH264固定提交](https://github.com/cisco/openh264/tree/78783f195ce116ecbaea83f7fac0ea8a355518b5)：参考CABAC概率/初始化和去块标准码表；保留BSD-2-Clause许可及具体文件SHA256，不调用其CPU解码器。
