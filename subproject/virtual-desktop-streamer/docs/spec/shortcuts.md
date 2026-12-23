# 快捷应用与唤醒伪代码

```text
远端配置文件 → v1，最多 64 项，检查唯一 id、短名称、限定 profile 列表、类型和必要字段
连接 → v2 且显式委派 apps 或 wake → session.ready 返回 shortcuts=true → 读取当前委派专属可见目录与快捷顺序
版本 → 管理目录内容摘要 + 委派的已选列表修订号 → 修改或执行时重新校验当前版本和授权
shortcut.list → shortcut.current，只暴露 id、标题、类型、可用状态、已选顺序和不含敏感内容的版本号
config.set scope=access.shortcuts → 再次检查占用 → 校验已选 id 列表为目录子集、无重复且不超过 16 项 → 同卷原子保存 → 只向相同委派的活动连接广播
shortcut.launch → 拒绝忙碌和未登记项 → 校验本地可执行文件路径、普通用户会话及散列 → 固定目标无参数启动
shortcut.wake → 拒绝非唤醒项 → 只向本地广播已固定的 magic packet → 提示发出但未能确认开机
请求失败 → 错误与请求 id 关联，不回显路径、MAC、令牌或宿主异常栈，不影响已有媒体
三端 → 读取目录与已选顺序 → 编辑副本 → 搜索、添加、上移、下移、删除、保留或放弃 → 收到新版本提示并重新载入
```

```text
平台检查 → 现代 .NET 使用 OperatingSystem.IsWindows 做运行时保护；Framework 保持 Win32NT 判断 → 只在 Windows 非提升交互上下文继续启动
```
