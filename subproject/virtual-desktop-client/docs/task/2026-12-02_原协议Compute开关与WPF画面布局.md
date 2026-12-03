# 原协议 Compute 开关与 WPF 画面布局

状态：2026-12-03 默认开启实现及61验收完成，原用户故障客户端复核和101分发另列待办。

## 任务与设计

用户报告 61 原协议约30 FPS，WPF WebRTC画面底部拉伸，并要求原协议可选择自研Compute。设计见 design/video-transport-and-pacing.md，伪代码见 spec/video-transport-and-pacing.md。

用户于2026-12-03指定默认开启，按已告知宿主共享开关方案实施（已认证WS保存、后续重连生效）。原协议帧率对照已完成，详见执行结果。

## 受影响模块

Streamer NativeEncoderBridge、HostMediaHub、新增可选SDK设置接口、RemoteFeatures、RemoteGamepadPlugin；WPF VideoOptions、NativeVideoWindow.VideoOptions及XAML，MediaFoundationVideoDecoder、D3D11VideoHost、NativePlayback；对应宿主配置和NativeVideoSmoke自测。

## 自测与兼容

- 配置缺失默认 Compute；布尔值校验、持久化失败、广播与重连初始化一致；旧宿主控件不可操作。
- Compute开/关各验证实际选择、失败回退、既有会话不热切换；提供者不存在不误报Compute。
- 带填充行跨度、720p/540p/1080p及裁剪偏移；底部边缘图案正确、等比例显示；硬件与软件NV12分别验证。
- 同一来源及分辨率下比较WPF WebRTC/fMP4；重开与尺寸变化回归。

## 性能与设备

61 原协议按同条件记录实际编码器、协商帧率、编码耗时及接收/呈现速率，避免以累计30帧诊断阈值充当30FPS。101已按用户要求睡眠，本轮不唤醒。新增实测已完成，结果见下文。

## 风险与工时

跨AppDomain接口、插件启动顺序、配置持久化与宿主策略一致性；有效显示区域和NV12布局需按驱动真实输出核实。预估实现及本地回归半天，实机验证另计；依赖用户确认及故障可复现，不承诺未验证性能。

## 执行结果

用户于2026-12-03修订默认开启后实施。实现与验证见design/spec及changelog当日记录；WPF5cbd2ec93795、宿主335检查、客户端24+33检查、61八项UI和四种灰阶测试通过，原协议Compute/原厂分别约30/60FPS。自研调用含同步21.7ms，不是纯内核基准。101保持睡眠。原故障客户端待确认，未宣称原场景逐像素复现。
