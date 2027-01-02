# 办公 ClearCodec + RemoteFX 传输 · 宿主插件

- **任务描述**：参考 FreeRDP 的 ClearCodec（MS-RDPEGFX）与 RemoteFX（MS-RDPRFX），以纯 C# 在 `VDF1` 增量协议上新增 `vdf1.clear-rfx.4` 混合编解码模式；带宽、节流与补清预算严格沿用现有 `OfficeProfile` 与 `OfficePacing` 设计。
- **Design 需求**：见 [设计](../design/office-clear-rfx.md)。
- **Spec 设计**：见 [伪代码](../spec/office-clear-rfx.md)。
- **受影响模块与文件**：
  - 共享源码：`virtual-desktop-client/src/Shared/OfficeWire.cs`、新增 `OfficeClearCodec.cs`、`OfficeRemoteFx.cs`
  - 宿主插件：`plugins/RemoteGamepad/RemoteGamepad.csproj`、`RemoteMessages.cs`、`RemoteGamepadPlugin.cs`、`OfficeStream.cs`、`OfficeEncoder.cs`、`OfficeScroll.cs`、新增 `OfficeClearRfxEncoder.cs`
  - 测试工程：`tests/HostTests/OfficeClearRfxChecks.cs`、`tests/HostTests/Program.cs`、`tests/BrowserMediaSmoke/BrowserMediaSmoke.csproj`
- **自测用例**：
  - ClearCodec 像素级无损往返、纯色/文字/表格/图标缓存命中与 `Reset` 清空验证
  - RemoteFX 64×64 与奇数/小尺寸边缘延拓裁切、5/3 整数小波可逆性、RLGR1/RLGR3 边界与畸形包拒绝
  - 三档（`economy`、`balanced`、`lossless`）内容分类路由、大变化预览与静止按预算补清、任意偏移滚动复制、未协商/跨档/保留位/越界拒绝
- **兼容性测试**：验证 `vdf1.clear-rfx.4`、`vdf1.copy-yuv.3`、`vdf1.copy-palette-filter.2` 三代协商共存，`net471` 与 `net10.0` 双目标编译通过，原有 `HostTests` 全量回归通过。
- **性能测试**：在同一组文字/表格/照片/混合办公样本上，记录 `ClearCodec + RemoteFX` 与现有 `vdf1.copy-yuv.3` 的首屏字节、增量字节、滚动字节及单帧编解码耗时对照。
- **风险评估**：
  - ClearCodec 缓存两端不同步风险 → 采用确定性环形槽位与 `Reset` 强制双端清空，槽位越界或尺寸不符直接报错重建。
  - 纯 C# RemoteFX CPU 开销风险 → 仅高熵区域走 RemoteFX，文字/UI 走轻量 ClearCodec，使用纯整数 5/3 提升小波并复用每流预分配缓冲避免 GC。
  - 旧客户端或既有测试断言变化 → 通过独立 `officeRfx` 能力按流协商，旧路径保持原行为。
- **预计工时**：3 至 5 小时。
- **待确认项**：是否需要后续同步构建并发布 61 / 备份目录 / 公网安装包及 Android APK（本次先完成代码、自测、性能对照和全目标编译验证）。

## 2026-12-30 执行结果

已完成共享纯 C# `OfficeClearCodec.cs`、`OfficeRemoteFx.cs`、协议扩展 `OfficeWire.cs` 及宿主路由 `OfficeClearRfxEncoder.cs` / `RemoteGamepadPlugin.cs` / `OfficeStream.cs` / `OfficeEncoder.cs` 集成。`RemoteGamepad`（`net471`、`net10.0`）与 `BrowserMediaSmoke` 0 错误编译通过；`HostTests` 1,184 项全量回归通过。

1280×720 基准对照（vs `vdf1.copy-yuv.3`）：
- `economy`：文档首屏 54,939 B → 9,277 B（-83.1%，解码 77.4→11.0ms），混合首屏 68,310 B → 46,590 B（-31.8%），局部编辑 1,213 B → 584 B（-51.9%）
- `balanced`：文档首屏 58,727 B → 9,277 B（-84.2%，解码 19.8→9.2ms），混合首屏 113,392 B → 60,192 B（-46.9%），局部编辑 1,271 B → 584 B（-54.1%）
- `lossless`：文档首屏 73,085 B → 9,337 B（-87.2%），混合首屏 842,632 B → 503,872 B（-40.2%，编码 266.9→139.1ms），局部编辑 1,587 B → 587 B（-63.0%）
