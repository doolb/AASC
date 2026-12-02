# 折纸示例实时演算伪代码

已有声明：sheet、sessionFaces、unfoldLast、baseFaces/finishBase、petalFaces/finishPetal、createReverseModel/reverseFaces、flattenHeldFold、faceNormal/layerDisplacements/paperThickness、存档valid与副本保存。

新增定义：Recipe { version、初始纸参数、actions }；Action { type、title/body、duration、fold或state参数 }；Playback { position、playing、speed、clock、pending、disposed }；Frame { item、pose、index、progress }。

## 演算

```text
createReplay(recipe):
  initial ← sheet + 初始纸参数；配方厚度复用PAPER_THICKNESS=0.00106，对应100g/m²、20cm纸厚0.106mm
  cache ← Map(0 → initial)，最大6项，始终保留白纸
  endpoint(n):
    有缓存 → 直接读取只读端点
    否则取小于n的最近缓存，按序对副本执行动作
    普通折叠 → heldFold ← 动作参数；flattenHeldFold(keepAngle)
    内反折 → 从当前源调用createReverseModel；flattenHeldFold
    底形 → baseFold.amount ← 1；finishBase
    花瓣 → coupledFold.angle ← 180；finishPetal
    展开 → unfoldLast；翻面/竖起 → 更新姿态标记
    缓存结果，超额淘汰非白纸旧项
  prepare(index):
    source ← endpoint(index)；仅本步缓存准备结果
    内反折 → 从源与动作参数求reverseModel
    展开 → 记录上一普通折叠的起手源和参数
  sample(index, progress):
    检查索引及有限进度，限制在0到1
    终点 → endpoint(index+1)
    普通折叠/反折 → sessionFaces(source, 参数, angle × progress, 0)
    底形 → baseFaces(source, amount=progress)
    花瓣 → petalFaces(source, angle=180 × progress)
    展开 → sessionFaces(上一折起手源, angle × (1-progress), 0)
    翻面/竖起 → 连续旋转整体姿态，材料面不变
    检查有限坐标 → 返回新Frame；不修改source
  copyEndpoint(n) → 深复制已求出的端点，供存档接管
```

配方从原鼠标提交事务提取，去掉reverseModel内的源面；只把原成品放在测试基准，运行时不可读取。JSON存储将负零统一为零，对照时采用相同序列化语义，不放宽任何非零坐标精度。

## 显示与时钟

```text
页面入口 → 样式及app携带同一发布版本；importmap将全部本地模块URL映射到相同版本查询参数
  各模块及浏览器动态导入scene均命中同一URL，复用唯一场景
  已缓存的无版本旧播放器URL不参与当前依赖图
打开示例列表 → 隐藏首页，显示普通页面区域
打开详情 → 按需加载配方与播放器 → 请求序号仍有效才接入通用view画布
scene.mode(false) → 通用场景进入工作台视图
show(frame) → scene.show(临时桌面、当前纸、帧材料面、空选择、example工具、连续pose)
  使用工作台纸色纹理、纸厚、层间距、灯光及相机
  示例播放时相机距离设为7，预留底部控制区的固定取景空间，横屏沿用左侧取景
  连续pose覆盖整纸显示旋转，翻面与竖起保持连续
  临时纸形只供显示，工作台desk及存档保持原值
相机输入 → 只改相机；不求解/修改材料
标题/说明只在切步时更新，避免aria-live逐帧重复播报
播放 → requestAnimationFrame；时间差上限0.12秒 × 速度 / 本步时长
拖进度/目录/前后步 → 暂停，合并pending到下一帧，重算目标
暂停 → 停止时钟，仍允许观察
document隐藏 → 暂停；恢复不补算离开期间
求解失败 → 暂停并显示错误，不用模型替换失败帧
关闭/返回 → 取消播放帧、移除示例输入监听、清空指针；通用场景切回首页视图，点击事件完成后的独立任务恢复示例入口焦点
再次进入 → 复用view画布与新引擎，起点为白纸；重置播放按钮为暂停态对应的“播放”
```

## 接管与自测

```text
继续折：
  暂停 → 优先消费尚未绘制的pending进度 → copyEndpoint(当前动作+1)
  包装version=1作品 → app.valid校验
  创建新桌面id → 尝试写新存档列表
  失败 → 原存档及桌面保持不变，显示错误
  成功 → 停止播放器并隐藏示例界面；进入副本，成品摆放，其余操纸
自测：
  每步0/多个中间进度/1 → 有限坐标、共享材料、面积、面内边长与边界
  从白纸完成 → 与原实际成品faces/creases精确比较
  任意回跳 → 与顺序完成结果一致；cache不超过6项；配方不变
  旧缓存回归 → 无版本播放器请求模拟旧canvas接口，打开新版示例仍到白纸，旧接口请求数为0
  浏览器鼠标/触屏 → 播放暂停、相机、跳步、存档隔离、刷新、关闭重进
  不请求截图/成品JSON；SDDM :0记录实际硬件renderer、耗时和截图
```

## 第16步交叠定位伪代码（诊断，尚未修复）

```text
目标帧 ← 第14至17步各取0、0.1、0.25、0.5、0.75、0.9、1
帧材料面 ← createReplay.sample(索引, 进度)
显示层位移 ← layerDisplacements(材料面, 当前纸厚0.00106)
厚纸接触对 ← 按现有faceCollision逐对检查
内部相交对 ← 面边跨过另一面平面，交点严格位于另一面内部，排除边界接触
对比 ← 原始中面与加显示位移后的内部相交
第16步翻面 ← 所取7帧接触对为0
第15步50% ← 接触对38；原始中面内部相交0；显示中面内部相交14
用户确认 ← 第16步翻面过程中
折痕线距离 ← 半纸厚 + min(0.001, 纸厚 × 0.1)，使额外偏移小于层间净间隙
翻面侧视验收 ← 折痕线顶点不进入相邻层的厚纸面范围；保持整纸刚性旋转
第15步显示中面交叉 ← 继续作为独立分层问题处理
```
