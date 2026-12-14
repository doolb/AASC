# Android Offline APK 热更新与原生增量 APK 实现规格（伪代码）

## 任务代码同步设计入口（2026-10-15，源码已接入，待出包/真机验收）

```text
历史无任务指针兼容行为 := 服务包只携带 src 和 package 文件，任务目录代码保持原值
扩展 := task-code-package → 独立 task-code-vN.zip → 签名 taskCode 组件 → 独立版本目录 catalog → 原任务消息派发
任务代码包依赖 := requiredCodeVersion / maximumCodeVersion / taskCodeApiVersion，必需满足
候选选择顺序 := taskCode→code→dependencies，合并 taskCode 对 dependencies 的额外要求
任务依赖约束 := requiredDependencyVersion + requiredLockSha256，与服务锁定规则同时满足
不满足 := 兼容联合更新；无兼容组合则拒绝；回滚包含依赖版本/锁指纹/组身份
可变数据 := 原 tasksDir 的配置、参数、实例、results、日志和输入输出
首次迁移 := 支持新组件的 min 原生更新器 + 支持启动任务上下文的桥接服务
版本切换与回滚 := 扩展现有服务事务为 code/dependencies/taskCode 完整组合
```

完整伪代码见 [任务代码同步](task-code-sync.md)；该扩展源码已接入，待出包/真机验收，不作为当前服务包能力。

## Offline 热更旧版本目录回收（2026-10-13，已实现）

```text
启动Node进程后：
  pendingHealth=true 或存在可识别的过期code/dependencies目录 -> 启动本地健康监视
  本地HTTP健康检查成功且进程代次仍匹配：
    pendingHealth=true -> 先原子提交当前release为健康并清除previous回滚指针
    pendingHealth=false -> 沿用当前健康release
    读取active-release.json作为唯一活动版本依据
    精确扫描updates/code/code-v<数字>与updates/dependencies/dependencies-v<数字>
    保留活动codeVersion和dependencyVersion对应目录
    只删除目录名严格匹配且不是活动版本的普通目录
    任一目标自身或内部存在符号链接 -> 跳过该目录，不跟随、不删除链接
    保留updates其他子目录、普通文件、staging、APK、data-repair、模型、配置、任务和结果
    清理失败 -> 记录失败并保留剩余目录，后续健康启动再试
  健康失败/进程退出/代次变化：
    pendingHealth=true -> 原流程回滚，旧版本未提前删除
    pendingHealth=false -> 不清理
```

验证：新版本pending时旧版保留；健康提交后只保留活动code/dependencies；历史过期目录在下一次健康启动回收；健康失败和回滚保持旧目录；非法文件名、符号链接、APK/data-repair/模型/用户数据保留。预期跳过链接树不调用Android日志；实际删除异常单独记警告。实现文件：OfflineUpdateManager.kt、NodeServerService.kt；Android JVM回归：`./gradlew :app:testDebugUnitTest --no-daemon` 199项通过。min APK待出包后设备生效。

## aimodel可选镜像伪代码（2026-10-12，已实现）

```text
已有声明 := syncOfflineUpdate + resolveCliSyncRoots + runWatchMode + 共享syncModels
新增开关 := -aimodel或--aimodel → aimodel=true；默认false；不接受值或重复开关
父目录模式:
  原映射 := source/aasc-offline → local/aasc-offline；source/mmd → local/mmd
  aimodel=true → source/aimodel → local/aimodel
直接aasc-offline模式:
  原映射 := 直接源 → 服务更新目录；mmd不启用
  aimodel=true → 源同级aimodel → 服务更新目标同级aimodel
aimodel=false := 模型源/目标为空；无模型清单或文件请求；旧行为保持
单轮数据流:
  既有服务验签/同步/清理 → 既有MMD同步 → aimodel开关选中时调用syncModels
  syncModels(source, root=aimodel镜像目录, mirrorManifest=true) → 下载/复用报告
  report := 原服务结果 + MMD结果 + aimodel结果；回显模型源、目标、下载/复用与总字节
watch := 每轮沿用开关；完成当前轮后等待；失败记录后下一轮重试；无并发轮次
```

```text
镜像manifest:
  safeFile(root, manifest.json, allowManifest=true)只供镜像入口使用
  清单内模型路径规则保持原固定分类/两段路径；不能将manifest.json作为模型项
  模型全部成功 → 规范化模型清单字节 → 比较旧根manifest
  完全一致 → 复用，不改变旧manifest内容/mtime
  有差异 → 同目录独占临时文件 → 完整写入 → 再验路径无链接 → 原子替换
  任一模型失败 → 不更新旧根manifest，已完成其他资源保持，下轮复用已成功文件
  独立sync:ai-models := mirrorManifest默认false，继续恢复项目res/models
边界:
  aimodel镜像不进入Offline版本文件清理或服务RSA清单
  旧默认命令、传统直达源、单次失败退出码与watch间隔保持
验证 := 两种开关/拒绝重复和值 + 默认零aimodel请求 + 两种目录模式 + 镜像作为新下载源
       + manifest最后保存/复用 + 坏哈希/链接旧清单保持 + watch开启/关闭与失败重试
实现映射 := sync-offline-update.js解析短/长开关；sync-ai-models.js可选原子镜像根清单；ai-model-common.js仅给根manifest开放安全路径
自测入口 := npm run test:offline-sync → Offline更新测试 + AI模型同步测试
当前状态 := 已实现；定向33项通过；未改变Android/APK或服务更新清单
```

## Offline 待打包状态伪代码（2026-09-23）

```text
文件 release/offline-release-status.json:
    minApk = false
    servicePackage = false
    dependenciesPackage = false
    taskCodePackage = false
    voiceDisplayNodePackage = false

代码变更后:
    changedFiles = 当前改动文件
    impactedArtifacts = 空集合

    if changedFiles 包含服务端或网页热更新代码:
        impactedArtifacts 加入 servicePackage
    if changedFiles 包含 Android 原生代码或 min APK 内资源:
        impactedArtifacts 加入 minApk
    if 生产依赖集合或依赖锁指纹变化:
        impactedArtifacts 加入 dependenciesPackage
    if voice-display-node 程序或独立打包/发布契约变化:
        impactedArtifacts 加入 voiceDisplayNodePackage

    对每个 artifact in impactedArtifacts:
        status[artifact] = true
    将代码与 status 文件一并上传 Git

出包机生成产物(artifact):
    确认当前代码版本包含需要打包的最新改动
    确认出包机具备对应签名密钥
    若构建成功:
        status[artifact] = false
        将状态文件上传 Git
    否则:
        status[artifact] 保持 true
```

## 多内网热更源与外网资源同步伪代码（2026-09-23）

```text
OFFLINE_UPDATE_SOURCES:
    homeLan = http://192.168.1.39/mnt/aasc-offline/
    companyLan = http://10.221.70.87/mnt/aasc-offline/
    wan = http://c.aasc.us/mnt/aasc-offline/

Android.resolveUpdateSources:
    for source in [homeLan, companyLan, wan]:
        if source.host is domain:
            addresses = DNS(source.host)
            yield source with host replaced by each address
        else:
            yield source
    remove duplicate URLs while preserving order

Android.fetchManifest:
    for source in resolveUpdateSources():
        response = GET(source/manifest.json)
        if response is successful:
            verify RSA signature
            return manifest and source
    return no candidate

Android.downloadArtifact:
    candidates = [manifest source] + resolveUpdateSources()
    for source in distinct candidates:
        response = GET(source/component.relativeUrl)
        write response to temporary file
        verify byte count and SHA-256
        if valid:
            atomically materialize artifact
            return artifact
    return failure
```

```text
syncOfflineUpdate:
    sourceBase = --source-url or AASC_OFFLINE_SYNC_SOURCE
        or http://120.79.245.103/mnt/
    localParent = --local-root or AASC_OFFLINE_LOCAL_ROOT or /mnt
    if sourceBase path ends with /aasc-offline/:
        preserve legacy direct mode: offlineSource = sourceBase
        offlineLocalRoot = --local-root or /mnt/aasc-offline
        do not mirror sibling MMD directory
    else:
        offlineSource = sourceBase/aasc-offline/
        offlineLocalRoot = localParent/aasc-offline
        mmdSource = sourceBase/mmd/
        mmdLocalRoot = localParent/mmd
    skipSignatureVerification = --skip-signature-verification is present
    full APK is excluded unconditionally

    manifest = GET(offlineSource/manifest.json)
    if skipSignatureVerification is false:
        load configured public key
        verify manifest RSA signature
    else:
        do not load public key
        warn that manifest source authenticity is not verified
    validate manifest payload and signature envelope fields in both modes
    select components from manifest:
        code, dependencies, apkMin, dataRepair when present
        exclude apkFull and any component not in the allowlist
    validate manifest structure, component versions and safe relative paths
    componentPlan = []
    for component, index in selected components:
        targetPath = resolveSafePath(offlineLocalRoot, component.relativeUrl)
        existingState = inspectExistingArtifact(targetPath, component)
        if existingState == conflict:
            stop before downloading any component
        add component, index, targetPath and existingState to componentPlan
    totalSyncBytes = sum(component.size for component in componentPlan)
    completedSyncBytes = 0

    for component, index, targetPath, existingState in componentPlan:
        if existingState == same:
            mark component as reused without an HTTP request
            completedSyncBytes += component.size
            show [reused], filename and overall progress
            continue
        show component.relativeUrl and 0% file/overall download progress
        download to offlineLocalRoot/.sync-<id>/<relativeUrl>.part
        require ordinary file path and safe relativeUrl
        for each received data chunk:
            update file received bytes and overall completed bytes
            show filename, received/total bytes, file percent and overall percent
            if terminal is interactive:
                refresh current progress line at a throttled interval
            else:
                print progress at throttled percentage milestones
        require exact size and SHA-256 declared by manifest
        atomically install the size/hash-checked versioned file
        completedSyncBytes += component.size

    write manifest to offlineLocalRoot/manifest.json.tmp-<id>
    fsync and atomically rename manifest.json last
    remove only obsolete numeric code/dependencies/data-repair/min files
    never remove full APK, logs, models, config, task, results or non-version files

    if sibling MMD mirroring is enabled:
        recursively GET directory indexes under mmdSource
        accept only same-origin links within mmdSource; reject unsafe relative paths
        HEAD each regular file and require a valid Content-Length
        load local .offline-mmd-sync-state.json, rejecting symlinks/non-files
        for each remote file:
            target = resolveSafePath(mmdLocalRoot, relativePath)
            if ETag/Last-Modified and size match saved metadata
                and target is a regular file with matching size and saved SHA-256:
                    report [已复用], issue no file GET
                    continue
            stream GET into a unique temporary tree under mmdLocalRoot
            verify response metadata and exact Content-Length; calculate SHA-256
            atomically replace only this target file
            atomically persist its remote metadata and SHA-256 in sync state
        preserve local files absent from the remote directory index
        never follow symlinks or delete extra local files

parseCliArguments:
    accept bare --skip-signature-verification once
    reject a value supplied to --skip-signature-verification
    accept --source-url, --local-root and --public-key as value parameters
    accept bare --watch once
    accept --interval-minutes <positive safe integer> once when supplied
    if --watch is present and --interval-minutes is absent:
        set intervalMinutes = 10
    reject --interval-minutes without --watch
    in parent mode, --source-url and --local-root both name the shared /mnt parent

runCli:
    options = parseCliArguments(argv)
    if options.watch is false:
        execute one syncOfflineUpdate(options)
        return

    install SIGINT handler that marks watch as stopped
    while watch is not stopped:
        try:
            execute one syncOfflineUpdate(options) immediately
            print this round's success summary
        catch error:
            print this round's failure
            do not set process exitCode; continue watching
        if watch is stopped:
            break
        wait intervalMinutes after this round has fully completed
        if SIGINT occurs while waiting:
            cancel the wait and exit without starting another round
    if SIGINT occurs during a sync:
        allow that round to finish safely, then exit without another round
    remove SIGINT handler in finally

securityBoundary:
    without --skip-signature-verification, local RSA signature verification is required
    with --skip-signature-verification, component hashes only compare downloaded bytes
        with the untrusted manifest; they do not authenticate the source
    Android clients continue to verify the manifest signature before applying updates
```

```text
watch timing invariants:
    first sync begins immediately after CLI validation
    start no next sync until the current sync has resolved and intervalMinutes have elapsed
    a failed sync is a completed round; wait the same interval and continue
    no overlapping sync rounds are allowed
    without --watch, preserve existing one-shot behavior and exit-code semantics
```

```text
publishOfflineUpdate:
    artifactRoot = release/offline-update/output
    localRoot = --local-root or /mnt/aasc-offline
    remoteRoot = as@120.79.245.103:~/a/aasc-offline
    publish localRoot and remoteRoot as before
    LAN source list does not create additional upload targets
```

实现结果：`sync:offline-update` 已接入 `scripts/ops/sync-offline-update.js`。父目录模式默认源为公网 `/mnt/`、本地根为 `/mnt`；服务更新分别位于 `aasc-offline/`，MMD 资源递归同步至同级 `mmd/`。可由 `--source-url`、`--local-root` 或 `AASC_OFFLINE_LOCAL_ROOT` 覆盖；固定允许同步 code、dependencies、apkMin、dataRepair，忽略 full APK。默认加载公钥并验签；显式传入 `--skip-signature-verification` 时不加载公钥并输出来源未认证警告，其他清单及资源校验不变，Android 客户端仍验签。同步显示当前文件名、单文件字节/百分比和总字节/百分比；MMD 递归目录以 HEAD 元数据和本地 SHA-256 状态跳过重复下载，并逐文件原子替换，不清理本地额外文件。直接 `/aasc-offline/` 源默认只同步服务更新；另加 `-aimodel` 或 `--aimodel` 时才镜像同级模型。Node更新同步既有测试18/18、Android Offline JVM单测25/25及aimodel扩展测试33/33通过（对应日期时的结果）。

watch 实现结果：`--watch` 未指定 `--interval-minutes` 时默认 10 分钟；显式间隔仅接受可安全转换的正整数分钟。首轮立即执行，每轮结束后开始间隔等待，失败不终止循环，SIGINT 取消等待或在活动轮结束后安全退出。无 `--watch` 保持单次模式；watch 专项回归 8/8 通过。

> 2026-09-23 已重新构建并发布 `allserver-min` v34（`0.2.32-offline-min`），APK 大小 `89302814` bytes，SHA-256 为 `b8d79679859edcd1553eef187ecf4fb7739e1a190f30f23330ddfb7d95a591ea`；内网和外网清单、资源大小/SHA-256 及旧 min 版本精确清理校验通过，完整 APK 未构建。

> 2026-09-23 已发布服务代码 `code-v34`，大小 `15322127` bytes，SHA-256 为 `8e926ed1805dbf58a8947338f35c98d993aeff6dea27d2deecd1e06455bfff9b`；继续复用 `dependencies-v6`，内网和外网清单、代码包 ZIP、依赖指纹及旧 code 版本精确清理校验通过。

> 2026-09-21 修复 code-only 依赖来源选择：清单中的任意 `dependencyVersion` 都先匹配对应热更目录和 marker；旧流程缺 marker 时再校验依赖包自身 version、lockSha256 和 express 元数据，匹配成功写入 `legacyDependencies=false`，否则回退 `legacy-root`。启动已有旧 active release 时执行本地迁移。当前已发布 min APK v31（`0.2.29-offline-min`），未发布完整 APK。

> 真机验收补充：min APK v31 覆盖安装不会自动替换已有 active service code；旧设备仍可能显示 code v15，需在更新卡片中确认 code-only 更新。code v19 应用后，`/api/status.versions.dependencySource` 必须为 `active-release`，`codePath` 指向 `updates/code/code-v19`，`dependenciesPath` 和 `AASC_NODE_MODULES_DIR` 指向 `updates/dependencies/dependencies-v4/node_modules`。
> 内屏 display 0 控制端“服务器”页面验收同样必须显示 `active-release`，不能显示 `legacy-root`。

> 2026-09-21 已完成 code v19 与 Offline min APK v27 联合发布：code 包大小 `15179747` bytes、SHA-256 `64fd98c66b7b095e338128b93439da527afaa9a1605a8529f7d9630350050664`；min APK `0.2.25-offline-min` 大小 `89268938` bytes、SHA-256 `fda13933088589868028f5d43c6426ec6cc74ec77a22c66f03a77d9dd3f4ff1e`。继续复用 dependencies v4，清单已切换到 `code=19`、`dependencies=4`、`apkMin=27`；LAN/WAN 清单、签名、HTTP、远端 hash 和旧 min 精确清理均通过，未发布完整 APK。

> 2026-09-19 已发布声纹启动预热与注册等待修复的 full APK v17（`0.2.15-offline`），文件为
> `apk/aasc-display-offline-v17.apk`，大小 `995442031` bytes，SHA-256 为
> `355826ce69a6b35de08717263fd94672739492d640dd284bc24cdfb9017ea0e5`。profile 为
> `allserver`、`embeddedNode=true`、`updateOnly=false`，内置 embedding 和 segmentation 声纹模型；
> LAN/WAN 直连 IP HTTP 200、Content-Length、远端 hash、APK v2 签名均通过，服务 `manifest.json` 未替换。

> 2026-09-21 本次只发布增量资源：`code/code-v16.zip`（`15177617` bytes，SHA-256
> `bf64c71a3d4af7126ee7371cf9f5c82bf192148ab32ec1925ae6f9d8bdcd27a1`）和 Offline min APK v25
>（`0.2.23-offline-min`，`89269050` bytes，SHA-256
> `28c9cfe391079377ff49428d0126ea69f3c1c536b4a5616140fa3a213edf75dc`）。依赖沿用 v4，不重复上传；
> LAN/WAN 清单签名、HTTP 200/Content-Length、远端文件 hash、APK ZIP 完整性和 v2 签名均通过，
> 本次未构建完整 APK。默认发布策略为 code/min 增量发布，只有任务明确要求时才生成 full APK。

> 2026-09-19 变更服务更新交互：服务 code/dependencies 更新不再由 Node 启动流程静默下载；前台先读取并验签
> 服务清单，显示服务更新卡片，用户确认后由 `NodeServerService` 停止旧 Node、下载校验并原子切换 release，
> 随后重新启动 Node 并沿用候选版本健康检查和失败回滚。min APK 仍由独立卡片和系统安装确认流程处理。

> 2026-09-19 已正式发布服务更新前台确认能力：min APK v18（`0.2.16-offline-min`）大小 `89258826` bytes，
> SHA-256 `491b4e53a84755837b6a1efd7569d42f3d3771b6b4063271e68dd2523b4b22e1`；full APK v18
> （`0.2.16-offline`）大小 `995457930` bytes，SHA-256
> `b0ad329a0b0e3ac2080248e96ca9637abeab747a873efc6f65d61ddda81ebd4a`。正式清单为 `code=6`、
> `dependencies=3`、`apkMin=18`，full v18 不进入服务清单；LAN/WAN 清单字节、签名、HTTP Content-Length
> 和 APK v2 签名均通过。

> 2026-09-19 已正式发布对应的服务代码热更新 v6：`code/code-v6.zip`，大小 `14006751` bytes，SHA-256 为
> `8bca7a10f49888bccd426d449c7d4ccdf2d75c5c1f1fac796996b1e51eb3c9fa`。清单已原子切换到 code v6，
> `requiredDependencyVersion=3`，沿用 dependencies v3 和 apkMin v16；LAN/WAN 清单签名、字节一致、
> HTTP 200/Content-Length 和远端 hash 均通过。full APK 不写入热更新清单。

> 2026-09-19 已发布声纹和凭证导出修复：full v15（`0.2.13-offline`，`995440667` bytes，SHA-256 `346241708a4c2ec4eda24b0ff9c97a1bea80d3d819ec29c7cacab52f141808d9`）内置两个声纹模型；min v16（`0.2.14-offline-min`，`89248606` bytes，SHA-256 `b247b6667047fb6af867741c6f9468366542046ff455d3d710ab903166362c78`）为 update-only 原生修复。两包已同步 LAN/WAN 直连 IP，默认域名 `c.aasc.us` 仍返回 403。

> 2026-09-18 已正式发布完整 Offline APK v13（`0.2.11-offline`），文件为 `apk/aasc-display-offline-v13.apk`，大小 `957338670` bytes，SHA-256 为 `326d30feada394860925d2f11320bd4fb60b84cae1a710135303b89be203429c`。LAN/WAN 直连 IP HTTP 200、Content-Length 和远端 hash 校验通过；默认域名 `c.aasc.us` 返回 403，使用直连 IP 验收。v13 包含 Chat2API 账号凭证导入导出与 Android 外部网页恢复代码。

> 2026-09-18 已正式发布与 full v13 配套的 Offline min APK v14（`0.2.12-offline-min`）。由于 full v13 已占用 versionCode 13，min 热更新使用更高的 versionCode；APK 大小 `89245126` bytes，SHA-256 为 `062aee3158d5534c18b57bf8dcf28dccdffe9b27ebd33cbaa00b35fc0143382f`。LAN/WAN 直连 IP 的清单、签名、APK HTTP 200、Content-Length 和完整 hash 校验通过；SM-N9500 当前 v10 启动后显示 v14 手动下载提示。

> 2026-09-18 已发布 Chat2API 账户凭证按钮修复的服务代码 v5。`code/code-v5.zip` 大小 `14005201` bytes、SHA-256 为 `dae26685353195f23afb4828980b829bb30e5aef6822887233e927714576de9e`，沿用 dependencies v3（不触发依赖下载和 APK 安装）。SM-N9500 重启后 `active-release` 原子切换为 `code=5, dependencies=3`；设备加载的 `chat2api.js` 含“导出账号凭证”“导入账号凭证”，其 SHA-256 为 `9dd599441e8b45b319fff5ecd4832d9db4b4bff2dbd19b61aa3d963463e93e7f`。

> 追加验收：min v14 的 APK v2 签名和证书 SHA-256（`a57fd4c34c0c769246239a7d8c606b5edb62c215ecf9659448ea178eda3fb7df`）与清单、full v13 一致；SM-N9500 的 Android 应用内 `getPackageArchiveInfo` 仍在 `OfflineUpdateManager.kt:930` 报 signer 不匹配。full v13 通过 `adb install -r` 直接安装成功，作为当前外网整包更新路径。

> 本规格记录 Android 更新目标和伪代码；服务更新包/发布器、min build profile、Android 运行时更新及独立更新密钥接入已实现。full v2/min v3 APK、code/dependencies v3 已完成构建，2026-09-17 修复后的 min v4（versionCode 4、`0.2.2-offline-min`）已正式发布到 LAN/WAN。两站点 manifest 字节一致且签名有效，LAN HTTP 整包 hash、WAN 远端文件 hash、HTTP HEAD 和首段响应校验通过；min v4 的 APK SHA-256 为 `be31e437ca17488fab20eefd1874be2a1b40689cac59f667873e761dd17b1027`。full v2 APK 另已上传到外网 `apk/aasc-display-offline-v2.apk`，远端大小和完整 hash 与本地一致；真机 full v2 fresh install 后已成功应用 code/dependencies v3，`active-release.json` 的 `pendingHealth=false`，服务接口、默认模型和 Chat Completions 已通过。2026-09-17 重新生成的 min v3 携带 `libaasc_node.so` 并原位安装成功，配置、任务目录和 LLM 模型缓存保留；发布器已支持双站点精确清理旧 code/dependencies/min/full 版本。固定 ID/Chat2API 完成按钮对应的 min v6（versionCode 6、`0.2.4-offline-min`）已正式发布到 LAN/WAN，包含 Offline 任务索引迁移逻辑；APK SHA-256 为 `0f7af47dbba366758ebbe818994da37f39028bd8174ba6b3dfa8754f33366b68`，两站点 manifest 字节一致、签名有效、HTTP APK 返回 200 且 Content-Length 正确。当前实现已生成并正式发布 min v7（versionCode 7、`0.2.5-offline-min`），APK 大小 `89535999` bytes、SHA-256 为 `80501f7ea36a96377f8cddec3f238e0ec31b2d2bc30681d3f4b650c3ada324af`，LAN/WAN 清单和 APK HTTP 校验通过。SM-N9500 Android 9/API 28 真机已在 Display 2 `Desktop` 虚拟屏运行 v7，窗口为 1920×1018 app 区域、160 dpi，固定 `offline-display` 服务健康接口返回 200，UI 自动化可见浮动“控制端”按钮；因 Display 2 为 `touch NONE` 且无法通过 `screencap -d 2` 取图，本轮未宣称真实触控回归。现行校正以 `1280px@320dpi` 为 100%，Display 2 的 1920×1080@160dpi 目标比例为 75%；回滚、异常降级及 ASR/TTS 完整业务回归仍待验收。

> 2026-09-18 已将分辨率与 DPI 校正打包为 min v8（versionCode 8、`0.2.6-offline-min`），APK 大小 `89231402` bytes、SHA-256 为 `470c19c57ca528d84e87729ece45b74d48a3e2acdfbf124a16751a04786b0d2c`，并正式发布到 LAN/WAN。两站点 manifest、HTTP 200/Content-Length 和 WAN 远端 hash 校验通过；SM-N9500 Android 9/API 28 已安装 v8，在 Display 2 运行并确认 Qwen `readyDisplayIds=["offline-display"]`。Display 2 目标比例为 75%；手机 2309 长边、480 dpi 目标比例约 271%。因 `touch NONE` 和 Desktop 虚拟屏截图限制，本轮仍未宣称真实触控回归。

> 2026-09-18 新增右下角分辨率/DPI/缩放诊断浮层后，min v9（versionCode 9、`0.2.7-offline-min`）已构建、安装并正式发布到 LAN/WAN；UI 自动化读取到 `分辨率 1920×1018 | DPI 160 | 缩放 75%`。v9 大小 `89233662` bytes、SHA-256 为 `32181e75e3dbfe7b381bd0660f49778860ca62c4683bc69d7dbb3254eef549b7`，LAN `192.168.1.39` 和 WAN 直接 IP `120.79.245.103` 的 manifest、HTTP 200/Content-Length 和 WAN 远端 APK hash 已复核一致。默认域名 `c.aasc.us` 当前返回备案拦截 403，未作为本次验收入口。

> 2026-09-18 完整 Offline APK 的发布版本跟随当前 min 最新版本：读取 `allserver-min.versionCode` 作为 full 的 `versionCode`，full 版本名按当前版本生成；本次 versionCode 12 使用 `0.2.10-offline`，目标文件名为 `apk/aasc-display-offline-v12.apk`。若目标已有同版本但 SHA 不同的 full APK，必须先重新构建新版本，禁止覆盖既有版本。

> 2026-09-18 完整 Offline APK v12（`0.2.10-offline`）已与 min versionCode 12 对齐并正式发布，文件为 `apk/aasc-display-offline-v12.apk`。大小 `957319386` bytes、SHA-256 `b107d7963bf4dd18068404427e12f4edc72ff8253e8914e3d1909ca66e6c8183`；LAN/WAN 直连 IP HTTP、Content-Length、远端 hash、APK v2 签名和 ZIP 完整性校验通过。默认域名 `c.aasc.us` 返回 403，使用直连 IP 验收。

> 2026-09-18 控制端聊天设置 profile 协议保护已随服务 code v4 和 Offline min v12（`0.2.10-offline-min`）正式发布。code v4 大小 `13996510` bytes、SHA-256 `7ca5adf90be5738ee94b47e31534d574b411a1934e3b0d0db6702955b1247bd2`；min v12 大小 `89236426` bytes、SHA-256 `c4c20af9ab6b71c5e0e5dad1b4d3d2f1cdfce8cb7eaee91d6dde0ff1afdcf253`。清单包含本次发布更新日志，LAN/WAN 直连 IP 的清单和 APK HTTP 200、Content-Length、签名、APK v2 校验均通过；默认域名 `c.aasc.us` 返回 403，验收使用直连 IP。

> 2026-09-18 缩放曲线校正已完成：`WebViewScalePolicy` 将分辨率比例与 DPI 比例等权混合，
> `round((((长边 / 1280) + (densityDpi / 320)) / 2) × 100)`；min v10 本地包 SHA-256 为
> `713a0ecd53536afadf5115864e1ea28a90409717aa2bbd95655fbad155ce139e`，LAN/WAN manifest 字节一致（manifest SHA-256 `bc613aba55e41fced9b01d38cbfc83d0541c4eb5b8b61b4b0d6545dbd6134ac0`），Display 2 浮层显示 100%，已正式发布；默认域名 `c.aasc.us` 返回 403，使用直连 IP 验收。

## 清单与签名伪代码

```text
SignedManifest:
    payload.schemaVersion = 1
    payload.generatedAt = ISO-8601
    payload.components.code = {
        version, requiredDependencyVersion, requiredLockSha256,
        relativeUrl, size, sha256,
        source: { gitCommit, gitDirty }
    }
    payload.components.dependencies = {
        version, lockSha256, relativeUrl, size, sha256,
        source: { gitCommit, gitDirty }  # all 模式新生成时写入
    }
    payload.components.apkMin = optional {
        versionCode, versionName, packageName, signerSha256,
        modelCompatibilitySha256, relativeUrl, size, sha256,
        releaseNotes?, source: { gitCommit, gitDirty }
    }
    signature.algorithm = "SHA256withRSA"
    signature.value = Base64(sign(privateKey, canonicalJson(payload)))

canonicalJson(value):
    recursively sort object keys
    preserve array order and JSON scalar values
    encode UTF-8 without BOM or trailing newline

createOfflineMinApkArtifact(options):
    source = buildManifest.source
    releaseNotes = read options.releaseNotesFile as UTF-8 text when provided
    releaseNotes = trim(releaseNotes)
    require Unicode character count <= 4096
    如果 releaseNotes 非空：写入 payload.components.apkMin.releaseNotes
    如果 source 存在：写入 payload.components.apkMin.source

createOfflineUpdateArtifacts(options):
    source = readGitSourceMetadata(projectRoot)
    payload.components.code.source = source
    如果 mode == all:
        payload.components.dependencies.source = source
    对 source 元数据纳入完整 payload 执行签名
    对包含 releaseNotes 的 payload 重新签名并验证

OfflineUpdateManifest.parse:
    验证签名时保留并覆盖完整 payload，包括可选的 components.*.source
    解析已知更新字段；source 只作追溯，不参与更新决策
    apkMin.releaseNotes 为可选字符串
    如果存在：trim 后长度必须 <= 4096；缺少时返回 null

MainActivity.showMinApkUpdatePrompt:
    显示版本和下载大小
    如果 releaseNotes 非空：显示更新内容，最多 6 行并省略尾部
    否则隐藏更新内容区域
```

### 更新提示面板自动收起伪代码

```text
声明 OFFLINE_UPDATE_PANEL_COLLAPSE_DELAY_MS = 10000

过程 showOfflineUpdatePrompt(candidate)
  保存 candidate
  显示完整更新面板
  隐藏右侧收起入口
  重置收起定时器

过程 scheduleOfflineUpdatePanelCollapse()
  取消旧定时器
  如果更新已进入下载、校验、安装或失败操作状态
    返回
  十秒后如果用户没有操作
    隐藏完整面板
    显示右侧收起入口

过程 expandOfflineUpdatePanel()
  隐藏右侧收起入口
  显示完整面板
  重置收起定时器

过程 startOfflineUpdate()
  取消收起定时器
  保持完整面板显示
  进入现有下载/校验/安装流程

过程 updateCollapsedTabProgress(phase, completedBytes, totalBytes)
  statusColor = phase 对应的下载/校验/安装/成功/失败颜色
  如果 phase == downloading 且 totalBytes > 0
    level = clamp(completedBytes / totalBytes, 0, 1)
  否则如果 phase 属于 verifying/materializing/ready/installing/success/failed
    level = 1
  否则
    level = 0
  使用底色 + 左侧 ScaleDrawable(statusColor, level) 组成按钮背景
  收起入口可见时显示这个背景；展开面板不改变现有布局
```

## 2026-09-20 完整 Offline APK v22 构建验证伪代码

```text
读取 release/apkbuild/allserver/app.json
    versionCode = 22
    versionName = 0.2.20-offline
    serviceVersions = code 13, dependencies 4

运行 npm run build:apk:offline
    profile = allserver
    offline = true
    embeddedNode = true
    updateOnly = false
    生成 release/apkbuild/allserver/output/aasc-display-offline.apk

校验 build-manifest.json
    profile == allserver
    versionCode == 22
    updateOnly != true
    buildManifest.sha256 == sha256(APK)

校验 APK
    unzip -tq 通过
    assets/apk-profile.json.features 包含 display、asr、tts、llm、render-display
    assets/display-models/qwen3.5-0.8b-claude-opus-distilled-mnn 存在默认模型权重
    assets/server/res/models 存在 Offline ASR/TTS/声纹模型
    构建阶段不替换服务 manifest.json；发布阶段按 apk-full 规则上传版本化 full APK
    完整包不写入服务 manifest.json
```

## 2026-09-20 联合发布实现记录

```text
build allserver-min:
    versionCode = 21
    versionName = 0.2.19-offline-min
    verify APK build-manifest and ZIP integrity

build code-only:
    code.version = 12
    requiredDependencyVersion = 3
    requiredLockSha256 = dependencies.lockSha256
    include display chat source and UI resources
    do not generate dependencies archive

publish:
    publish code v12 with manifest retaining apkMin v20
    publish min v21 with manifest containing code v12 + dependencies v3 + apkMin v21
    verify signature, file size, SHA-256, HTTP Content-Length and remote hashes
    clean only versioned obsolete resources
```

执行结果：code v12 为 `15165248` bytes，SHA-256 为
`d4ba44a7ac644133c95f8a688687cc6ac6535e4ec28c1b4bd47ede2b789ee062`；min v21 为
`89262778` bytes，SHA-256 为 `0d85da66dee31bfe4fcc2f8326df30507288d5edaf3a6e08258fdf60ca45591d`。
LAN/WAN-IP 清单签名和三类资源大小校验通过，发布目录只保留当前 code/dependencies/min 版本及既有 full APK。

2026-09-18 实现验证：Node 离线 APK/发布参数回归 39/39 通过，Android `OfflineUpdateManifestTest` BUILD SUCCESSFUL；发布日志随 `apkMin` 一起签名，旧清单缺少字段时解析结果为 `null`。

```text
loadOfflineUpdateKeyPair(options):
    privatePath = options.privateKeyPath
        or AASC_OFFLINE_UPDATE_PRIVATE_KEY
        or ~/.config/aasc-user/offline-update-private.pem
    publicPath = options.publicKeyPath
        or AASC_OFFLINE_UPDATE_PUBLIC_KEY
        or ~/.config/aasc-user/offline-update-public.pem
    require both files are regular files and not symbolic links
    require private key permissions allow only current user to read
    parse both PEM files; require RSA keys and a matching public/private pair
    return privateKeyPem, publicKeyPem

prepareOfflineApk(profile):
    if profile.offline:
        keyPair = loadOfflineUpdateKeyPair()
        pass keyPair.publicKeyPem to Android Runtime asset staging
        never copy keyPair.privateKeyPem to APK assets or Runtime
```

依赖归档在 ZIP 前移除 npm 生成的每层 `node_modules/.bin` 工具软链接目录；其他依赖符号链接和特殊文件均拒绝。发布器先校验本地归档，代码-only 还要求目标已有 hash 匹配的依赖包；版本化归档先安装，清单最后用临时文件原子替换。HTTP 复验流式计算清单内组件的 SHA-256；完整 APK 使用远端 hash/HTTP HEAD 校验，不写入服务更新清单。远端清理脚本通过 `/bin/sh -c` 执行，清理参数使用固定字符集，避免 fish 登录 shell 改变参数含义。

## 服务更新构建伪代码

```text
buildOfflineUpdate(mode):
    require mode in {"code-only", "all"}
    codeSnapshot = copy full project/src excluding src/apps/android-display
    add project/package.json and package-lock.json to code snapshot
    codeVersion = configured monotonic release identifier
    lockSha256 = SHA256(package-lock.json)

    requestedMode = mode
    effectiveMode = mode

    if requestedMode == "code-only":
        deployedManifest = fetchAndVerifyCurrentManifest(LAN, then WAN)
        deployedDependencies = deployedManifest.payload.components.dependencies
        require deployedDependencies has a valid version and lockSha256
        if lockSha256 == deployedDependencies.lockSha256:
            dependencyVersion = deployedDependencies.version
            create code archive only; do not run npm ci; do not create dependencies archive
        else:
            effectiveMode = "all"
            dependencyVersion = configured dependency version
                or deployedDependencies.version + 1
            require dependencyVersion > deployedDependencies.version
            run npm ci --omit=dev --ignore-scripts in a clean Android package stage
            create code archive and dependencies archive
        nextManifest = deployedManifest.payload with code entry replaced

    if requestedMode == "all" or effectiveMode == "all":
        dependencyVersion = configured monotonic dependency identifier
        if automatic dependency upgrade and no explicit version:
            dependencyVersion = deployedDependencies.version + 1
        dependencyStage = npm ci --omit=dev --ignore-scripts in clean Android package stage
        validate Android production dependency package
        create code archive and dependencies archive
        nextManifest = latest signed manifest with code and dependencies entries replaced

    keyPair = loadOfflineUpdateKeyPair()
    sign nextManifest using keyPair.privateKeyPem
    verify signature using keyPair.publicKeyPem
    workDirectory = mkdtemp(os.tmpdir())
    for each staged code/dependencies archive:
        outputTemp = unique temporary file beside the final output path
        copy staged archive to outputTemp
        atomically rename outputTemp to the versioned final path
        on failure, remove outputTemp
    manifestTemp = unique temporary file beside the final manifest path
    write signed manifest to manifestTemp
    atomically rename manifestTemp to manifest path last
    on manifest write/rename failure, remove manifestTemp
    return requestedMode, effectiveMode, autoDependencyUpgrade,
        artifact paths, sizes and hashes
```

## APK profile 与 update-only Runtime 构建伪代码

```text
loadApkProfile(name):
    read release/apkbuild/<name>/app.json
    return profile.updateOnly, versionCode, versionName, features, models
    require allserver-min.updateOnly == true
    require allserver-min.models is empty

buildApk(profile):
    prepare Android MNN/JNI app libraries
    if profile.name == allserver:
        profile.versionCode = read allserver-min.versionCode
        require full versionCode does not overwrite a different published SHA-256
    if profile.updateOnly:
        do not prepare/copy Android server package into Runtime assets
        copy only REQUIRED_RUNTIME_LIBRARIES into runtime/arm64-v8a/lib
        copy libaasc_node.so into Android jniLibs so an in-place APK update
        keeps the Node launcher executable available after replacing nativeLibraryDir
        write runtime-manifest.updateOnly = true with exact file allowlist
        pass profile.versionCode/versionName to Gradle
    else:
        prepare the existing full server package and runtime assets
```

`code-only` uses the existing signed deployment manifest as the authoritative dependency baseline. If no valid deployed dependency entry is available or signing key is missing, stop before creating a publishable manifest. If lock fingerprints differ, automatically build a new dependencies component and use it with the code component.

## code-only 依赖目录修复伪代码

```text
resolveCodeOnlyDependency(root, dependencyVersion, dependencySha256, previousDependencyVersion, previousLegacy):
    candidate = root/updates/dependencies/dependencies-v<dependencyVersion>
    marker = candidate/.offline-update-verified.json

    如果 candidate/node_modules 是目录，且 marker.kind == dependencies，
       marker.version == dependencyVersion，marker.sha256 == dependencySha256:
        返回 { directory: candidate/node_modules, legacyDependencies: false }

    如果 previousLegacy == true 或 previousLegacy 缺失:
        返回 { directory: root/node_modules, legacyDependencies: true }

    fallbackVersion = previousDependencyVersion 或 dependencyVersion
    返回 {
        directory: root/updates/dependencies/dependencies-v<fallbackVersion>/node_modules,
        legacyDependencies: false
    }

应用 code-only release:
    codeDirectory = 安装并校验 code-v<codeVersion>
    dependency = resolveCodeOnlyDependency(...)
    要求 dependency.directory 为目录
    写入 active-release.json:
        codeVersion = 新代码版本
        dependencyVersion = 清单依赖版本
        legacyDependencies = dependency.legacyDependencies
    NodeServerService 启动时：
        legacyDependencies == false → 使用 updates/dependencies/dependencies-v<dependencyVersion>/node_modules
        legacyDependencies == true → 仅兼容使用 root/node_modules
```

## 发布伪代码

```text
CleanupPolicy:
    codePattern = code/code-v<digits>.zip
    dependencyPattern = dependencies/dependencies-v<digits>.zip
    minApkPattern = apk/aasc-display-offline-min-v<digits>.apk
    fullApkPattern = apk/aasc-display-offline-v<digits>.apk
    never match manifest.json, symlinks, directories, logs, models, config,
        tasks, results, temporary files or any other name

cleanupPublishedArtifacts(targetRoot, signedManifest, currentFullApk? ):
    keep code.relativeUrl from signedManifest
    keep dependencies.relativeUrl from signedManifest
    keep apkMin.relativeUrl when present
    if currentFullApk is provided: keep it
    full APK cleanup requires the current full APK path supplied by publishOfflineFullApk
    for each regular file directly below code/dependencies/apk:
        if exact CleanupPolicy pattern matches and file is not a keep path:
            unlink only that file
    do not follow or remove symlinks

cleanupRemotePublishedArtifacts(remoteRoot, signedManifest, currentFullApk?):
    execute the same exact-name and regular-file checks with /bin/sh -c
    if unlink fails: report a retryable cleanup error without changing manifest

aiOfflineExecutionRules:
    read repository CLAUDE.md and AGENTS.md before changing Offline packaging/publishing
    keep their Offline APK rules synchronized with this design and spec

publishOfflineUpdate(mode):
    verify every local artifact against signed manifest
    localRoot = /mnt/aasc-offline
    remoteRoot = as@120.79.245.103:~/a/aasc-offline
    for target in [localRoot, remoteRoot]:
        upload versioned code archive
        if mode == "all": upload versioned dependencies archive
        upload signed manifest to manifest.json.tmp-<publishId>
        atomically rename temporary manifest to manifest.json
        verify target manifest and component hashes
        cleanupPublishedArtifacts(target, manifest)

publishChat2ApiCredentialButtonsFix():
    require package-lock SHA-256 == published dependencies.lockSha256
    build code-only with codeVersion = 5 and requiredDependencyVersion = 3
    verify archive contains chat2apiExportAccounts and chat2apiImportAccounts
    publish code/code-v5.zip to LAN and WAN
    atomically replace manifest.json while preserving dependencies-v3 and apkMin-v14
    on Offline startup:
        verify signed manifest and code hash
        atomically switch active-release to code=5, dependencies=3

publishOfflineFullApk(apkPath, buildManifest):
    require buildManifest.profile == allserver and updateOnly != true
    read numeric versionCode from buildManifest
    targetRelativeUrl = apk/aasc-display-offline-v<versionCode>.apk
    validate apkPath as regular file and calculate size/SHA-256
    for target in [localRoot, remoteRoot]:
        upload targetRelativeUrl atomically without changing manifest.json
        verify remote/local file hash and HTTP HEAD content length
        cleanup exact fullApkPattern files except targetRelativeUrl

remoteCommand(host, posixScript):
    # 远端默认 shell 可能不是 POSIX shell（当前主机为 fish）
    execute ssh host /bin/sh -c shellQuote(posixScript)
    before the final rename, set the public manifest temporary file mode to 0644
    cleanup only exact old versioned artifacts after HTTP verification
    never overwrite the existing aasc-display-offline.apk symlink

publisherCli(argv):
    outputRoot = argv.outputDir or projectRoot/release/offline-update/output
    resolve outputRoot before validating local artifacts
    if mode == apk-full:
        invoke publishOfflineFullApk with --apk and --build-manifest
    else:
        invoke publishOfflineUpdate with outputRoot
```

The min APK publisher uploads a versioned APK to both targets, then replaces the signed manifest with an updated `apkMin` entry. A failed target remains on its prior signed manifest; a device still verifies every component before applying it.

## Android 清单读取与服务更新伪代码

```text
checkForServiceUpdate(root):
    if APK profile is not offline or is update-only:
        return NotApplicable
    manifest = fetch signed manifest from LAN with short timeout
    if LAN connection fails:
        manifest = fetch signed manifest from WAN with bounded timeout
    for configured source in priority order:
        if source host is a domain:
            resolvedIps = DNS lookup source host
            for resolvedIp in resolvedIps:
                requestUrl = replace source host with resolvedIp
                do not set or preserve the original Host header
                request manifest and relative components with requestUrl
        if all resolved IPs fail:
            continue to next configured source
    if neither source responds:
        return NoVisibleUpdate("offline")
    verify RSA signature with public key embedded in APK
    validate schema, versions, safe relative URLs and bounded sizes

    installed = read active-release.json or legacyRuntimeVersion
    if code version and dependency version are already active:
        return NoVisibleUpdate("current")

    if dependency/code fingerprints are incompatible:
        return NoVisibleUpdate("needs-all-update")

    return VisibleServiceUpdate(plan, target versions, download bytes)

applyConfirmedServiceUpdate(root):
    require a previously displayed and user-confirmed service update
    stop the current Node process before changing active-release.json
    re-fetch and verify the signed manifest; re-plan to prevent stale decisions

    if only code differs:
        if installed dependency version != code.requiredDependencyVersion:
            return KeepInstalledRelease("needs-all-update")
        download only code archive to staging
    else:
        require code.requiredDependencyVersion == manifest.dependencies.version
        download code and dependencies archives to staging

    require availableBytes >= downloadBytes + extractionBytes + rollbackReserve
    verify exact byte count and SHA-256 for each archive
    extract only regular files; reject absolute paths, traversal, symlinks and special entries
    verify source entrypoint, package metadata and dependency lock fingerprint
    create versioned dependency directory when dependencies changed
    create versioned code/dependency-pair release and local node_modules link
    write active-release.json.tmp and fsync
    atomically rename it to active-release.json
    retain previous active release until candidate passes startup health check
    on failure, restore prior active-release.json and start previous release
    on success, retain active and rollback release; prune only older unreferenced update dirs
    restart Node and report applied/failed status to the foreground Activity

normalizeZipEntryName(entryName):
    validate the raw safe ZIP path
    return entryName without one trailing "/"

isAllowedComponentEntry(component, normalizedEntryName):
    code allows the normalized root directory "src", package metadata,
    and paths below src except src/apps/android-display
    dependencies allows the normalized root directory "node_modules",
    dependency-manifest.json, and paths below node_modules
    reject every other normalized entry
```

```text
planServiceUpdate(installed, signedManifest):
    if target code/dependency versions are older than installed:
        return CURRENT  # never downgrade
    if target dependency version and lock hash equal installed:
        if target code version is newer: return CODE_ONLY
        if versions and lock hash are identical: return CURRENT
        return NEEDS_ALL
    if target dependency version and target code version are both newer:
        return ALL  # one active pointer switches both versions
    return NEEDS_ALL  # dependency-only or incompatible lock fingerprint is forbidden
```

```text
NodeServerService.startNodeProcess:
    root = NodeRuntimeInstaller.ensureInstalled()
    updateOnlyMode = OfflineUpdateManager.isUpdateOnlyApk()
    if updateOnlyMode:
        require root/.full-offline-installed marker
        NodeRuntimeInstaller.applyAllowlistedNativeRuntimeUpdateOnly()
    else:
        NodeRuntimeInstaller.ensureInstalled preserves root/updates as mutable update data
        if active-release.json has pendingHealth:
            OfflineUpdateManager.rollbackPendingRelease(root)
        do not download service packages during Node startup

    release = read active-release.json
    if release is valid:
        entrypoint = root/updates/code/code-v<release.codeVersion>/src/apps/server/boot/server-launcher.js
        if release.legacyDependencies:
            nodeModules = root/node_modules
        else:
            nodeModules = root/updates/dependencies/dependencies-v<release.dependencyVersion>/node_modules
    else:
        entrypoint = root/src/apps/server/boot/server-launcher.js
        nodeModules = root/node_modules
    ProcessBuilder(nodeBinary, entrypoint, "--no-tui")
        .directory(root)
        .environment["NODE_PATH"] = nodeModules
        .environment["AASC_NODE_MODULES_DIR"] = nodeModules
        .environment["AASC_PROJECT_ROOT"] = root
        .start()
```

## APK 更新與模型保留伪代码

```text
offerMinApkUpdate(manifest, currentPackageInfo):
    require manifest.apkMin.versionCode > currentPackageInfo.versionCode
    require signed manifest contains current bundled-model compatibility fingerprint
    download APK to app cache; verify size and SHA-256
    require APK package id == com.aasc.display.offline
    require APK signer certificate == current installed signer
    require APK bundled model ID/revision == current offline profile model ID/revision
    for each bundled LLM model required by current offline profile:
        MnnLlmModelManager.ensureBundledModelFromAssets(modelId)
        require files/models/llm/bundled/modelId passes size/SHA-256 checks
    require sufficient free space for install and rollback reserve
    retain verified artifact metadata with the cached APK
    if Android disallows installs from this source:
        ask the user before opening this app's install permission settings
        after returning, reuse verified metadata; do not require another network request
    launch Android PackageInstaller with user confirmation

validateMinApkArchive(apkFile, metadata):
    parse APK package info with Android PackageManager
    compare package, versionCode, versionName and certificate SHA-256
    if certificate digest differs:
        reject update and report signer mismatch
    # full v14/API 28 now reaches the merged signer set for min v15.

readArchivePackageInfos(apkFile):
    request GET_SIGNING_CERTIFICATES | GET_SIGNATURES on Android P+
    request GET_SIGNATURES separately on Android P+ as an API 28 compatibility fallback
    return all non-null package records for the same archive

signerSha256Digests(packageInfo):
    collect SigningInfo.apkContentsSigners when available
    collect SigningInfo.signingCertificateHistory when available
    collect PackageInfo.signatures when available (including the legacy fallback)
    hash each certificate byte array with SHA-256 and normalize to lowercase hex

validateMinApkArchive(apkFile, metadata):
    packageInfos = readArchivePackageInfos(apkFile)
    require packageInfos is not empty
    compare package, versionCode and versionName from the first archive record
    merge signerSha256Digests(packageInfo) from every archive record
    require metadata.signerSha256 is in merged archive signers
    require metadata.signerSha256 is in installed package signers

showMinApkUpdatePrompt(metadata):
    render floating card with versionName, versionCode and artifact.size
    card actions = ["下载更新", "稍后"]
    do not create APK .part file before "下载更新"

onDownloadUpdateClicked():
    set card phase = "downloading", progress = 0
    OfflineUpdateManager.checkAndPrepareMinApkUpdate(root, onProgress)
    onProgress(phase, completedBytes, totalBytes):
        post to MainActivity main thread
        update floating progress bar and received/total text
    after SHA-256 and APK metadata checks:
        set phase = "installing"
        submit PackageInstaller session
    on STATUS_PENDING_USER_ACTION:
        let Android system display its confirmation page
    on STATUS_SUCCESS:
        show "更新完成" and dismiss card after a short delay
    on failure:
        show error and "重试", retain current APK and service data

runtimeInstallProgress:
    phase = "reading_manifest"
    phase = "runtime_libraries" with copiedBytes / phaseTotalBytes
    phase = "server_source" with copiedBytes / phaseTotalBytes
    phase = "node_dependencies" with copiedBytes / phaseTotalBytes
    phase = "config_and_metadata" with copiedBytes / phaseTotalBytes
    phase = "starting_node"
    if installed Runtime is reusable:
        report phase = "reused" and progress = 100

NodeServerService.sendStatus(status, detail, phase?, completedBytes?, totalBytes?):
    broadcast only to this package
    MainActivity renders phase/detail on the existing startup panel
    never report a completed phase before its files are durable

MainActivity.handleBackNavigation():
    if controlWebView is visible:
        hide controlWebView
        restore controlToggleButton visibility and "控制端" label
        return

NodeServerService.applyConfirmedServiceUpdate:
    receive an explicit in-app command from MainActivity
    stop current Node process
    call applyConfirmedServiceUpdate(root) on the service executor
    broadcast update progress, success or failure
    restart Node after success or failure so the old release remains usable on failure

MainActivity.onNodeStatus(STARTING):
    once per Activity process, run service manifest check and min APK check off the UI thread
    if a service update is available, show service code/dependencies versions and download size
    if a min APK update is available, show the existing APK update card
    service update and min APK candidates share one card; service update has priority
    return to UI thread with result
    if update is ready: request unknown-source approval or submit PackageInstaller session
    system install receiver launches STATUS_PENDING_USER_ACTION intent
    never install APK silently or on fresh update-only app data

MainActivity.confirmServiceUpdate:
    send explicit apply command to NodeServerService
    display download, verification and release-switch progress
    keep the card retryable on failure

MainActivity.onResume:
    if full Offline data directory exists and no check ran in this Activity process:
        rerun the signed service and min APK checks
    process a prepared update only while Activity is foreground-visible

MainActivity.onCreate:
    if APK profile updateOnly and no .full-offline-installed marker:
        show "请先安装完整 Offline APK"
        do not start NodeServerService

NodeRuntimeInstaller.applyAllowlistedNativeRuntimeUpdateOnly:
    read update-only runtime manifest
    require profile updateOnly == true
    require every destination starts with aasc-server/runtime/arm64-v8a/lib/
    stage and verify allowlisted .so files
    replace only staged native runtime library files
    preserve src, node_modules, config, home, logs, res/models,
        tasks, uploads, Android ASR/TTS assets and files/models/llm/bundled
    never run full Runtime root replacement from min APK
```

## Offline 声纹模型和凭证导出

### 声纹模型路径伪代码

```text
NativeBridge 创建 VoiceprintModelManager
    如果 offlineMode
        modelDirectory = files/aasc-server/res/models/voiceprint
    否则
        modelDirectory = files/models/voiceprint

voiceprintConfigure(config)
    校验 threshold、multiMode、speakerCount
    manager.ensureModel(serverOrigin, multiSpeaker)
    如果是 Offline 内置目录
        检查 embedding 文件大于 5 MiB
        按需检查 segmentation 文件大于 500 KiB
        两个文件有效时回调 ready
        任一文件缺失时回调 error，不发起网络下载
    否则
        按原有接口下载 embedding/segmentation
    ready 回调中加载 VoiceprintEngine
    注册请求通过 voiceprintExtract 使用已加载引擎返回 embedding
```

full Offline profile 必须选择 `voiceprint` 模型目录，Runtime 清单负责校验和解压；min profile 不携带模型，
依赖已安装 full 包提供的 `aasc-server/res/models/voiceprint`。

### Chat2API 导出伪代码

```text
控制端请求 /api/chat2api/export 或 /api/chat2api/accounts/export
    读取 response blob 和既有时间戳文件名
    如果存在 NativeControl.saveDownloadFile
        blob 转 base64
        调用原生桥写入系统 Download 目录
        Android 10+ 使用 MediaStore Downloads 并结束 pending 状态
        Android 9 使用公共 Download 目录
        原生返回失败时提示错误，不静默丢失文件
    否则
        使用浏览器 <a download> 回退
```

原生保存接口只接受单文件名、JSON MIME 类型和有限大小的 base64 数据，拒绝路径分隔符、控制字符和超大
输入；不记录凭证正文。

## 测试伪代码

```text
Node package tests:
    code-only output has full src and no node_modules/dependencies archive
    code-only with matching lock fingerprint keeps dependencies entry and produces no dependency archive
    code-only with changed lock fingerprint automatically produces a new dependency archive and all manifest entries
    code-only without a valid dependency baseline still fails before producing artifacts
    all output contains code and Android production dependencies with matching lock hash
    manifest signature fails after any signed field changes
    publish writes packages before manifest, cleans only stale exact versioned files,
        and leaves unrelated files/symlinks unchanged
    code/dependencies/min cleanup keeps the manifest-referenced versions on LAN and WAN
    full APK publish keeps the selected version and removes only older full APK versions
    cleanup failure preserves the verified manifest and reports a retryable error

Android JVM tests:
    LAN success, LAN timeout to WAN fallback, both unavailable -> current release
    invalid signature/hash/path/size -> no active pointer change
    code-only dependency mismatch -> no dependency download and old release remains
    all update -> code/dependencies pair changes in one pointer rename
    insufficient storage or failed extraction -> old release remains
    min update-only mode preserves user data and refuses fresh installation
    APK applicationId, signer and versionCode checks gate PackageInstaller
    Node and Kotlin calculate model compatibility using the same code-point ordering
    model assets are materialized and hash-checked before APK installation
    min APK omits model assets/manifest but reuses a verified same-revision cache

Build/device checks:
    build allserver full with the current allserver-min versionCode, then verify the full APK target name
    confirm equal package ID and signing-certificate digest
    install full over v1 without uninstall; update to min in place
    verify /api/status, /v1/models, chat, ASR/TTS and display UI
    compare configuration, tasks/results, logs, ASR/TTS files and LLM cache before/after
```

## Native错误与健康确认伪代码（2026-10-13，已实现，API28设备复测通过）

```text
每次启动 := 创建diagnostics与独立代次/一次性健康处理标识；stderr/错误行形成有界脱敏摘要
进程退出 := 等待stdout/stderr读取线程 → 摘要+退出码 → pending候选回滚 → 失败状态+保留版本
本地健康 := GET/api/status成功 → status=ok → versions.code与活动版本一致 → canonical codePath与实际目标一致
健康成功 := 标记候选healthy → READY → 若存在待确认更新，发送APPLIED并清除待确认状态
健康失败/超时 := 同代次且未处理 → rollback → FAILED和UPDATE_FAILED → 停止候选；旧事件不能覆盖新进程
UI失败 := 保存startupError/updateError → 显示原因与重试入口 → 自动重试/网页等待保留原错误
UI健康 := 清除startupError并刷新错误网页；APPLIED清除updateError并刷新控制页
UI更新错误 := 取消自动折叠；Activity保存/恢复错误；用户新尝试或成功后清除对应错误
```

映射：NodeStartupDiagnostics、OfflineFailureState、NodeServerService与MainActivity。默认健康时限仍为120秒，未增加配置接口。

补齐检查阶段伪代码：

```text
检查结果 := status + failed明确标志；无更高版本failed=false；缺公钥/版本不兼容/拒绝候选/异常failed=true
清单获取 := LAN失败继续WAN；最终网络失败抛出包含原因的异常；所有源404保持无更新
检查完成 := failed时显示原生更新失败卡片；服务与min APK检查统一执行，不依赖中文关键词
网页重试耗尽 := 已有startupError则保持原始原因，否则显示等待超时
```

```text
设备验收 := SM-N9500/API28 full38 → min39 → code71健康提交 → min40
UI验收 := 真实启动Error与失败候选同时可见；健康恢复清除错误并刷新；服务器页v71
运行验收 := /api/status status=ok，APK0.2.38、codev71、canonical codePath/code-v71；重启保持版本
发布验收 := code71与min39 LAN/WAN文件/签名/HTTP大小SHA256通过；min40最终发布验证另记changelog
```

## 平台依赖组合伪代码（2026-10-14）

```text
Manifest.dependencies.groups 存在 → 四组键/路径/target + SHA(canonical(groups)) + 总大小校验
androidLayers := common+android；nodeMajor26、ARM64/Bionic、ABI147或NAPI<=10
下载预算 := 所选两组大小，缓存复用前验证元数据与node_modules路径/内容SHA
未缓存组 → 下载与压缩包SHA校验 → 受限ZIP → 内容SHA校验 → 原子写组缓存
组装 → common与android普通文件排他复制 → 冲突拒绝 → dependency-manifest版本/lock
真实生产包版本与代码锁一致 → 安装原有dependencies-vN目录 → 原有pending指针/本机健康/回滚
min首装与热更新 → 同一prepare函数；legacy单依赖包 → 原有读法
用户配置/results/models/logs与APK JNI → 保持原职责
```


## 2026-12-14：修复多机型更新进度提示卡死（5 项加固）

```pseudo
// 1. MainActivity: min APK 系统安装确认页取消/无广播兜底
state awaitingMinApkSystemInstall = false
runnable minApkInstallRecoveryRunnable:
    if awaitingMinApkSystemInstall and activityResumed and !isFinishing and !isDestroyed:
        awaitingMinApkSystemInstall = false
        minApkDownloadStarted = false
        showOfflineUpdatePanel()
        offlineUpdateProgress.visibility = GONE
        offlineUpdateMessage.text = "未完成系统安装确认，可点击重新安装或稍后重试"
        offlineUpdateDownload.text = "重新安装"
        offlineUpdateDownload.visibility = VISIBLE; offlineUpdateDownload.isEnabled = true
        offlineUpdateLater.visibility = VISIBLE

on submitPreparedMinApkUpdate / STATUS_PENDING_USER_ACTION:
    awaitingMinApkSystemInstall = true
on STATUS_SUCCESS / install failure:
    awaitingMinApkSystemInstall = false
    mainHandler.removeCallbacks(minApkInstallRecoveryRunnable)
on onResume():
    consumeMinInstallStatus()
    if awaitingMinApkSystemInstall:
        mainHandler.removeCallbacks(minApkInstallRecoveryRunnable)
        mainHandler.postDelayed(minApkInstallRecoveryRunnable, 1500ms)

// 2. controller.js + NodeServerService + MainActivity: 服务更新全分支终态广播与异常复位
function controller.apply(payload, request, fresh):
    try:
        source = ...
        plan = releases.plan(source, fresh)
        if plan.plan == 'CURRENT':
            if !fresh: send({ type: 'service.result', payload: { status: 'service_update_applied', detail: '服务已是当前版本' } })
            return { applied: false, status: '服务已是当前版本' }
        ...
    catch error:
        if !fresh and !emittedServiceResult:
            send({ type: 'service.result', payload: { status: 'service_update_failed', detail: error.message } })
        throw error

// NodeServerService.kt
if update:
    result = OfflineLauncherClient.objectCall("service.apply", timeoutSeconds = 600)
    if !result.optBoolean("applied") and !result.optBoolean("handingOff"):
        sendStatus(STATUS_SERVICE_UPDATE_APPLIED, result.optString("status", "服务已是当前版本"))
if !serviceUpdateApplying.compareAndSet(false, true):
    startupStatus.replayUpdate(::broadcastStatus) // 重复请求时重放当前进度而非静默丢弃
    return

// MainActivity.kt on STATUS_FAILED:
if serviceUpdateStarted:
    handleServiceUpdateFailed(failure)

// 3. OfflineUpdateManager.extractZipArchive: 节流进度回调（每 200ms 或完成时触发）
function extractZipArchive(archive, destination, onEntryProgress = null):
    totalEntries = inspection.entryNames.size
    extractedEntries = 0; lastNotifyMs = 0
    for each entry in zipFile:
        ... extract ...
        extractedEntries++
        if onEntryProgress != null and (nowMs - lastNotifyMs >= 200ms or extractedEntries == totalEntries):
            lastNotifyMs = nowMs
            onEntryProgress(extractedEntries, totalEntries, actualExpandedBytes)

// 4. OfflineUpdateManager.resolveUpdateBaseUrl: 4 秒 DNS 解析超时保护
function resolveHostWithTimeout(host, timeoutMs = CONNECT_TIMEOUT_MS):
    future = dnsExecutor.submit { InetAddress.getAllByName(host).toList() }
    try: return future.get(timeoutMs, MILLISECONDS)
    catch TimeoutException: future.cancel(true); throw IOException("DNS 解析超时")

// 5. MainActivity.updateCollapsedUpdateTab: 使用 ClipDrawable 替代 ScaleDrawable 避免部分 Android 8/9 ROM 不刷新
var lastCollapsedTabPhase = null; var lastCollapsedTabLevel = -1
if phase == lastCollapsedTabPhase and level == lastCollapsedTabLevel: return
scaledProgress = ClipDrawable(progress, Gravity.START, ClipDrawable.HORIZONTAL).apply { setLevel(level) }
offlineUpdateCollapsedTab.background = LayerDrawable(arrayOf(background, scaledProgress))
offlineUpdateCollapsedTab.invalidate()
```
