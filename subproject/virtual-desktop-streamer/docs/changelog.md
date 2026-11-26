# 变更记录

### Streamer 扩展

- ✅ [2026-11-26] 完成基于现有 EXE 的可编译插件基础及受版本限制补丁工程。
  - 新增 `package.json`、`Directory.Build.props`、`src/Plugin.Sdk`、`src/Plugin.Host`、`tools/StreamerPatch`、`examples/DiagnosticPlugin`、配置初始化和自测脚本；生产 DLL 为 net471，工具与 Linux 测试为 net10。
  - 补丁只接受已检查 SHA-256/1.34.19.0，保留原件及文件名，在原启动入口初始化成功后注入一次异常保护反射引导，避免提前退出路径启动插件；重新检查原指令、分支、异常区域及输入哈希，输出哈希清单。重复构建 EXE 哈希一致。
  - 完成 Bearer 认证、远程 HTTPS 约束、受限托管 DLL 上传、SHA-256、原子替换、独立 AppDomain 生命周期、影子复制、启用清单、重启恢复、持久化失败回滚及卸载失败重试。管理默认关闭。
  - `npm run build` 及 `FrameworkSmoke` 编译均为 0 warning/0 error；`npm test -- <真实原始EXE>` 通过 47 项检查，含真实 HTTP、引导 IL 异常分支及实际二进制补丁。配置初始化验证默认关闭、摘要匹配、0600 权限及拒绝覆盖。
  - 已提供 `npm run test:windows`，生产 AppDomain 与 Streamer 实机启动、旧客户端音视频和输入仍需 Windows 验收；Linux Wine/Mono 尝试超时，不计为验证通过。EXE、DLL、反编译产物、凭据和 Wine 缓存不提交 Git。
- ✅ [2026-11-26] 定位无视频连接的服务端握手及媒体生命周期依赖。
  - 新增 `research:protocol` 和 `docs/design/no-video-protocol.md`，记录原始 MVID、方法 token 和 IL 位置。服务端串行等待消息/视频/音频/控制，连接后共同启动音频与桌面采集；`StopVideo` 会切回桌面，不是无视频开关。
  - 更新 design/spec/task/todo/README/usage；完成基础实现的条目已移出 todo，保留 Windows 回归、能力协商/媒体解耦及后续原生浏览器插件。本轮没有部署 Linux 中转或修改旧媒体协议。
- ✅ [2026-11-26] 记录反编译全量导出及失败构建结果。
  - 全量规范化导出完成，`artifacts/normalized-build.log` 为 1850 个错误；完整厂商工程尚不能普通重建，后续列为可选研究，插件补丁工程独立编译。
- ✅ [2026-11-26] 建立基于用户现有 EXE 的插件扩展设计、伪代码与任务；不实施 Linux 转发。
- ✅ [2026-11-26] 补充从现有 EXE 导出工程并尝试编译的验证方案。
