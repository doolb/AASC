# 工程目录结构实现文档（伪代码）

```text
判断构建日志是否纳入版本控制(path):
    若 path 是根目录 build/ 下的 .log 文件 → 忽略未跟踪文件，不删除本地文件
    其他路径 → 继续应用已有忽略规则
```

## 1. 目录职责定义伪代码

```text
ROOT_RULES = {
  "3rd": "third_party_and_sub_displays",
  "config": "json_configs",
  "docs": "design_spec_task",
  "skills": "skill_configs",
  "res": "runtime_resources",
  "src": "layered_source_code_with_aasc_autobrain_scripts_ui"
}
```

## 2. 结构同步流程伪代码

```text
function SyncProjectStructureDocs():
    currentLayout = ScanRootDirectories(projectRoot)
    canonicalLayout = BuildCanonicalLayout(ROOT_RULES)

    if currentLayout changed:
        UpdateReadmeProjectTree(canonicalLayout)
        EnsureDesignIndexContains("project-structure")
        EnsureSpecIndexContains("project-structure")
        AppendChangelog("工程目录结构整理")
```

## 3. 文件归位校验伪代码

```text
function ValidateNewFilePlacement(filePath):
    if filePath is runtimeResource:
        assert filePath under res/

    if filePath is businessCode:
        assert filePath under src/

    if filePath is doc:
        if filePath belongs solely to 3rd/<name>:
            assert filePath under 3rd/<name>/docs/
        else if filePath belongs solely to subproject/<name>:
            assert filePath under subproject/<name>/docs/
        else:
            assert filePath under docs/
```

## 4. 变更发布清单伪代码

```text
ReleaseChecklist = [
  "readme.md 项目结构块已更新",
  "package.json start/main 指向 src/apps/server/boot/server-app.js",
  "静态资源目录指向 src/apps/web-mediacenter/ui/public",
  "voice-display-node 配置路径指向 src/apps/voice-display-node/config.json",
  "根目录自测结果文件已归档到 docs/self-test-results/",
  "docs/design.md 索引已更新",
  "docs/spec.md 索引已更新",
  "docs/todo.md 检查日期已更新",
  "changelog.md 已记录目录整理"
]
```

## 5. 历史目录清理与资源归位伪代码

```text
function NormalizeRootDirectories():
    EnsureDirExists("res/uploads")
    EnsureDirExists("res/temp/asr")
    EnsureDirExists("res/temp/uploads")

    MoveAll("uploads/*", "res/uploads/")
    MoveAll("temp/asr/*", "res/temp/asr/")
    MoveAll("temp/uploads/*", "res/temp/uploads/")

    if Exists("models/sensevoice") and Exists("res/models/sensevoice"):
        AssertDirectoryEquivalent("models/sensevoice", "res/models/sensevoice")

    RemoveEmptyOrLegacyDir("uploads")
    RemoveEmptyOrLegacyDir("temp")
    RemoveEmptyOrLegacyDir("models")
    RemoveEmptyOrLegacyDir("routes")
    RemoveEmptyOrLegacyDir("viewbind")
    RemoveEmptyOrLegacyDir("voice-display")
    RemoveEmptyOrLegacyDir("voice-display-node")
```

## 6. 工具脚本路径规范伪代码

```text
function ResolveAsrStressSamplePath(fileArg):
    if fileArg exists:
        return AbsolutePath(fileArg)

    return "res/temp/asr/asr-stress-sample.wav"
```

## 7. 文档路径统一校验伪代码

```text
function ValidateDocPathExamples(docText):
    assert not contains(docText, "server.js") when refer to main server entry
    assert contains(docText, "src/apps/server/boot/server-app.js") for server entry examples
    assert not contains(docText, "voice-display-node/") as root path
    assert contains(docText, "src/apps/voice-display-node/") for sub-display examples
    assert not contains(docText, "core/viewbind") in active examples
    assert contains(docText, "src/core/viewbind") in active examples
```

## 2026-11-30 归档执行记录

```text
工作区清单 → 按源码/文档/已跟踪删除筛选
排除日志/模型/缓存/构建产物/本机状态 → 敏感模式、体积、文本格式校验
现有npm检查 → 记录Linux远程桌面2项与主机198项通过、动画60秒超时
显式暂存所选路径 → 检查暂存差异 → 本地提交；不推送、不出包
剩余排除项保留原位；测试失败登记所属子项目待办
```
