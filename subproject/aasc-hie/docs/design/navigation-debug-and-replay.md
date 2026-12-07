# AASC 导航调试、回放与截图脱敏

借鉴 ok-script 的开发流程，把截图、识别依据、执行与复核结果绑定到同一次运行，让现场失败可以用固定画面重放。AASC 复用自己的导航包、状态校验和单步执行器。参考 [ok-script 开发界面](https://github.com/ok-oldking/ok-script/blob/master/docs/en/interface.md) 与 [MCP 运行记录和重载](https://github.com/ok-oldking/ok-script/blob/master/README_en.md#how-mcp-development-works)。

## 截图导出与固定帧回放

HIE 的 `scripts/nav-observe.js` 和 Agent 的 `game-nav-host.js`、`game-nav-cli.js` 使用统一的调试截图导出。导航包的 `screenshotExport` 按实际截图尺寸配置 UID 位置，识别先读原帧，导出副本用不透明黑框遮盖。已配置脱敏的场景遇到未标定分辨率、矩形越界或解码失败时，仅保存结构化诊断。终末地 Agent 附件使用同样规则。

指定 `--evidence-dir` 后，每次观察生成独立目录，保存可再次输入识别器的 `frame.png` 和同帧的 `observation.json`。JSON 记录截图尺寸、原帧与导出帧的 SHA-256、导航包版本、命中依据和判定原因。加上 `--debug-overlay` 可生成 `debug.svg`，在脱敏截图上显示模板范围、置信度和可用的 OCR 证据。

在仓库根目录运行下列命令。两种入口均接受 PNG 与 JPEG，Agent 入口使用终末地采集模式进行局部 OCR 和模板确认。

```sh
npm --prefix subproject/aasc-hie run nav-observe -- data/packages/cloud-endfield-daily.nav.md /tmp/current-frame.jpg --evidence-dir /tmp/aasc-replay --debug-overlay
node subproject/aasc-agent/src/game-nav-cli.js --endfield-collection --image /tmp/current-frame.jpg --evidence-dir /tmp/aasc-replay --debug-overlay
```

终末地 1280 × 800 的萤壳虫、中黯石、拾取回执及日常页均已验证输出黑框，且解码后其余像素逐点一致。两张正样本用脱敏截图回放仍得到原识别结果。其他分辨率需补标定。

## 后续顺序

1. 在 `src/runtime/navigation-runtime.js` 给现有单步执行入口补前后帧证据。日常流程先判断现有进度或是否已经领取，动作后依据新画面核验可拾取提示、到账回执、任务 5/5 或领奖勾选。发送输入和任务结果各有自己的状态。
2. 用已保存的正负样本验证候选导航包，复用 `nav-check` 与 `NavigationDataService` 修订校验，运行安全点切换通过验证的版本。失败保留对照证据与当前运行版本。
3. 将截图、回放、单步、查询状态与停止等已稳定入口接入统一开发工具，CLI 和 MCP 共用同一套约束。

详细验收见 [任务](../task/2026-12-07_AASC截图脱敏与导航调试.md)，数据流见 [伪代码](../spec/navigation-debug-and-replay.md)。
