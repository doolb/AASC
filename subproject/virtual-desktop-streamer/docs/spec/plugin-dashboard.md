# 管理网页插件伪代码

## 已有声明

```text
已有生命周期 = IStreamerPlugin.Start / Stop + PluginRuntime 独立域 + PluginManager 串行锁
已有查询 = GET /plugins → Bearer 认证 → 权威状态
已有安全边界 = HTTP 默认仅回环；局域网 HTTP 显式开启；HTTPS 保留；插件可信；管理默认关闭
```

## 新增定义

```text
网页能力 = IPluginWebProvider → 按相对路径返回 PluginWebPage 或空
网页资源 = PluginWebPage { ContentType, Content } → 可跨 AppDomain 序列化
运行能力 = IWebPluginRuntime → 向独立域转发网页请求；旧生命周期接口不变
状态扩展 = PluginStatus { id, installed, enabled, running, error }
管理插件 = plugin-dashboard → 嵌入 HTML/CSS/JS → 仅提供根页面
```

## 操作流程

```text
请求预检 = 拒绝查询参数 → GET / 或 /web/{合法ID}/{相对路径} 才可进入静态网页路由
根请求 = 管理插件运行且无卸载错误 → 跳转其页面；否则返回未找到
网页请求 = 在管理器锁内查找运行实例 → 可选网页能力 → 独立域提供资源 → 校验媒体类型与 UTF8 体积上限 1 MiB → Host 写出统一安全响应头
其他请求 = 先认证 → 沿用原上传/启停/查询流程；网页资源不得覆盖这些路由
Windows 认证失败 = 通过 Response.AddHeader 设置 Bearer 挑战头 → 返回 401；不直接写受限 Headers 集合，避免 Framework 将未登录请求变为 500
页面卸载 = 停用并卸载实例 → 同命名空间下一次请求返回未找到
查询状态 = 扫描 DLL 与启用清单及运行实例 → 分别计算 installed / enabled / running / error
登录 = 本机 127.0.0.1 自动查询；其他入口从密码输入框读取令牌到页面内存 → 清空输入框 → Bearer 请求 /plugins → 成功显示状态和更新时间
刷新 = 登录期间每三分钟串行读取权威状态 → 批量生成表格 → 不使用用户字段拼接 HTML
错误 = 401 清除令牌并回到登录；网络错误清除旧列表并显示连接失败 → 后续周期重试
退出 = 清空令牌与列表 → 取消刷新 → 显示登录框
安装 = 备份现有宿主 DLL 和配置 → 关闭指定 Streamer → 更新 SDK / Host / 网页插件 → 显式启用管理插件和回环管理 → 启动校验 → 失败恢复备份
自测 = 真 HTTP 认证与资源隔离 + 浏览器登录/刷新/退出/XSS + Framework 真实域网页跨域返回/停用/恢复 + Windows 实际进程验证
```

```text
媒体静态页 = GetPage 只返回基础媒体类型 → Host 允许列表验证并加 UTF-8 → CSP connect-src 保留 self，额外允许 ws://当前绑定主机:* → 媒体端口独立认证；禁止任意主机通配
```

## 三分钟刷新（2026-11-27，已实现并部署）

```text
默认刷新间隔 = 180000 毫秒
登录或本机自动进入 = 立即请求插件状态 → 完成后只安排一个三分钟定时器
自动刷新或网络失败 = 按同一个三分钟间隔重新请求 → 页面提示使用分钟
手动刷新 = 立即请求 → 完成后重排三分钟定时器
退出/令牌失效 = 清空定时器和状态 → 新 Token 由用户重新登录，不自动使用旧值
浏览器回归 = 测试页注入定时器探针 → 核对实际调度 180000 → 主动触发一次原回调 → 验证真实请求及刷新结果；生产页无测试探针
```
