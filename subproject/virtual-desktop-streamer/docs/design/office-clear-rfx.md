# 办公 ClearCodec + RemoteFX 传输 · 宿主插件

## 使用场景

在本地插件和公网办公两条线路上，为 `VDF1` 增量画面增加参考 FreeRDP 的 `ClearCodec + RemoteFX` 纯 C# 混合编码扩展（`vdf1.clear-rfx.4`）。文字、表格、代码与扁平界面走无损 ClearCodec，照片、渐变与复杂高熵区域走 64×64 瓦片 RemoteFX（5/3 整数小波 + 10 子带量化 + RLGR1/RLGR3），继续沿用现有三档带宽策略（`OfficeProfile` 与 `OfficePacing`）、滚动复制与停止后补清机制。

## 兼容与约束

- 仅在有办公能力的协议 2 会话声明 `officeRfx`，客户端在每一次 `office.start` 主动协商扩展；优先级为 `vdf1.clear-rfx.4` → `vdf1.copy-yuv.3` → 旧版 `vdf1.copy-palette-filter.2`。旧端完全兼容，不改变认证、授权、音频、输入、融合窗口及中继路由。
- 带宽与节流严格复用现有 `OfficeProfile`（`BytesPerSecond`、`RepairBytes`、`MaxInterval`、`Settle`、`ChangedPercent`、`MinBytes`）与 `OfficePacing` 的压力控制，不在协议外新增独立限速或降帧规则。
- **ClearCodec**：沿用 128×128 区域及 32×32 小块掩码，包含每流有界短程图元缓存（1024 槽、总计 ≤ 4 MiB，确定性环形替换）、主导色带层（Band）与前景 RLEX 残差编码及 Deflate 无损兜底。`Reset`（首帧、切屏、`office.sync` 重建）时两端同步清空缓存。
- **RemoteFX**：将 128×128 区域划分为 2×2 个 64×64 瓦片，仅编码变化象限；屏幕边缘不足 64 像素时按边缘复制延拓，解码后精确裁切。采用定点 YCbCr / 可逆 RCT、3 级 5/3 整数提升小波（Lifting DWT/IDWT）、10 子带移位量化及 RLGR1/RLGR3 自适应熵编解码。
- **三档策略**：
  - 极致省流（`economy`）：文字/UI 优先无损 ClearCodec；高熵区域采用省流量化 RemoteFX，大变化或高压力时发送预览层，静止到期后按 `RepairBytes` 预算补清至本档清晰层。
  - 均衡办公（`balanced`）：文字/UI 优先无损 ClearCodec；高熵区域采用较高质量 RemoteFX，大变化时发预览层，静止后补清。
  - 无损高清（`lossless`）：严禁有损 RemoteFX 或预览标志，按字节数在无损 ClearCodec、无损 5/3 RCT RemoteFX 与可逆 `Yuv444` 之间择优，并完整保留第四字节（X 通道）。
- 滚动复制（`Copy`）继续要求来源区域处于画布内且已补清；在 `ClearRfx` 流中不再受 4:2:0 偶像素色度网格限制，支持任意整数偏移。
- 任何坏头、保留位非零、缓存槽越界或尺寸不匹配、瓦片象限与掩码不符、RLGR 截断或尾随数据、无损档收到有损块或未协商收到新格式均立即失败拒绝。
- 所有编解码逻辑使用纯 C# 实现并放入共享源码，兼容 `net471`、`net10.0`（Windows/Linux）与 Android。

## 交付验证

`RemoteGamepad`（`net471` 与 `net10.0`）、`BrowserMediaSmoke` 均已构建通过，`HostTests` 共 1,184 项检查全部通过（含 3 级 5/3 小波、RLGR1/3、ClearCodec 图元缓存与两阶段提交、三档混合路由、奇数偏移滚动复制与畸形包拒绝）。1280×720 基准对照中，文档首屏由 54.9~73.1 KB 降至 9.3 KB，图文混合首屏节省 31.8%~46.9%，局部编辑节省 51.9%~63.0%。待真机（Windows 宿主、WPF、Android APK）实测联调与发布。

[实现](../spec/office-clear-rfx.md) · [任务](../task/20261230_1845_办公ClearCodec与RemoteFX传输.md)
