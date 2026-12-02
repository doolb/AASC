# 三端 Compute 设置与播放伪代码

状态：2026-12-02 已按下述伪代码实现；平台验收范围见任务与 self-test 文档。

## 已有声明

- PluginSessionClient：认证、消息、Video/Audio 回调、媒体停止屏障。
- 服务端 config.set/config.current：video.source、video.resolution、browser.media。
- FragmentedMp4Reader：Feed、SampleReady、视频尺寸。
- 三端控制中心与现有媒体开始/停止流程。

## 新增定义

- VideoOptions { mediaSource, encodingResolution, maxWidth, maxHeight, browserBandwidth }
- VideoOptionsState { authoritative, draft, pendingRequest, configurationReceived, savedForNextSession }
- AndroidPluginPlayback { surface, reader, decoder, boundedQueue, generation, stopped }

## 操作流程

```text
连接初始化 → 展示默认 auto、720p 与既有低带宽档位 → 禁用保存直到收到当前配置
收到 config.current → 按消息所属 scope 合并已存在字段 → 更新 authoritative
权威配置广播 → 刷新三端控件并阻止反向触发保存 → 保持当前视频继续播放
用户编辑 → draft → 校验预设或自定义偶数边界与面积
合法 draft → 按对应 scope 生成带 id 的 config.set → 等待同 id 回执
保存成功 → 展示服务端规范化值与下次视频生效提示
保存失败或超时 → 展示失败并恢复权威值 → 不自动重启视频
用户重新开始 → 等待保存完成 → 停止旧媒体并等待释放 → 创建新媒体会话
视频状态 → 显示当前实际来源、尺寸与编码统计 → 不把下一次配置标为正在生效
断线 → 清空 pending 和有效配置标志 → 释放输入、媒体与解码资源

Android 插件开始 → 等待有效 Surface 与认证完成 → 创建 reader 与有界解码队列
网络 kind 2 → reader.Feed → H.264 sample → 解码队列 → MediaCodec → Surface
新初始化段或尺寸变化 → 换代并重建解码器 → 从有效关键帧恢复
队列超限或解码失败 → 明确停止并报告 → 不阻塞网络音频和配置接收
Surface 销毁、后台、返回或断开 → 停止媒体 → 释放队列、解码器和输入
```

## 实施补充

```text
按 scope 分组保存来源、缩放和带宽 → 每组分别等待匹配 id 与 scope 的回执
任意组失败 → 提示部分设置可能已保存 → 从权威状态回填，不声称事务回滚
媒体重开 → 发送停止并等待 session.pong 屏障 → 丢弃旧初始化段和队列 → 启动新视频
Android 解码工作线程独占 MediaCodec → 网络回调只进入有界队列 → 取消后等待线程释放
旧服务端缺少来源或分辨率字段 → 禁用新增配置并提示升级宿主
```

## Compute 原生客户端带宽预算

```text
启动视频 → 已选择媒体源
媒体源为 Compute 或传输为 WebRTC → 读取宿主 browserBandwidth → 将预算传入媒体源
原厂 fMP4 路径 → 保留既有空档位语义
```

核对发现服务端原先只把档位传给 WebRTC；本次补齐 Compute 的 WebSocket 原生客户端，否则 WPF/APK 设置不会影响编码。

```text
Android 输出格式变更 → 保持 fMP4 声明的可见宽高作为显示比例 → 不把解码器宏块对齐后的填充尺寸当作画面尺寸
```

## 持续播放自测

```text
逐档保存 → 断言当前画面尺寸保持 → 显式重开 → 等待播放器 readyState、非零呈现帧与目标尺寸
VD_HOLD_SECONDS > 0 且当前 720p → 等待媒体时间前进指定秒数 → 断言帧数持续增加 → 记录丢帧
finally → 逐 scope 恢复测试前的宿主配置 → 关闭测试页面
```

```text
fMP4 首播或剩余缓冲低于80ms → 暂停并收集至少250ms连续缓存 → 从保留250ms余量的位置开始播放
SourceBuffer 回调 → 核对仍属于当前 MediaSource → 过期会话直接返回
播放落后缓存末端超过1秒 → 跳至末端前250ms，保留解码余量
持续播放断言 → 使用总帧减丢弃帧，不能以收到帧或媒体时间代替呈现
```
