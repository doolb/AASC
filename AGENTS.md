# 项目规则

## 文档规范

| 文件 | 说明 |
|------|------|
| docs/design.md | 主工程及跨端集成设计文档索引 |
| docs/design/*.md | 主工程及跨端集成模块的设计文档 |
| docs/spec.md | 主工程及跨端集成实现文档索引 |
| docs/spec/*.md | 主工程及跨端集成模块的实现文档，使用伪代码描述，和实际代码同步更新 |
| docs/todo.md | 主工程待处理、可选和进行中任务列表 |
| docs/usage.md | 主工程使用说明 |
| docs/rules.md | 代码规范、文件结构、命名约定 |
| docs/ref.md | 外部资源参考（API文档、库文档等） |
| changelog.md | 主工程变更日志 （新需求、修复问题、优化性能等） |
| readme.md | 项目介绍、安装说明、使用说明 |
| docs/task/*.md | 主工程及跨端集成任务执行文档, 名字为“时间_简要需求描述.md” |
| 3rd/<组件名>/docs/ | 第三方/独立子项目专属文档目录（含各自的 `design/`、`spec/`、`usage/`、`task/`、`todo.md`、`changelog.md`），不放在根目录 `docs/` |
| subproject/<子项目名>/docs/ | 子工程专属文档目录（含各自的 `design/`、`spec/`、`usage/`、`task/`、`todo.md`、`changelog.md`），不放在根目录 `docs/` |

## 代码规范

1. 使用 `const/let`，不使用 `var`
2. 异步操作使用 `async/await`
3. 错误处理使用 `try-catch`
4. 避免全局变量污染
5. DOM 操作尽量批量处理
6. 注释要中文，要详细

## 工作区与分支

1. 默认直接在 `/mnt/AASC` 的 `master` 工作区开发和修改，不创建或切换到 worktree
2. 只有用户明确要求隔离开发、并行开发或指定使用 worktree 时，才创建 worktree
3. 合并功能分支后保留 `master` 上已有的用户改动，不得覆盖、重置或清理无关文件

## 注意事项

1. 修改代码前必须先将改动方案告知用户（涉及哪些文件、改什么、怎么改），等待用户确认后才能开始写代码
2. 每次对话完成后一定要更新 `todo.md` 和对应的 `design` 文档 以及 `spec` 文档 以及 `changelog.md` 文档
   - 例外：纯构建、发布或资源同步操作，且不包含代码、功能逻辑或配置规则变更时，只更新 `changelog.md`；不新增或更新 `design`、`spec`、`task`，也不修改 `todo.md`。
   - 例外：仅执行游戏每日、签到及领奖等日常操作时，执行结果记录在对应 `goal` 文件中，不更新 `docs/`、`todo.md` 或 `changelog.md`。`goal` 的执行记录只保留当前自然周（当地时区周一至周日），更新时移除更早的执行记录，但保留目标、操作流程和长期有效信息。修改目标流程、程序或配置规则时，按对应变更规则更新文档。
3. `todo.md` 只保留待处理、可选和进行中任务；功能完成后从 `todo.md` 删除，并将完成说明记录到 `changelog.md`，不得继续保留已完成条目
4. 更新代码前，先更新 `docs/spec/*.md` 中的伪代码描述，如果没有对应的文件，就创建一个
5. spec里面一定使用伪代码描述，和实际代码同步更新
6. 更多详细规则在 `docs/rules.md` 中
7. 开发一定要遵守 `AASC` 规则， 不要产生一大段if-else-else if 语句

## AASC 远端配置规则

1. 控制端可配置的服务端或显示端运行参数，优先复用现有 AASC/WebSocket 远端配置流程：控制端发送配置消息，服务端校验并通过 `config.set` 持久化，服务端广播权威配置，目标端在连接初始化时接收当前配置。
2. 同一配置不得同时新增独立的 HTTP 配置读取/保存接口；已有业务数据查询接口不因远端配置而改变职责。
3. 配置消息必须包含 `type`，服务端必须规范化输入并向控制端回传规范化后的权威值，避免多个控制端状态不一致。
4. 远端配置断线或消息未到达时，目标端必须使用明确的本地默认值；重连时由服务端补发当前配置。

## Offline APK 打包与发布规则

1. `build:apk:offline` 使用 `release/apkbuild/allserver` 打包完整 Offline APK；`build:apk:offline:min` 使用 `release/apkbuild/allserver-min` 打包 update-only min APK。`release/config`、`release/userconfig`、`release/task` 是打包输入种子，首次启动恢复预先定义的任务和 results，不在 `app.json` 额外硬编码 tasks。
2. Offline 发布产物需求统一记录在 `release/offline-release-status.json`：服务端/网页热更新代码修改时将 `servicePackage` 设为 `true`；Android 原生或 min APK 内资源修改时将 `minApk` 设为 `true`；生产依赖集合变化时将 `dependenciesPackage` 设为 `true`；受管任务代码或兼容声明变化时将 `taskCodePackage` 设为 `true`。只标记实际受影响的产物，不把“需要出包”解释为“当前已出包”。
3. Offline 发布资源分为完整 APK、min APK、代码包、生产依赖包和独立任务代码包。完整 APK 使用 `apk/aasc-display-offline-v<versionCode>.apk`，不写入服务更新 `manifest.json`；min APK 使用 `apk/aasc-display-offline-min-v<versionCode>.apk`；服务包使用 `code/code-v<version>.zip` 和 `dependencies/dependencies-v<version>.zip`；独立任务代码使用 `task-code/task-code-v<version>.zip`。
4. 发布顺序固定为：校验文件大小/SHA-256/签名与 profile → 上传版本化文件 → 原子替换服务 `manifest.json`（完整 APK 不替换清单）→ 验证 LAN/WAN → 精确清理旧版本。
5. 清理只允许删除当前发布根目录下、名称严格匹配数字版本的普通文件：`code-v*.zip`、`dependencies-v*.zip`、`task-code-v*.zip`（仅 task-code 目录）、`aasc-display-offline-min-v*.apk`、`aasc-display-offline-v*.apk`。服务清单引用的 code/dependencies/taskCode/min 必须保留；完整 APK 发布时保留本次 versionCode。禁止删除或跟随符号链接，禁止触碰 logs、models、config、task、results、非版本文件和临时文件。
6. 局域网 `/mnt/aasc-offline` 与外网 `as@120.79.245.103:~/a/aasc-offline` 独立执行发布和清理；远端命令必须显式使用 `/bin/sh -c`，不能依赖登录 shell。
7. 清理失败不回滚已经校验并切换的发布，必须报告可重试错误；不得用 `git clean`、递归删除工作区或手工删除未经过精确规则确认的资源。
8. 默认不把日志、模型、APK、ZIP、构建中间文件提交到 Git；只有用户明确要求提交发布资源时才提交，并先检查目标与大小。
9. 修改代码后，更新受影响的状态项并将代码与状态文件上传 Git。Offline APK/发布包只能在持有对应签名密钥的出包机上构建；出包机成功生成某项产物后，将对应状态项设回 `false` 并上传 Git，构建失败或产物未覆盖最新代码时保持 `true`。完整 APK 仍只有用户明确要求时才构建和发布。
10. Node Offline min 配套文件单独发布到外网 `/home/as/a/node-min/`（公网目录 `http://120.79.245.103/mnt/node-min/`），不得放入 `/mnt/aasc-offline/`。目录内使用 `allserver-min.js`、`aasc-display-noserver.apk`、`aasc-display-withserver.apk`；每次修改启动器或重新构建这两种 profile 的 APK 后，必须上传对应文件，并核对公网 HTTP 状态、大小和 SHA-256 与本地一致。这些文件不属于签名 `manifest.json` 的服务代码包。

## 变更日志记录格式

```
### 大模块

- ✅ [完成日期] 任务描述
  - 改动的文件名、资源命名规则和验证结果
- ✅ [修复日期] Bug 修复描述
```

## 对话注意事项

- 可以从 `docs/spec/*.md` 查看项目实现文档
- 一定要将变更记录到 `changelog.md` 中，以及 `spec` 文档
- 如果是新功能，一定要对应的 `design` 文档，记录功能需求描述，然后生成task文档
- 执行完成后从 `todo.md` 删除任务，并将完成内容、改动文件和验证结果记录到 `changelog.md`
- 然后更新自测模块的代码和文档，确保功能正常

## Task 文档规范
- 分析需求写入design文档，
- 根据design文档，更新spec文档
- 写入执行任务到task目录里，名字为“时间_简要需求描述.md” (包含任务描述、design需求、spec设计，受影响的功能模块和代码，自测用例，兼容性测试，性能测试，风险评估，预计工时)
- 不明确的需求，在task文档里记录下，等任务完成后再确认
- 根据task实现功能模块的代码
- 把任务从todo文档中移除，更新todo文档
- 更新design文档，描述已完成的功能模块
- 把任务记录到changelog.md

请优先检查 `package.json`，并尽量通过 `npm run` 中已有的 scripts 完成所有操作；只有没有对应 script 时才使用其他命令。

## 临时文件与构建产物管理

- AI 调试脚本、截图、日志、测试数据和分析输出统一放入 `tmp/ai/<任务名>-<随机后缀>/`。使用 mkdtemp 创建独立目录，配置子进程临时路径，禁止散落在根目录、源码、资源和发布目录。沿用已有正式构建输出路径和可复用缓存。
- 创建后立即登记 finally 或测试清理钩子。先停止后台任务、定时器和子进程，再清理本次临时文件，包括失败路径。中断后恢复任务时核对归属和占用，再清理本次残留。
- 仅清理本次创建的临时文件，不跟随符号链接，保留 Git 跟踪文件、用户数据、共享缓存、发布资源和其他任务文件。无需交付的测试包、音频和截图用后删除，长期结论记入文档。
- 结束前检查工作目录和 git status，核对忽略目录中有无本次残留。无法安全清理时报告路径及原因。
