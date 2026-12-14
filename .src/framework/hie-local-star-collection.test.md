#skill: ai-code-translation

# framework：局部采集自测

映射：`subproject/aasc-hie/test/execution/remote-desktop.test.js`、`test/recognition/local-collection-recognizer.test.js`、`test/computation/local-collection-navigator.test.js`、`test/runtime/infinity-nikki-star-collection.test.js`、`test/integration/nikki-star-cli.test.js`。

## 已有声明

- Vitest、现有包单步和图像解码测试

## 新增定义

- ReplayFrames { source, frameId, observedAt, scene, target, drops, treeCounts }
- FakeDesktop { messages, captures, released, connected }
- FakeInput { actions, failure, released }

## 操作流程

- 通过伪会话验证认证、二进制边界、串行请求、断线和60秒超时 // 不依赖真实凭据
- 通过受限命令与取消样例检查按键释放、SSH任务清理和无凭据输出 // 不断言整段脚本字符串
- 使用真实小区域素材和独立正负图像验证面板及 HUD 判断 // 素材自匹配只证明接线
- 对空树读数使用局部图像探针，正数仅请求指定区域 OCR // 确认不会全屏调用
- 输入目标偏移、碰撞、无运动、丢失和搜索预算样例，验证导航停止与方向修正 // 不固定完整动作顺序
- 回放40再12与空树分支，注入旧帧、无回应、异常和中断 // 验证不能假报完成
- 检查干跑零输入、CLI参数校验和旧命令兼容 // 执行必须显式开启
