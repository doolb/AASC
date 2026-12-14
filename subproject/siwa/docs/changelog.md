# SIWA 变更记录

### 工程迁移

- ✅ [2026-12-13] 将 SIWA 整体移动至 `/mnt/AASC/subproject/siwa`。本机旧目录保留为符号链接，现有预览服务继续可用。
  - 迁移后原有 57 个文件的 SHA-256 逐一匹配，随后更新 `goal/siwa.md` 中的工程路径。运行代码与资源保持原样。
  - 在新目录执行 `node --test tests/*.cjs`，36 项全部通过。主页面与角色工作台均返回 HTTP 200，响应内容与本地文件一致。

### 外网预览发布

- ✅ [2026-12-13] 将 `subproject/siwa/site/` 同步至外网独立目录 `/home/as/a/siwa/`（公网预览入口 `https://c.aasc.us/mnt/siwa/`，与 `mmd-ar`、`aasc-offline`、`node-min` 隔离）。
  - 公网全量校验 7/7 通过（HTTP 200、字节大小与 SHA-256 全部与本地一致）：`index.html`（`34,378` B，`998002330370`）、`rig.html`（`4,154` B）、`js/engine.js`（`587,153` B）、`js/game.js`（`369,708` B）、`js/dynamics.js`（`13,301` B）、`js/hosiery.js`（`14,642` B）、`js/pmx-data.js`（`5,841,904` B，`9eca86a4e925`）。

### 跨项目复用评估

- ✅ [2026-12-13] 完成 MMD-AR 源模块与 SIWA 双模式计划的对应分析。记录于 `docs/design/mmd-ar-reuse.md`、`docs/spec/mmd-ar-reuse.md` 和 `docs/todo.md`。
  - Rio 与 Miya 两份模型完成只读分组与未编辑物理段往返。源工程选测 57 项，45 通过、12 失败。未复制模型、未修改运行代码。
