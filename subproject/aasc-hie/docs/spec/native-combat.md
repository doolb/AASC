# 纯 JS 原生战斗入口伪代码

## 配置与调用

~~~pseudocode
已有 createDailyRuntime、GoalOrchestrator、VisionPipeline、CombatRuntime、CombatExecutor、InputActionMapper
新增 loadNativeCombatProfile、createNativeCombatRuntime
日常配置 { id, gameId, platform, combatProfileId }
单场目标 { profileId, kind, constraints, signal, context }

createDailyRuntime
    复用已有的设备、视觉管线和上下文提供者
    对 Windows 远程桌面按需提供原生战斗工厂，创建日常运行时不开始战斗
    外部已注入的原生 CombatRuntime 优先，普通移动端日常不自动组装

GoalOrchestrator 执行 run_combat 或 run_dungeon_combat
    在可能输入之前拒绝过时的外部通道请求、浏览器及无战斗配置的日常
    真实执行核对当前上下文，父级只读向下传递
    若已有战斗在执行则报告忙，禁止并发发送动作
    以 combatProfileId 读取内置 JSON，核对配置标识、游戏和平台
    自动装配的终末地真实执行需要结算识别，缺少 OCR 时交还宿主
    在日常计划中合并计划和单步的取消信号，任一取消都应生效
    调用已有原生运行时，或按本次配置创建映射器、执行器和战斗循环
    传入只读状态、步数、时间限制、取消信号及本目标追踪
    将预览统一映射为 dry-run，返回本轮结果并解除占用
~~~

## 战斗循环

~~~pseudocode
CombatRuntime
    初始化本场时钟、敌人状态、技能优先级和前帧信息
    在总时限、观察帧数与动作次数范围内
        检查取消，读取不早于上次输入结束的帧
        帧异常、过期、序号回退或重复时停止，不复用上帧决策
        读取敌方血条、锁敌、主控、技力、技能及结算区域
        若取消或已超时则停止，不提交刚计算的动作
        如果出现结果
            本轮未入战或只有中性结算文字时返回 uncertain
            明确失败返回 failed，只有明确胜利返回 completed
        更新入战连续帧和脱战宽限
        缺少可信敌人证据时不输入，宽限用完返回 ended
        若尚未锁定且需要自动锁敌
            等待上次锁敌后 300 毫秒再尝试，期间继续观察新画面
            连续 3 次未能确认锁敌，返回 uncertain
        否则重置已确认锁敌的尝试次数，由配置的策略按技能证据决策
        只读仅记录计划，真实输入时检查限频并记录完成时间
        通过当次追踪保存可信场景，下一步必须读取新帧
    任意退出路径都结束本场，真实执行释放键鼠，只读不写设备
~~~
