# 猪了个猪双关卡、环境对照与地图创作伪代码

## 已有声明
- 关卡来源 = web/pig-level/level-数字.json；游戏规则 = engine.createState、movePig、verifyPlan
- 三维组件 = environment、scenery、grass、models、particles；入口 = app；设置 = holo-ui

## 新增定义
```text
Campaign = { variant, original }
Level.intro = [{ key, title, text, subject, once }]
CustomLevel = { id: 0, title, columns, rows, pigs, ducks, cages, steps: [] }
Workshop = { draft, selected, tool, undoHistory, paused }
SharePayload = [标题, 列数, 行数, 动物紧凑数组, 鸭子坐标, 铁笼数组]
ShareFragment = map=1. + Base64URL(变长整数编码(LZW(UTF8(SharePayload))))
AnimalTuple = [类型序号, x, y, 长度, 方向序号, 宽度, 机关参数或零, 不规则占格或空]
IntroStorageKey = pig3d.intro. + Campaign + . + Level.intro.key
DebugEnvironment = { season, weather, cells: [早, 中, 晚, 夜], sharedCamera }
```

## 操作流程
```text
加载入口：
    URL 含 map → 限制编码长度、字典大小和展开字节数 → 解压 → 白名单字段还原 → 地图校验 → 自定义关卡
    普通入口 → 读取 URL 或本地 Campaign → 携带当前资源版本加载对应原版或新版 JSON（避免缓存不含 intro 的旧数据）→ verifyPlan → 游戏
    切换 Campaign → 保存当前关号 → 读取目标套关号 → 更新 URL 并加载
    分享地图之间仅 fragment 变化 → hashchange → 重新初始化页面，避免继续显示上一张地图

开场引导：
    Level.intro → 按 Campaign + key 查询已读状态 → 排队显示未读卡片
    subject 对应实际游戏模型 → 近景相机居中展示两格动物/机关，WebGL 不可用时保留图示
    弹窗打开 → 禁止棋盘输入及步骤快捷键、暂停炸弹计时
    主视图暂停时忽略全局 pointermove / pointerup；仅接收在主画布按下并登记的指针，避免编辑或调试窗口的抬手穿透到全息 UI
    点击确认 → 保存当前卡片已读 → 下一张 → 队列结束恢复游戏
    新类型动物和机关在各套首次出现的 JSON 写入介绍；第 2 关写入难度提升卡片

编辑地图：
    从当前关卡复制初始布局或恢复本地草稿；清空参考步骤与取证数据
    玩家选择工具和格子 → 生成候选布局 → 检查整数、边界、类型和占格 → 合法后保存撤销快照并替换草稿
    动物/鸭子占格互斥；铁笼可覆盖动物，铁笼之间不得重叠
    选择动物 → 调整朝向、长度、宽度、倒计时、解锁数和炸弹数；选择铁笼 → 调整覆盖矩形和解锁数
    保存草稿 → localStorage；试玩/分享 → 完整校验（至少一只动物）→ 紧凑编码 → LZW 压缩 → URL fragment
    分享显示实际链接长度；超出上限拒绝并说明；未验证有解时提示先试玩

环境对照：
    打开对照窗口 → 暂停主场景与计时 → 默认载入全动物/道具样板，可切换当前初始地图
    单 renderer + 四个 scissor viewport → 各自环境和相同地图，固定早/中/晚/夜，关闭时间自动推进
    四格共享同一相机姿态、时间戳和场景布局；拖动/旋转/缩放在四格同步
    顶部四季、晴阴雨变化 → 同时设置四格环境；鸭子与计时道具保持展示，不执行游戏规则
    关闭窗口 → 取消帧调度与监听、释放全部 GPU 资源 → 恢复主场景
```

## 边界与验证
- 地图尺寸 2～32 格，每类实体与形状大小有上限；拒绝重复 ID、非法方向、非整数、越界和冲突占格。
- 可点击动物与鸭子各最多 400，铁笼最多 64；小象不规则占格最多 64，铁笼占格最多 1024；标题最多 60 字符。解锁数 1～800、碰撞数 1～99、倒计时 1～3600 秒。
- 压缩格式 1 的类型序号依次为 普通猪、小象、弹簧、剪刀、绳索、计数锁、碰撞炸弹、计时炸弹；方向序号依次为 北、东、南、西。编码/解码固定使用同一顺序，后续不兼容调整必须更换版本号。
- LZW 初始字典 256 字节，最多 4096 项，码字使用七位变长整数；输入编码最多 12000 字符，UTF8 展开最多 65536 字节。超限、无效字典索引、截断码字、未知版本或地图结构不合法时终止。
- intro.key 用于去重，title/text 使用纯文本，subject 引用游戏模型类型或 difficulty，once 为真时仅确认后记为已读。生成器在原版与新版中分别按关号扫描首次类型；手动维护 JSON 后不得再次运行生成器覆盖定制内容。
- 分享格式版本固定为 1；压缩前不携带 steps、evidence、运行状态或 HTML；标题使用 textContent。
- 已存在关卡缺号保持不变，原版来自 08189fa9 的父版本；118 关两套一致。
- 自定义关卡不承诺可解；撤回和重开沿用现有引擎。
- 验证原版/新版全部关卡参考步骤，压缩往返/截断/超限、编辑撤销/试玩/分享、新机制弹窗及四格视角和季节天气。
