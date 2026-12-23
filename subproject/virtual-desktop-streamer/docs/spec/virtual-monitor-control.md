# 插件虚拟屏控制伪代码（已实现并分发）

## 已有声明

```text
认证通道 = RemoteGamepad现有WebSocket
配置流 = config.set → 校验 → 持久化 → 广播config.current → 重连补发
原厂能力 = IServiceManager.Connect / IVirtualMonitor.Add / Remove / AddIfNecessary
输出依据 = 当前活动DisplayConfig路径 + GDI驱动归属 + 物理显示模式
```

## 新增定义

```text
VirtualMonitorOptions = { mode: auto, width: 1920, height: 1080 }
VirtualMonitorState = { supported, serviceReady, outputs, error }
VirtualMonitorOutput = { target, source, name, driver, vendorMonitor, valid, owned, width, height, refreshRate }
VirtualMonitorRequest = { type, id, scope, monitorMode, target, width, height }
操作队列 = 串行显示控制；归属记录 = 本控制器成功创建且回读确认的输出
```

## 操作流程

```text
收到配置 → 验证认证/尺寸范围 → 规范化 → 保存 → 广播权威配置
连接初始化 → config.current.data.virtualMonitor补发当前配置；monitor.status查询真实显示状态
收到monitor.status → 枚举活动拓扑 → 返回状态，不更改显示
收到monitor.ensure或自动复核 → 进入操作队列 → 回读稳定拓扑
  拓扑未知 → 报告失败，不创建或删除
  任意有效屏幕已活动（包括GameViewer） → 返回复用状态
  已有原厂活动输出 → 返回复用状态，不重复创建
  全部无有效输出 → 确保交互会话原厂服务端点可用 → 再读拓扑
    服务连接已自动创建唯一原厂屏 → 记录新增归属，直接设置模式
    仍无有效屏 → Add一次
    回读新原厂输出 → 记录归属 → 验证1920×1080模式 → 应用 → 回读实际尺寸
收到monitor.add → 显式添加请求经过串行化/容量检查 → 调用原厂 → 回读结果
收到monitor.remove → 检查明确归属与原厂Remove可唯一对应目标
  唯一且归属可确认 → 调用Remove → 回读结果
  不满足 → 返回ownership_conflict，不猜测删除
收到monitor.mode → 校验目标及驱动模式 → 应用 → 回读物理尺寸 → 返回实际状态
热插拔 → 等待短暂稳定 → 重新检查；仅清理可安全确认的自建兜底屏
异常/超时 → 返回明确错误；断线不把旧缓存当作最新显示状态
```

## 2026-12-02 确认后的边界细化

```text
SDK可选能力 = GetVirtualMonitorState / EnsureVirtualMonitor / AddVirtualMonitor / RemoveVirtualMonitor / SetVirtualMonitorMode
状态输出 = 支持性、服务就绪、有效活动输出、原厂归属、物理尺寸、错误
默认配置 = auto / 1920 / 1080；另一模式 = manual（不自动增删）
自动调度 = 插件启动后及每2秒复核；操作前两次拓扑稳定快照；未知状态禁止修改
原厂服务启动 = 当前交互会话内已有Streamer进程 → 原厂IServiceManager.Connect；不由SSH启动Server
创建 = 原厂活动屏已存在则ensure复用，显式add拒绝重复；同一时刻最多一个受管屏
归属 = 创建前后唯一新增原厂targetId；无唯一新增输出则不记录归属
自动移除 = 仅ensure创建的兜底屏、唯一原厂活动屏、另一有效输出已稳定出现
手动add创建的屏幕不受自动回收；显式remove仍要求唯一且本控制器可确认归属
模式设置 = 仅原厂目标；枚举支持模式再应用；回读真实物理尺寸；不改进程级DPI
命令回复 = monitor.current / operation.error，附请求id；不向未认证通道公开控制
设置输入 = config.set(scope=display.virtual, monitorMode, width, height)
设置成功 = 原子持久化规范值 → 广播config.current(scope=display.virtual) → 调度应用
配置成功与显示应用成功分开报告；不将持久化成功标为原厂操作成功
非Windows/net10测试环境 = 明确unsupported；通过可替换后端验证状态规则
```

```text
版本兼容 = 连接初始化保留既有config.current消息数量，将virtualMonitor放入原配置对象
自动状态推送 = 仅已认证且调用过monitor命令或display.virtual配置的会话
Watch排队后 = 再读mode；已切manual则只查状态，不执行ensure
模式支持性 = 应用时枚举驱动支持模式；不承诺保存任意合法尺寸就能显示
```

## 临时副屏

```text
在现有 VirtualMonitorControl 串行队列内维护本次连接标识、唯一原厂目标和恢复状态
monitor.session.status → 复核拓扑，返回实际输出、支持、占用和本次归属；不读取画面
monitor.session.add → 校验已有外部输出、唯一性、宽高、归属、对端和任务冲突 → 添加 → 原厂唯一新建目标和实际尺寸回读
创建失败 → 复读，只回收能确认的本次新建目标；不碰已有屏
目标消失 → 清空归属和待恢复标记；同一连接再次创建时从全新状态开始
monitor.session.mode → 再验本次标识及唯一目标 → 调整并回读，异常时只回滚本次目标
monitor.session.end / 连接释放 / 服务停止 → 先结束相关媒体，再复读并仅移除本次目标；遇归属不明或原屏消失保护现场，后台只能重试已确认归属的恢复
宿主新增可选会话接口 → 在同一驱动锁内对最后一次稳定枚举复查外部有效输出，改模式和移除还需唯一原厂目标且归属未丢失；旧服务拒绝临时写入
独立运行期间自动检查只读，不拦截旧状态查询，拒绝其余显示变更
文件操作 → 若本连接仍持有临时屏则拒绝开始及恢复；文件正在运行也拒绝新增或改动副屏
```
