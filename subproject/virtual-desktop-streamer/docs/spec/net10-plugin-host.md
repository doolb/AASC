# .NET 10 插件运行时伪代码

```text
启动插件
    沿用 PluginManager 校验的安装路径
    还原可释放的 .NET 10 程序集上下文，共享 SDK
    查找唯一公开可构造插件，绑定 HostMediaHub 服务并启动
    若实现编码器接口则向 HostVideoEncoders 注册
    管理服务展示实际状态，插件页面交给活动实例
关闭或启动失败
    撤销服务和编码器，停止插件并释放加载上下文
启动原协议网关
    复用原网关证书、指纹、插件凭据和现有 WebSocket 协商
    宿主取消时关闭监听，等待在途连接结束
验证
    保留 net471 构建与兼容性检查，测试 .NET 10 真实插件装载、访问、释放和重启
```

~~~text
NET10 插件运行时
    创建可回收 AssemblyLoadContext，入口与同包依赖按只读流加载，SDK 返回默认上下文的同一实例
    保持 AppDomain 分支、SDK 老接口和已有 package 清单不变
    真实 Dashboard 通过上传、启动、访问、停用、恢复验证，错误入口触发回滚
宿主平台流
    HostMediaHub 只有在 backend 支持 IHostPlatformVideoServices 时提供平台视频
    同一插件的所有桌面会话都由 DesktopLease 追踪和回收
    若已有平台能力且来源为 native 或 auto 则创建 DirectVideoBridge 平台模式
    若显式指定 compute 则通过注册的 GPU 编码服务
    平台模式先读一帧，再按序发送，发送完成才允许下一帧进入，避免丢失参考帧
    报告采集后端、分辨率和真实码率，继续走现有音频及受控输入
网关
    绑定双向 TLS 端口成功后调用就绪回调，调用方取消时一起关闭监听与会话
    CLI 仍通过 Ctrl+C 退出，其他进程调用不注册控制台处理器
~~~

~~~text
注册保留前缀
    HostConfig 仅当显式打开且目标是 127.0.0.1 时向 HTTP.sys 注册强通配 URL
    HostMediaHub 以实际能力告知 RemoteGamepad，同步注册对应的媒体 URL
    接受管理或插件 HTTP 请求
        若启用回环限制且 LoopbackAccessPolicy 不通过 → 立即拒绝，不升级、不读取令牌
        否则进入既有鉴权与权限检查
    网关断开时仅回调异常类型、阶段和错误码，禁止记录凭据和请求体
~~~

~~~text
插件打开直接视频时沿用已启用的提供者
    后端实现 IHostDesktopVideoServices 时允许其包装插件桌面会话
    旧宿主无包装时直接调用 HostVideoEncoders.OpenDesktop
    两条路径均以 HostPluginMediaServices 的同一租约追踪并撤销
~~~

~~~text
验证宿主可用
    枚举当前插件实例，要求管理页、GPU 编码与远程手柄三个运行实例
    对比 HTTP.sys 请求队列、网关监听 PID、认证握手及当前隔离目录
    播放原协议桌面 → 校验本进程四条连接与真实音视频计数
    播放插件桌面 → 校验 fMP4 解码、音轨及三个运行实例
    退出 → 停止网关及插件并释放上下文，复核原服务
~~~

~~~text
独立性复核
    列出 Plugin.Host 和 HostTests 未暂存的 C# 来源，核对是否与已知兼容桥匹配
    对于每个已有差异 → git show :相对路径 → 写入独立编译输入目录
    导入临时构建目标，替换三个 Native* 与 EncoderConfigurationChecks，取消编译未跟踪的解析器
    读取 MSBuild Compile 项，确认只替换四个文件，且不影响其他项目
    指定新的 ArtifactsPath 构建 Plugin.Host 的 net471 和 net10.0，编译 Windows 统一宿主
    运行 HostTests，和完整工作区分开记录断言数，检查差异是否只有原先的五个断言
~~~
