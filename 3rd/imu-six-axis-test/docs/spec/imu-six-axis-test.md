# 六轴IMU共享3D测试网页实现规范（伪代码）

## 降噪冲量与死区失真修复（2026-10-31，已实现）

```text
已有声明 := native瞬时端点融合/预积分、fixedLag世界加速度及姿态、原始静稳/快停、显示死区、同源诊断
已复现 := 无噪声/旋转/偏置的0.3m往返在50Hz开启降噪后v=0.16421091m/s，原输入积分约0；单开硬死区1.33也残v=-0.09906234
现有缺口 := 各中心独立拟合/选窗后直接积分不能保证整段面积/一阶时间矩；运动硬死区截断真实加减速面积
新增定义草案 := ConservativeDenoise { 有界同源输入, 积分原函数, 固定支持时间, 孤立脉冲分量, 上一中心修正 }
数学原型 := 对分段线性a建立一次V/二次P/三次J，C(t)=窗口平均P-P(t)，D(t)=窗口平均V-V(t)
速度草案 := 相同输入区间冲量 + 当前D-前D；位置草案 := 当前v*dt+输入加权冲量+当前C-前C-前D*dt
平滑草案 := 固定源时间支持，默认半窗候选80ms且受lag约束；不用随中心变动的拟合权重直接改变冲量
保护草案 := 孤立真实短脉冲分量直通、其余平滑，逐分量保积分量；恒定偏置保留，不人为归原点
原生积分草案 := 使用硬截断前的世界加速度；显示值保留原阈值，integrationAcceleration另带实际积分信号，静止仍由原静稳/快停保持
低通/边界草案 := 以一致源区间模型处理滤波与积分；原始/延迟各持前值，保持/缺口/校准/来源变化清状态，长会话局部重基准
兼容草案 := 旧输入/模拟器死区语义保留，新增信号字段可选并白名单校验，复用WS，不增HTTP配置/APK字段
验收草案 := 原82项+24组合往返，单向/匀速/加速/偏置/噪声/脉冲/生命周期及真实浏览器；有物理参考再判手机精度
新增声明 := SourceFilter { previousTime, previousInput, previousFiltered }；IntervalSignal { start,end,input0,slope,filtered0,hz }；ConservativeDenoise { previousTime,previousC,previousD }
信号模型 := 瞬时输入在真实源区间内线性插值，区间输入在该区间内取当前a；低通F满足F'=2πHz*(a-F)，Hz=0直接取a
区间求积 := 对线性输入+指数响应同时解析计算端点F及一次I/二次M/三次N原函数；小指数用级数避免相消，不把端点F当整段常数或线性后再积分
原生原始支路 := 从世界去重力a建立SourceFilter区间，位置增加旧v*dt+M、速度增加I；只对linear显示值应用accelDeadZone，integrationAcceleration为实际F
旧原始支路 := 原算法/死区保留；延迟区间来源先按既有因果低通端点与死区生成常量区间，再进入守恒平滑，保证相对于该有效输入的积分
延迟源缓存 := 每个真实源输入仅推进一次SourceFilter，节点携带有效IntervalSignal与端点a；保持段信号为零并清滤波前值，最多512节点
局部原函数 := 每个输出邻域从零建立V/P/J，任意查询点用该源区间解析表达式；C/D对原函数增加仿射项不变，因此滚动重基准不累计长会话相消
固定平滑 := R=min(0.08秒,lag/3)，三轴共用真实时间支持；起始支持原生无低通用首两点线性延续以保留线性基线，其余延续首端点常量；未来必须已存在，不借最新姿态覆盖过去
脉冲分解 := 无预先低通时，中心与近邻插值差显著且两侧基线相近的孤立点提为独立分量；仅平滑其余分量，脉冲按原输入契约直通；已有低通时保留其真实响应，不伪造恢复原峰值
更新 := Δv=原有效区间I+D1-D0；Δp=旧v*dt+原M+C1-C0-D0*dt；首帧只存C/D不回写seed位置
保持与边界 := 原hold/快停优先冻结位置和速度；平滑支持碰到hold时C/D为零，保持时清上一修正；暂停/缺口/校准/来源/参数reset清全部节点/滤波/修正
输出 := linear继续显示死区后值；integrationAcceleration为同一frame.time实际积分加速度三维m/s²，保持/中断为零；预热seed不沿用旧运动值
协议与页面 := 新字段可选，三轴有限且各轴绝对值<=1e4、复制数组/剔除未知；历史白名单保存；页面分别标注显示值/积分值，旧帧提示未提供
验证 := 24组合往返、低通及抖动/三轴/慢动作、高显示死区下真实加减速、恒定偏置保留、孤立脉冲、静置噪声、保持/恢复、旧82项及真实WS/Chromium
当前状态 := 用户确认后先补齐本节再写产品；新增9项，最终专项91通过；独立8769已启动，7文件HTTP/大小/SHA-256一致，手机真实精度待复核
```

## 预积分后原始/处理数据对照（2026-10-31，只读审计，非新增算法）

```text
现有来源 := samples为APK原始输入；trajectory.current/points为电脑观察页处理结果；estimatedTrail为同帧时速几何
当前快照 := 原始500条28.8071..38.7760，处理600发布条/143不同time，几何169点；原始环约10秒而非整个会话
同源匹配 := tracking处理time在原始样本中精确查找，142组rawAccel/rawGyro逐轴相同，0不匹配
语义 := rawAccel为机体系含重力，linear/velocity/position为处理世界坐标；采样源time与Unix收到时间不同
时序 := integration=instantaneous、运动dt约19.978ms；输出落后约300ms，不能拿最新raw对比最新延迟帧
仍有残差 := 运动中累计偏移待真值验证；末段31.5440..33.2421的linear=0且v不变，源时长1.6981秒/估计位移0.36786m；33.3021由原静稳清速
快停观察 := 该段gyro/accel波动高于强静稳门槛，corrections=0；不把此尾段解释为所有运动误差成因
局部探针 := 首匹配平滑姿态/位置/速度等初值、共同空静稳窗口及关闭磁辅助，只改deadzone的四支路残速仍在；无物理真值不判准确度
暂停语义 := 末帧paused的零速来自断流；不得当真实静止判断通过
本轮范围 := 保存/分析/同步文档，不修改产品、参数或服务，不新增协议、接口或测试
```

## 快速运动时序与预积分（2026-10-31，已实现）

```text
问题范围 := 用户确认运动中偏移；末运动段已future快停清速，位置偏移在此前累积
已有声明 := APK在sample.time陀螺时刻插值accel，带accelBeforeTime/accelAfterTime；模拟器gyro为区间均值且force由中点姿态生成
修复前缺口 := 引擎未区分上述契约，均用当前gyro推进整段并以半步姿态旋转force
现场限制 := 550点保存；动态原始50Hz环已滚走，只有部分发布帧；数学探针不是完整实采回放/真实位置精度
新增声明 := InstantPreintegration持有convention/previousRate/rateTime/previousAcceleration/accelerationTime/state/dt，均为单个前值，reset清空
采样识别 := accelBeforeTime/accelAfterTime都不存在为interval；同时有限且0<=before<=time<=after<=86400、跨度<=0.100001为instantaneous；只给一项或非法则拒绝，不静默降级
瞬时角增量 := dt=(当前源time-前一rateTime)，0<dt<=maxGap时θ=(前rate+当前rate)*dt/2+(前rate叉乘当前rate)*dt²/12；指数映射θ右乘已有姿态
首帧姿态 := 无前rate或超时不补猜区间，缓存当前校正/小死区角速度作为下一区间前值
瞬时力对齐 := 同源端点q旋转当前插值force；磁场仍按自己的测量时刻门控并校正q；去有效重力后提供世界加速度
瞬时平移历史 := 首版对死区后端点线性积分；现已由首节连续低通区间矩替代，原生积分不再使用显示硬死区；首个端点仅建立前值
原区间平移 := 保持原v0*dt+a1*dt²/2及v0+a1*dt，不改变模拟器/无配对字段输入的既有基线
双支路 := engine的原始位置与denoiser的延迟位置各有独立预积分实例，后者读取中心frame.integration.convention、按中心源time而非最新输入time积分
保持 := 原静稳/快停/明确停稳时速度为0，缓存当前源time的零加速度端点，不让上段制动/加速拖尾跨保持段；校准期间瞬时平移保持
生命周期 := resetDenoise/clearProcessed/参数变化/校准完成清原始实例；denoiser.reset清延迟实例；瞬时与区间切换清两支路窗口和滤波，首区间不积分
输出诊断 := integration { convention=interval或instantaneous, state=priming或tracking或held, time=同frame.time的源秒, dt=0..60 } 可选；暂停/预热seed的state=priming/dt=0
协议校验 := 严格枚举、有限time与dt、诊断time须与frame.time相等，未知字段剔除；旧帧无该字段接受，原sample及WS流程不新增配置
界面 := 既有处理诊断显示瞬时端点/区间中点、积分状态、源time与dt；旧帧显示未提供
兼容与验证 := 解析真值独立生成，三频率/抖动的恒速及多轴旋转、旋转平移/短脉冲/匀速，双支路同源时间，原73项及生命周期/磁场/快停重启
限制 := 该二样本方法不重建采样间所有快速变化；真实片段缺完整raw，不把合成改善称为手机位置精度
状态 := 已确认后先更新本节再实现；新增9项、最终82项专项通过；独立8769已更新，6个前端文件HTTP/大小/SHA-256一致，持机验收待做
```

## 新轨迹停止恢复诊断与修复（2026-10-31，已实现）

```text
已确认 := 新estimatedTrail 588点时间速度有效，末段1.49848秒恒速1.11648m/s，空间位移与v乘dt匹配1.67302m
逐帧证据 := 28.4019..29.8804秒71帧linear=0而velocity不变，29.2011为settling，29.9004才rest/清速
现状 := 后续位置冻结、静稳有效、磁场active且精度3/3，旧偏移不会因速度归零自动归原点
探针 := 28.5018中心至28.8015未来15帧满足示例强静稳，待产品化规则/反例验证；不声称物理停止真值
已有声明 := 原始静稳兜底、300ms延迟窗口、世界对齐加速度、同源time/velocity、原始噪声学习
新增定义 := StopRecovery { enabledByRemoteAutoRest, brakingEvidence, futureWindow, state, decisionSourceTime, evidenceEndTime, corrections }
开关 := stopRecoveryEnabled默认true，只在denoiseEnabled/remoteAutoRest及gravity输入同时启用；网页可关闭做对照，局部参数沿用现有页面流程
减速证据 := 输出中心时刻最近1.2秒的对向加速度投影<-0.12m/s²且加速度模长>0.15、速度>0.08；原始对齐向量也须满足相同对向门槛，防止单点经低通拖尾变为多点证据；累计至少0.04源秒且减速冲量>=0.008m/s，使用死区前滤波向量
原始证据点 := 至少两个不同源帧支持上述减速，不让25Hz的单个40ms脉冲独自满足累计时长
强静稳 := 中心至未来最多0.3秒，至少8点/0.24源秒，无超过0.08秒缺口；世界线性加速度均值模长<=0.2、均值力模长接近有效重力±0.15，有效重力须在9..10.4m/s²
噪声门槛 := gyro均值相对已学均值差<=max(0.015,min(0.03,3*学习gyro噪声/sqrt(N)))；gyro波动<=max(0.008,min(0.02,0.5*学习gyro噪声))；力波动<=max(0.03,min(0.08,0.4*学习力波动))
清速 := 仅强静稳且有减速证据时清延迟速度/滤波，不回写历史或位置；已激活后保持该源中心的静稳，未来出现新动作不能提前解除过去的停稳
退出 := 当前源中心加速度相对已确认静稳均值差>max(0.06,min(0.3,6*实测波动))或gyro差>max(0.04,min(0.15,6*实测波动))即退出
原链路联动 := 快停期间原始姿态链用同一静稳参考识别当前新运动，先撤销旧raw静稳窗口，避免旧hold吞掉重新启动的动作；不把未来动作回写到过去
有界与生命周期 := 减速证据最多128项/1.2秒，未来数据复用现有512帧缓存；所有原有窗口reset同时清快停状态，关闭不影响原静稳兜底
观测 := frame可选stopRecovery记录enabled/active/state/source/reason/brakingAt/decisionTime/evidenceEndTime/windowSeconds/gyroMeanError/gyroVariation/accelVariation/corrections，服务端白名单/范围校验，网页显示来源
触发草案 := 近期有可信减速证据，未来样本覆盖足够源时间，陀螺与重力/加速度波动满足保守强静稳条件，才对输出中心帧执行快速零速
保护草案 := 窗口不足/噪声大/无减速/持续加速不进入快停，原逻辑继续；明显运动及时退出；校准/断流/重置清快停证据
时序草案 := 消费窗口内真实未来源样本，不使用最新姿态覆盖过去帧，不把既有位置回拉或用无条件速度衰减代替检测
诊断草案 := 新可选字段区分快停与原静稳兜底，携带源决定时刻与未来证据末时刻；服务端白名单验证并按帧保存
验收草案 := 同初值/同配置原片段前后对照、25/50/100Hz与抖动/断流、真实动作/匀速/缓动/持续加速反例、既有66项专项
边界 := 仅惯性观测无法完全区分静止与匀速；部分减速后继续匀速仍可能误停，快停不提供位置真值；用户已确认实施，不自动回改已有轨迹
```

## estimatedTrail时间与速度（2026-10-30，已实现）

```text
已有声明 := 网页Three几何600点、位移阈值采样、轨迹增量/重连快照、服务端estimatedTrail与points独立
新增定义 := EstimatedTrailPoint { position三维m, time源秒或null, velocity三维世界m/s或null, status或null }
共享契约 := 新增imu-trail.mjs供网页/服务端复用；位置各轴绝对值<=1e5、速度<=1e4、源秒0..1e8；允许waiting/tracking/warming/paused/gap或null
追加判定 := 位移平方>0.0001，或已知状态变化，或已知速度模长在1e-6零速边界两侧转换；时间独自增长不追加
快照与增量 := 快照逐点规范化但不重新抽稀已有历史；增量及无增量回退共享追加判定，去除重复暂停，不能把批次最新帧时间套给每个增量点
服务回退 := 客户端未显式提供estimatedTrailDelta时从同一已规范化frame生成点；显式空增量表示本次无新绘制点
网页采样 := 产生绘制点时复制同一snapshot的源time/velocity/status，与浮点几何position绑定；不可在20ms发布时给旧点套最新速度
几何分离 := Three Float32坐标缓存继续用于绘制，元数据随相同点数/滚动/清空同步保存
增量 := 现有estimatedTrailDelta携带点对象，referenceTrailDelta仍为旧XYZ
重连 := 现有trajectory.snapshot上传带元数据的完整可见轨迹；不把点对象降级回XYZ
旧输入 := XYZ规范化为position及time/velocity/status=null，不能用当前帧补造旧历史
服务端 := 严格验证有限位置/速度/源时间/状态，复制数组并剔除未知字段；原子拒绝非法快照/批次
补点 := 沿用位移阈值；停止归零或暂停/恢复状态转变额外保留一次端点；重复暂停不追加
有界 := 坐标和元数据均最多600点；新真实移动可滚动，清轨迹同步清元数据
API := estimatedTrail输出点对象，调用方取point.position绘图；points和referenceTrail既有职责不变
验收 := 同帧源time与velocity、300ms延迟、旧XYZ空值兼容、重连完整恢复、暂停千次不挤掉运动轨迹、600点滚动及非法输入
现场限制 := 已存471个XYZ保留原位置并规范化未知元数据为null，应用前备份原数据及trajectory-v2.json；刷新页面后新点才具有完整元数据
```

## 停止后漂移现场审计（2026-10-30，只读记录，非新增算法）

以下审计对应点元数据扩充前版本，当前estimatedTrail以本文件首节对象结构为准。

```text
存储澄清 := estimatedTrail/referenceTrail与points/realtime独立；前者是位置变化后的XYZ，后者是每次发布的时序诊断
暂停保护 := 位置未变化不追加几何点，当前471个可见轨迹点保留；600条逐帧历史已被重复源时间覆盖
适用范围 := XYZ可分析空间形状/位移，缺少时间/速度/状态不能直接计算停稳响应；每份最多600条，新真实移动仍可滚动
```

```text
需求 := 用户确认移动后停下仍继续漂移
快照 := 原始样本42.5186..52.4888秒、500条、约50.05Hz；几何轨迹471点；不修改现场
终点 := (-2.4079,1.0519,1.4344)m，status为paused；速度0属于采集中断后的重置
历史缺口 := 600条实时历史的源time均为52.169141488，暂停重复发布覆盖运动阶段；frameAgeMs只表发布新鲜度，不证明传感器更新
磁场 := 精度3/3但末帧尚无参考；不能把硬件存在或精度3等同于航向辅助已生效
静稳 := 已学习噪声；末帧力波动0.5607 > 门槛0.4858，其余角速度均值/波动条件通过
延迟 := 原窗口至少0.5秒加连续确认0.7秒加显示约0.3秒；大死区抑制小加速度但不清除残余速度
回放限制 := 末10秒从新的姿态/速度初值开始、使用现场profile/restNoise/effectiveGravity，不重现完整53秒实际轨迹；门槛统计只用于定位候选机制
后续草案 := 同一有真值运动/停止片段对照恢复时间、误停率和位移误差；源时间对齐的静稳进入/退出与历史去重复方案另确认后实施
现场保护 := 不点重置/停稳、不改参数、不安装APK、不重启服务；图为数据还原而非浏览器截图
```

## 固定延迟多帧降噪（2026-10-29，已实现）

```text
已有声明 := 六轴源时间/磁场异频时间、姿态积分、世界去重力加速度12Hz低通、静稳/校准、已有采样与轨迹历史
新增定义 := DenoiseProfile { enabled, denoiseLagMs默认300, neighborhoodMs默认600 }
新增定义 := DenoiseWindow { 同设备有序源样本, 对齐姿态, 输出源时间, 原始最新源时间, 有界诊断 }
新增定义 := DenoiseDiagnostics { warming, configuredLag, actualSourceLag, sampleCount, motionState, noiseStatistics }
默认 := 引擎底层默认关闭以保留既有算法基线；手机/远端页面默认开启300ms，模拟器默认关闭但可手动启用；延迟允许50..1000ms
实现链 := 原有因果融合先生成每帧姿态、未低通/未死区的世界线性加速度与原静稳标记；独立窗口只处理对齐后的帧，不改原始校准及磁精度判断
拟合 := 源时间密度加权二阶局部最小二乘，四元数在中心姿态切空间拟合后归一化；残差相对差分MAD噪声过大时缩短有效半窗至100ms，输出延迟保持固定
边界 := 相邻世界加速度/角速度跳变按保守幅度及差分MAD门槛分段，中心只用同段观测；短段不足5点直接保留中心，不把孤立真实脉冲当噪声删除
平移 := 窗口拟合后沿用原12Hz低通/加速度死区，并按输出源时间积分独立的延迟位置/速度；原版只沿用中心帧静稳/用户停止标记，2026-10-31补充本文件首节的保守快停分支，不限速
有界 := 缓存最多512帧，按源时间保留约两倍延迟邻域；超限清窗重预热，不默默跨被丢样本积分
生命周期 := 暂停/缺口丢待处理未来样本并冻结已显示位姿、速度按原断流规则清零；参数/模式改变重新建立时间基准，不跨预热空白积分；原点/航向/校准重置同步清窗
输出契约 := snapshot提供延迟帧的位姿、测量及源time；denoise另带latestInputTime/lagMs/actualLagMs/queuedSamples/windowSamples/状态/噪声，不能把旧time伪装成当前
模拟对照 := 页面独立缓存最多512条源时刻真值，绘图/误差/API参考按输出time查询；真值只供对照，不进入引擎或降噪窗口
校准契约 := 校准期间原样处理原始观测并显示校准状态，退出后重新预热；不对降噪后噪声做原始零偏或死区学习
输入 := 原始采集照常保存；有序样本按源时间进入有界窗口，不用网络批次或渲染帧时间冒充采样时间
对齐 := 原始陀螺保持时序，重力/磁场保留可信门槛；将不同采样时刻向量旋转到共同参考，磁场用自身时间
中心 := 等待足够未来观测后选取不晚于最新源时间减配置延迟的输出时刻
合并 := 时间密度加权二阶拟合，差分MAD参与门槛与有效窗口选择；不跨跳变边界，姿态拟合残差>0.005rad时同中心缩窗至100ms
保护 := 不把所有高幅短脉冲当异常值；启停/旋转/往返/脉冲幅度和积分偏差不达验收则不启用该候选
同步 := 姿态/去重力/平移积分均绑定同一输出源时间，原始字段与处理字段明确对应，不重复积分和不回退输出时间
等待 := 窗口不足显示预热，不把原始未来姿态与过去加速度混合为当前帧
回退 := 关闭保留原处理链；断流、换设备、重置、开始校准与参数变化清窗口并重新预热，不跨缺样积分
诊断 := 既有帧携带可选降噪状态/实际源时间延迟，旧字段兼容；原始样本历史保持原值
验收 := 固定种子25/50/100Hz与抖动/缺口、同一实采片段回放、静置波动/动作幅度/位移误差/响应延迟/计算开销联合比较
边界 := 未承诺理论sqrt(N)增益能在实机实现，不改变磁场精度要求、不把低通当零偏补偿或绝对定位
```

## 可选磁场观测与航向修正（2026-10-28，已实现）

```text
已有声明 := Android陀螺仪/加速度计硬件时间配对、批量WS、含重力样本、ImuEngine姿态、静稳学习、页面诊断
新增定义 := MagneticObservation { fieldMicroTesla, sourceTime, accuracy }
新增定义 := MagneticAssist { enabled, available, state, reference, fieldMagnitude, observationAge, accuracy, headingResidual, gravityTrusted, referenceReady, correctionDegrees, reason }
字段契约 := sample.magneticAvailable为可选布尔；sample.magnetic为可选{field三维μT,time源秒,accuracy整数0..3}；时间不可晚于六轴样本，字段非法拒绝
原生时序 := 保存最近16个磁场事件及各自精度，取不晚于陀螺时刻的最近事件；停止/重启清缓存，可用但注册失败报告false
融合模块 := 独立imu-magnetic.mjs；默认启用，有观测才工作，无磁场不改变既有六轴；姿态历史最多64点/0.3秒，插值到磁场源时间进行倾斜补偿
保守门槛 := 磁场10..100μT、精度>=2、年龄<=0.12秒、水平分量>=5μT；重力模长残差<=0.35、方向残差<=12度、相邻世界力变化<=0.4；不可靠立即暂停
稳定窗口 := 首次与异常恢复均需连续0.5磁场源秒可信观测，重复观测不延长窗口；初始方向/磁倾角偏离5度或模长偏离10%重新确认；参考模长偏离>20%、方向创新>35度或磁倾角变化>15度判干扰，不用干扰数据重建参考
校正限制 := 重力缓慢纠倾增益0.8/s且最大3度/s；航向增益1/s且最大5度/s；两者校正同时施加当前/中点姿态与历史，使去重力时序一致
生命周期 := 实验/手动航向重置、开始校准、关闭辅助清参考；断流保留参考但清历史与稳定窗口；换设备建立新估计器
重力预测 := 将可信上一姿态的世界竖直方向转换到当前机体系，并由同源时间的陀螺更新
重力观测 := 通过校准后的含重力加速度获得方向；仅低动态且模长/波动/方向残差可信时用于缓慢纠正预测
动态降权 := 加速度不可信时保留陀螺传播，降低或暂停磁航向观测；单纯低通不能保证移除持续线性加速
倾斜补偿 := 磁场和重力统一到同一机体系及观测时刻；gUnit为估计竖直单位向量，水平磁场 := m - gUnit × 点积(m,gUnit)
航向观测 := 水平磁场模长充分时归一化并换算到世界水平面，与稳定参考比较；不将机体系磁场的XY直接当水平面
能力检测 := APK查询校准磁力计并报告是否可用；可用时尝试注册，失败只禁用辅助
采集 := 独立保存磁场硬件时间/精度；六轴样本仅附带时间可解释且非未来的最近磁场，不伪造同频采样
传输 := 既有批次携带可选观测；服务端校验有限三维向量/单位约定/时间/精度，保留旧样本兼容
准入 := 同设备、未过期、精度可靠、模长及变化合理、水平分量有效、连续稳定窗口通过
参考 := 初次有效稳定窗口建立本实验磁航向参考；换设备/重置实验清参考；短时干扰不自动重定基准
辅助 := 当前姿态投影磁场并取水平分量，计算相对参考的航向差；按真实时间和受限增益仅绕世界竖直轴缓慢修正
回退 := 缺失/关闭/异常时跳过磁修正，继续原六轴；恢复须重新通过稳定窗口，限制校正速率
积分 := 保留重力倾斜/静稳/零速机制，磁场不直接生成速度或位置约束
诊断 := 显示有无硬件、是否启用、磁场模长、源观测年龄、残差及回退原因
验收 := 含航向零偏的合成回放比较漂移；验证真实旋转跟随/干扰与恢复/旧APK/25至100Hz及异频过期；专项npm回归
```

## 手持噪声静稳适配（2026-10-27，已实现）

```text
已有 := 三秒死区校准(用户确认静置)、远端六轴静稳窗口、严格固定门槛、50Hz目标和源时间积分
新增 := RestNoise { gyroMean, gyroDeviation, forceVariation, sampleCount, sampleRateHz }
校准 := 继续用完整原始窗口生成死区，不改gyroBias/accelBias；含重力且平均模长9..10.4、gyro均值模长<0.05、gyro波动模长<0.3、力波动<0.8时记录RestNoise
可靠性 := 以上仅为静稳学习的保守接入门槛，不限制显示死区数值；不可靠窗口仍可更新死区但不给自动停稳依据
门槛 := gyro均值差 < max(原门槛,3*学习gyro波动模长/sqrt(窗口样本数))；gyro波动 < max(原门槛,1.5*学习gyro波动)；力波动 < max(原门槛,1.5*学习力波动)
退出 := 单点gyro偏离学习均值 > max(0.1,6*学习gyro波动) 或力跳变 > max(0.35,6*学习力波动) 立即丢静稳窗口
学习 := 仅当前设备/页面会话；实验重置保留；新设备/新估计器、线性校准或完成新的零偏/六面标定使之失效；断流丢当前窗口
取消校准 := 保留旧学习值，不套用未完成窗口；不可靠的新完整窗口使旧学习失效
静稳固定模式 := 无RestNoise时沿用原严格gyro RMS/力方差门槛
静稳学习模式 := 当前窗口校准后gyro均值接近学习均值(统计标准误差+原门槛)
                  且gyro波动/力波动不超过学习噪声预算
                  且力均值模长在原9..10.4区间
瞬时运动撤销 := 门槛取原值与学习噪声包络较大值，不让正常高噪声逐点清空窗口
确认 := 连续窗口通过原0.7秒确认期 → 原重力对齐/清速度；非稳定立即恢复原积分
诊断 := restNoise + remoteRest(noiseLearned,gyroMeanError,gyroVariation,gyroVariationLimit) → 既有imu.frame/trajectory白名单 → 页面显示学习状态
兼容 := 原死区采样/取消/高阈值契约保持；模拟器/浏览器手机静稳规则保持；无新HTTP配置接口
验收 := 42项通过；25/50/100Hz有界高噪声恢复；持续转动/大加速撤销；断流/来源/参数兼容
应用 := 保存8769旧诊断 → 核验独立服务PID后更新 → 健康检查；双端刷新/重连/重新3秒校准
现场回放 := 保存原始样本，前后统一注入相同残留速度做恢复测试；无位置真值，不宣称全轨迹精度
边界 := 用户校准窗口若包含真实运动会学错；纯六轴不能区分长期匀速，显示已使用的假设；无位置回正/限速
```

## 采样与发送频率口径核对（2026-10-27）

```text
原生请求 := gyro与accel均20_000微秒 → 目标50Hz；不保证硬件实际频率
网络请求 := 每20ms发送至多8个有序样本 → 目标50包/秒；包数不等于样本数
状态sampleRateHz := 服务端最近1秒收到的样本数；不直接代表硬件测量频率
源频率 := 同一会话按有效sample.time间隔统计，并结合gap/丢样/批大小解释
滤波 := 系数按实际dt计算；50Hz示例dt0.02、12Hz截止 → 混合系数约0.779
历史25Hz := 当时收到样本的观察值，不作为当前硬件频率结论
本轮 := 频率口径与文档修正；不改采样配置或运行算法
```

## 噪声辨识候选流程（2026-10-27，尚未实现）

```text
已有 := 原始六轴/源时间 + 静置零偏/标准差 + 世界加速度低通 + 时间对齐与现有重置修复
参考 := 知乎24280315转载；原页403；Allan/AR/Kalman仅研究方向
研究输入 := 稳定静置原始样本 + 独立手持原始样本 + 校准参数/采样间隔
候选流程 := 区分固定零偏/波动 → 测量采样率/噪声 → 选择有依据的参数 → 时间对齐回放
验收 := 同一输入下比较姿态误差/去重力残量/速度位置误差/延迟；无真值时不宣称绝对精度
禁止推论 := 波形更平滑即位置准确；复制飞控截止频率即可抑制本机漂移
本轮 := 文献与现有实现对照，无实现或配置变化
```

## 手持噪声姿态错配修复（2026-10-24，已实现）

```text
已有声明 := ImuEngine(profile,q,p,v,initialized,lastTime,滤波,校准,静稳窗口) + app.resetExperiment + normalizeFrame
证据 := 页面重置q=REST_ORIENTATION；initialized仍真；手持窗口失败时倾斜无恢复
新增定义 := resetExperiment + AttitudeRate(姿态角速度) + ProcessedRate(界面死区输出) + RemoteRestDiagnostics
重置 := 保留参数/已学标定 → 清位置/速度/时钟/滤波/临时校准/静稳窗口 → initialized=false
重置待采样 := 保留最后测量及其源时间，防止等待下一样本时广播时间回退到0；处理输出和方向诊断清空
下一含重力样本 := 当前测量重力对齐；模拟器平放输入自然恢复原姿态
真实输入姿态 := 校准后角速度 → 最多沿用默认0.0035rad/s的小噪声门槛；用户设0时关闭 → 同区间中点去重力；大显示死区不冻结姿态
模拟器 := 沿用原角速度死区/静稳噪声实验，防止改变既有可控模拟基线
静稳判断 := 使用姿态通道判断微运动，不用已被大显示死区归零的输出冒充静止
诊断字段 := attitudeGyro + profile白名单 + gravityMagnitude + gravityDirectionErrorDegrees(非重力输入为null) + remoteRestActive + remoteRest(窗口/门槛/RMS/方差/状态)
旧帧 := 新字段缺失则保持缺失；新字段出现必须校验有限值/非负/布尔/枚举，非重力残差允许null
显示 := 校准后角速度 → 既有用户死区 → 处理后角速度；平移加速度死区维持原契约
诊断 := 实际profile/有效重力/静稳状态/重力方向残差 → 既有imu.frame → 有界规范化 → 现有trajectory
验收 := 36项通过；25/50/100Hz固定倾斜有界噪声 → 重置无模拟器姿态错配；多次重置不残留时序/窗口
浏览器 := 手机模式隐藏模拟工具栏；测试触发同一DOM重置处理函数并以WS批次验证下一重力样本；不将此称为用户可见按钮
实测回放 := 推测参数下重放原始片段，仅验证已定位故障，残余漂移仍记录
兼容 := 模拟器/浏览器/旧APK；已学标定保留；无新配置HTTP接口
边界 := 高噪声自适应另评估；纯六轴位置仍可漂移；不以限速/回写位置伪装修复
应用 := 先快照现有status/samples/trajectory → 仅重启独立8769服务 → 双端重连/刷新；无APK安装、无正式AASC服务重启
```

日期：2026-10-03。已实现；以下伪代码先于对应代码更新，并与最终实现同步。

```text
已有声明
  项目three 0.160.0、ws、Node HTTP/HTTPS、浏览器DeviceMotion、WebSocket、requestAnimationFrame
  现有MindBasicImu仅作轴向/时间/零偏处理参考；不改原MindAR或APK实现
新增定义
  SixAxisSample { time、gyro三轴(rad/s)、accel三轴(m/s²)、kind(gravity/linear) }
  ImuCalibration { gyroBias、gyroNoise、gravityReference、accelBias、accelScale、faceSamples、quality }
  ImuState { quaternion、velocity、position、previousTime、filterState、calibration、streamQuality }
  ImuProfile { gyroDeadZone、accelDeadZone、noiseFilter、tiltCorrection、assumedRestEnabled }
  ThemePalette { pageBackground、panelBackground、controlBackground、readoutBackground、text、mutedText、border、accent、status、deviceColors }
  Simulator { seed、truthTrajectory、sampleRate、constantBias、whiteNoise、randomWalk、jitter、dropout }
  SimulatorView { 独立右侧视口/相机、虚拟设备、移动/旋转手柄、拖拽目标、连续运动状态 }
  RoomDevice { assignedId、ownerSocket、generation、sequence、latestPose、status、displayColor }
  PublishedFrame { type、room、deviceId、generation、sequence、sourceTime、pose、sixAxisSummary、quality }
  SceneDevice { pose、trail、lastReceiveTime、displayState、optionalTruth、errorMetrics }
操作流程
  桌面打开 -> 应用固定亮色ThemePalette -> 加载固定本地Three/OrbitControls/TransformControls -> 左右分栏
  页面背景/面板/控件/读数 -> 使用浅色表面与深色文字 -> 边框、次级文字和焦点状态保持可辨
  左右3D视口 -> 使用与页面协调的浅色背景和低干扰网格 -> 使用高对比设备色、坐标轴和轨迹色
  手机加入 -> 复用同一亮色样式 -> 保留窄屏单列布局和所有操作状态
  左侧 -> 接收/估计场景、米制网格/方向物体/轨迹与设备面板
  右侧 -> 独立模拟视口、虚拟设备及XYZ移动/旋转手柄、噪声参数、六轴只读显示
  鼠标操作右侧手柄 -> 拖拽目标；拖拽期间停用右侧相机操作，左侧相机保持独立
  右侧设备位移 -> 同步平移右相机和观察目标 -> 保留观察距离/方向，设备在视野内
  开始拖拽 -> 保存固定交互相机供射线计算；结束 -> 恢复当前相机
  相机跟随 -> 不传入测量生成器
  创建房间 -> WebSocket握手 -> 返回加入码/源端ID -> 手机链接包含房间参数
  手机点击开始 -> 立即请求需要的DeviceMotion权限 -> 监听六轴数据
  权限拒绝/非可信HTTPS/数据缺失 -> 明确状态，不生成有效六轴样本
  rotationRate(beta,gamma,alpha) -> 设备x/y/z -> 度/秒转换弧度/秒
  accelerationIncludingGravity或acceleration -> 标记含重力/平台线性种类，不能混用
  设备自然坐标固定 -> 屏幕旋转只调整布局，不重复变换传感器轴
  sourceTime -> 同源单调时间；重复/回退/长断流 -> 拒绝或重置积分时间段

  用户点击静置校准 -> 有限窗口均值/方差/模长检查
  未达到静置条件 -> 提示保持静止，不更新零偏
  静置合格 -> gyroBias/gyroNoise/重力方向 -> 标记单姿态校准
  未完成六面 -> accelBias/scale不标为完整标定
  六个正负轴静置窗口 -> 正负均值中点与幅度 -> accelBias/scale -> 质量检查

  有效样本 -> 减gyroBias、应用accelBias/scale -> 同时刻姿态去重力 -> 世界线性加速度dt一致低通
  可调向量模长死区 -> 小于门限整向量归零，已接受大运动保留幅度；不承诺滞回
  左侧诊断 -> 所选设备原始角速度/加速度、处理后角速度/世界线性加速度、数据种类/陀螺仪零偏
  按重置原点更新真值对照坐标；真值始终不参与估计纠偏
  角速度指数映射 -> 右乘姿态四元数 -> 归一
  含重力且用户启用停稳假设并满足静止门限 -> 同时刻重力方向缓慢修正倾斜；普通运动不启用
  含重力 -> 姿态旋转到世界后去重力；线性种类 -> 旋转后直接使用
  世界线性加速度 -> 时间一致速度/位置积分 -> 估计pose
  低加速度/角速度 -> 只能标记候选安静，默认不清零速度
  重置航向 -> 投影设备前向到世界XZ，绕世界Y施加当前航向的反向旋转，保留倾斜
  用户显式已停稳或启用手持假设 -> 记录零速修正及假设状态
  长断流/后台 -> 保留最后pose、清时间边界，恢复时明确新段/速度重置

  图形模拟 -> 拖拽位置/姿态目标 -> 有速度/加速度边界的连续运动
  连续运动或可重复轨迹按钮 -> p/v/a/q/角速度真值 -> 反向旋转生成机体系测量
  鼠标目标跳变 -> 仅改变运动目标，不形成无穷大速度/加速度测量
  真值测量 -> 加固定零偏/有种子白噪声/随机游走/时间抖动/丢样 -> SixAxisSample
  Simulator与手机 -> 同一ImuState处理入口；估计器只接收测量和校准配置
  真实轨迹 -> 独立显示/误差计算，不传入估计器纠偏
  左侧物体 -> 只能消费估计pose，禁止直接复制右侧真值变换

  输入端处理pose及诊断 -> 限频PublishedFrame -> WebSocket
  服务端核对type/房间/连接绑定ID/代次/顺序/有限数值/大小 -> 规范化 -> 同房间广播
  观察端加入 -> 当前设备快照 -> SceneDevice
  观察端只应用源端pose，不再次对六轴积分，不比较不同设备时钟
  多设备按每台不同色物体 -> 独立源/校准/原点/轨迹；共享虚拟世界不意味着物理空间已对齐
  断线/缓冲过大 -> 冻结/丢旧帧，不外推无限运动；空房间TTL -> 回收
  rAF -> 渲染最新pose/有界轨迹；数值面板低频批量刷新
  所有网页关闭/停止 -> 注销事件、关闭源连接、清计时器/几何/材质

  亮色主题只改变页面样式与Three场景显示颜色 -> 不进入IMU样本、估计状态、WebSocket消息或校准参数

验证
  固定种子/理想初值 -> 三轴已知旋转与加速-匀速-减速轨迹误差
  浏览器真实拖拽平移/旋转 -> 产生有限六轴测量 -> 左侧由估计数据驱动
  停止测量/估计输出并移动右侧 -> 左侧保持最后有效姿态，证明没有真值直连
  静止含重力、纯姿态旋转 -> 不二次去重力、不产生明显虚假位移
  单姿态不声称完整加速度零偏；六面校准和错误动作/噪声拒绝
  有种子多组噪声 -> 处理前后误差和残余漂移，真值不进入估计器
  匀速 -> 默认不零速修正；启用手持假设 -> 单独记录对轨迹的影响
  缺字段/null、事件回退/重复/断流、权限取消、后台恢复
  两输入/两观察端 -> 状态一致、跨设备覆盖拒绝、重连代次、房间回收
  实际手机采样/坐标/HTTPS与移动体验独立记录，模拟结果不能冒充真实位移精度
```

```text
实现常量与边界
  默认世界加速度滤波12Hz，角速度死区界面0.2度/秒，加速度死区0.08m/s²，倾斜纠偏0.25
  默认不启用手持停稳假设；大于0.15秒采样空白 -> 冻结该间隔且速度归零
  静置窗口至少2秒/20样本；角速度模长<=0.2rad/s、重力模长误差<=1.5m/s²
  窗口单轴标准差 -> 角速度<=0.03rad/s，加速度<=0.18m/s²
  六面轴分量朝上>=0.88g；比例0.8..1.2，零偏绝对值<1.5m/s²
  静置校准进行时不积分角速度偏差；校准结束保留相对航向并对齐倾斜
  右设备弹簧目标 -> 最大线速度2m/s、线加速度8m/s²、角速度3rad/s、角加速度10rad/s²
  手机时钟 -> performance.now接收时间，不冒充硬件时间戳
  缺传感器事件700ms -> 断流提示/冻结；停止或页面后台 -> 移除监听和计时器
  暂停时共享sourceTime仍取最后有效测量时间 -> 不因清空积分时间边界而倒退
  观察端按源端pose更新，无平滑外推；原始/处理后六轴和零偏在左侧诊断
  发布目标50Hz，服务端按每连接平均50消息/秒预算限流并容许三个令牌的短时突发；WebSocket最大消息256KiB以容纳轨迹快照；缓冲256KiB
  房间12源/24连接、全服务64房间；600点轨迹；无人房间120秒回收
  HTTP仅显式白名单网页/Three控件 -> 服务源码及任意路径404
  房间消息绑定ID/代次/单调sequence/time，规范化四元数/有限数据
验证状态
  npm专用测试 -> 11项：9算法、1真实WebSocket、1Chromium界面
  Android真实采集/静置校准/共享 -> 208样本、70观察帧、约60Hz
  真实位移测量、iOS权限与长时间手机性能 -> 独立现场验收，不能替代为模拟通过
```

## 原生 Android 六轴采集、固定房间转发与本机诊断（2026-10-17）

```text
新增定义
  FixedSensorRoom := "AASCIMU1"
  NativeSensorSample := { time: 单调秒, gyro: [x,y,z] rad/s, accel: [x,y,z] m/s², kind: "gravity" }
  SensorDevice := RoomDevice + { role: "sensor", lastSample, lastSequence, lastReceiveAt }
  DebugSampleRing := 最近500条规范化样本，仅内存
  AndroidSender := 独立APK，WebView连接页 + Android SensorManager六轴桥接
  DefaultEndpoint := { host: "192.168.1.39", port: 8769, room: FixedSensorRoom }

APK启动
  加载APK内本地连接页 -> 地址预填192.168.1.39、端口8769，房间显示AASCIMU1且固定
  用户可编辑主机地址 -> ws://主机:端口/room
  连接WebSocket -> 发送 {type:"room.join", room:"AASCIMU1", role:"sensor", label:"Android原生六轴"}
  服务允许桌面观察端或首个传感器创建固定房间；其他固定码仍须已有房间
  固定房间允许viewer/source/sensor；同一时刻仅允许一个在线sensor
  收到room.joined及设备id/generation -> 启用开始采集

采集生命周期
  用户点击开始 -> Android注册TYPE_GYROSCOPE及TYPE_ACCELEROMETER -> 前台采集
  不注册TYPE_LINEAR_ACCELERATION，也不采集或上传平台线性加速度
  不要求运行时传感器权限；网络使用INTERNET权限及局域网明文WebSocket
  传感器事件使用自然设备x/y/z轴；陀螺仪原生rad/s；加速度含重力、m/s²
  按单调传感器时间配对两种最新值 -> 任一值缺失/过期则丢弃该候选样本
  限频约50Hz -> NativeSensorSample -> WebView JavaScript
  原生到WebView保留有界有序队列，每次最多桥接8条样本；超过容量时丢弃旧样本并标记gap
  JavaScript保留有界有序队列；每20ms最多发送一个含至多8条样本的批次
  WebSocket积压时队列继续有界保留，溢出时丢弃旧样本并标记gap
  JavaScript发送 {type:"imu.samples", deviceId, generation, sequence, samples}；旧imu.sample仍兼容
  停止按钮/断线 -> 注销SensorManager监听、清空待派发样本并停止发送
  Activity后台或销毁 -> 注销监听并关闭WebSocket，释放固定房间传感器席位

服务端校验与转发
  验证连接绑定的sensor身份、设备id、代次、递增sequence、严格递增time
  normalizeSample -> gyro三轴有限且绝对值<=100，accel三轴有限且绝对值<=200，时间范围0..86400秒；旧APK多余字段忽略
  无效消息/时间回退/频率超限 -> 拒绝并计入调试统计，不广播
  有效数据 -> 更新时间与房间活跃状态 -> 存入最大500条内存环形缓冲
  广播 {type:"sensor.sample", room, device:summary, sequence, sample} 给房间viewer
  断线保留离线设备摘要；旧设备按各自最后活跃时间回收

桌面接收端
  选择“手机APK回传” -> 固定roomCode为AASCIMU1、以viewer角色连接、隐藏模拟器
  收到sensor.sample -> 若deviceId切换则重建本地ImuEngine/时间基线，启用仅APK观察模式的自动静稳修正
  以原始sample送入现有ImuEngine -> 更新本地估计场景、数值和校准状态
  remote模式不发布位姿、不回传估计结果；真值栏显示无外部真值
  无新样本700ms或断线 -> 冻结最后姿态、清速度并重置时间边界

本机调试HTTP接口
  GET /api/imu/status -> 仅loopback请求可读；返回房间/传感器在线状态、采样率、计数、拒绝计数及最新接收时间
  GET /api/imu/samples?limit=N -> 仅loopback可读；N规范化到1..120，返回最近原始规范化样本
  非loopback -> 403；不开放CORS、不写入磁盘、不新增写入/配置接口
  调试指标与样本全部进程内存；服务结束即清空

APK构建
  npm run build:apk:imu-sender -> 使用仓库Android Gradle Wrapper构建独立debug APK
  输出 3rd/imu-six-axis-test/android-sender/output/aasc-imu-sender.apk
  APK与Gradle中间产物忽略Git；不改变Offline发布状态
```

## 模拟器静稳归零、六轴读数与默认房间（2026-10-17）

```text
常量
  DefaultImuRoom := "AASCIMU1"
  SensorSample := { time, gyro, accel, kind }
  accel := Android原始TYPE_ACCELEROMETER读数，含重力，供既有估计器使用

网页默认房间
  显式URL参数room优先 -> 否则默认AASCIMU1
  房间输入框非空时优先使用手动输入 -> 规范化大写后连接
  成功加入房间 -> 更新输入框及URL中的room参数
  source切换不得清除已选房间；观察APK时默认AASCIMU1
  默认固定房间允许网页source/viewer及单个APK sensor共存

Android六轴加速度
  注册TYPE_GYROSCOPE和TYPE_ACCELEROMETER为必需传感器
  APK只显示和上传原始含重力加速度；电脑显示原始含重力值与估计器世界线性加速度
  旧APK仍带linearAccel -> 服务端只校验必需六轴并忽略多余字段，网页及诊断接口不返回该字段

浏览器采样
  accelerationIncludingGravity有效时作为accel/kind=gravity
  缺少含重力值但acceleration有效时，accel使用该值/kind=linear；仅作为旧浏览器兼容输入
  不额外附加或显示平台线性加速度读数

模拟器停稳自动清零
  仅source=simulator时启用simulatorAutoRest；APK观察模式采用独立remoteAutoRest，手机浏览器保持关闭
  每个有效样本计算校正角速度rate及同区间世界线性加速度acceleration
  quiet := |rate| < 0.02rad/s 且 |acceleration| < 0.12m/s²
  显著加速度与估计速度反向 -> 记录减速证据；显著正向运动或从静止重新启动 -> 撤销证据
  减速证据作为较快清零的附加条件；实际窗口评分和兜底时间见下方“模拟器六轴窗口 ZUPT”
  静稳门限超出 -> 清空静稳计时；不读取模拟器真值/目标位置/目标速度
  恢复样本首帧仅重建时间边界；清除过期的“数据中断/冻结”提示
  自动静稳只抑制停止后的速度残留，不回写或修补位置；位置精度依赖零偏校准
  默认噪声/零偏下，按静置陀螺仪校准及六面加速度校准后再评估标准轨迹
```

## 位置偏移修复草案（2026-10-03，待确认，未实现）

```text
已有声明 := ImuEngine.push/calibrate、ImuSimulator.step、滤波状态、四元数/速度/位置
复现 := 无噪测量 + 默认处理 + 10秒旋转/平移/复合 -> 与真值对照，真值仅用于评估
修复姿态时序 := 已校准角速度 -> 与当前加速度同一采样区间的姿态 -> 去重力
  不用单独低通造成滞后的姿态解释当前含重力加速度
  世界线性加速度再滤波；公开滤波作用范围
重力对齐 := 明确静置校准或用户启用停稳假设 -> 修正倾斜
  普通运动中不把真实平移加速度当倾斜；重力观测与姿态时刻一致
模拟初始状态 := 区分理想验证/带噪未校准实验；展示校准状态与残余误差
验证 := 默认处理参数 + 无噪旋转/平移/复合 + 静置/校准/噪声，不能只测全关闭处理路径
等待方案确认 -> 实现 -> 记录实测阈值与限制，不将模拟真值注入估计器
```

### 已确认修复的执行伪代码

```text
用户确认 -> 实施位置偏移修复
角速度 := 当前测量 - 已标定零偏 -> 向量死区；不单独低通造成姿态时延
区间中点姿态 := 起点姿态 * exp(角速度*dt/2)
世界加速度 := 中点姿态旋转当前机体系测量 - 重力 -> 世界系低通/死区 -> 积分
quiet候选 := 角速度/加速度门限；仅显式启用停稳假设且持续0.7秒才允许自动重力对齐/清速度
重力纠偏 := 同一中点姿态的测量方向误差 -> 小增量施加末端姿态；普通运动禁用
静置校准倾斜对齐 := 六面偏置/比例修正后的静态均值，不重复引入已标定加速度误差
新增无噪声保留处理按钮 -> 仅清噪声和旧标定并重置实验，不改变滤波/死区设置
界面标明世界加速度滤波及停稳假设下倾斜纠偏，带噪未校准状态保持可见
```

```text
修复验证结果（2026-10-03）
  无噪声+默认处理+100Hz/10秒 -> rotate误差0m、translate0.001371m、combined0.015500m
  带噪固定种子+静置校准+10秒 -> 位置残差0.015926m
  默认参数回归阈值 -> rotate<1e-6m、translate<0.01m、combined<0.03m
  13项专用自测 -> 包含无噪按钮保留12Hz滤波/0.08m/s²死区，以及标定后倾斜对齐
  未校准偏置依旧漂移，不使用真值/无依据零速掩盖误差
```

## 模拟轨迹查询与分轴位置误差（2026-10-17）

```text
已有声明
  ImuEngine.snapshot() -> {time, position, velocity, quaternion, ...}
  ImuSimulator.truth()/p -> 当前模拟真值
  RoomClient.publish(frame) -> 已校验并发布源端估计位姿
  服务端房间设备只保留最新frame；诊断HTTP接口仅接受loopback只读请求

新增定义
  PositionReference := [x,y,z] 米，模拟器原点重置后的真值位置
  PositionError := estimatedPosition - referencePosition，三个带符号世界坐标分量
  PositionErrorTotal := sqrt(x*x + y*y + z*z)，非负欧氏误差
  世界+Y朝上，因此Y误差正值表示估计位置高于真值
  TrajectoryPoint := {receivedAt, sequence, time, position, velocity, quaternion,
                      referencePosition?, positionError?, positionErrorTotal?}
  VisibleTrailSnapshot := {estimatedTrail: [[x,y,z]...], referenceTrail: [[x,y,z]...]}
  DeviceTrajectory := {points: 实时帧历史, estimatedTrail: 浏览器显示估计轨迹,
                       referenceTrail: 浏览器显示真值轨迹, current, lastFrameAt, frameAgeMs, stale}
  实时历史与浏览器显示轨迹分开保留；实时历史每帧追加，页面轨迹按距离抽稀
  实时历史最多600帧；estimatedTrail/referenceTrail分别最多600个显示点，不能混成一条
  TrajectoryQuery := {room?, deviceId?, limit?}
  DefaultTrajectoryRoom := "AASCIMU1"

页面误差显示
  仅当source=simulator且本机估计设备被选中时计算真值差
  truthPosition := simulator.p - truthOrigin
  positionError := engine.position - truthPosition
  分别显示positionError.x/y/z和sqrt(sum(component²))，单位米
  其他输入来源显示无外部真值

模拟轨迹上报
  每次目标50Hz位姿发布 -> 上传规范化frame
  若source=simulator -> 同一消息额外携带referencePosition
  服务端校验可选referencePosition为有限三轴数值且范围不超过1e5米
  服务端仅把referencePosition用于本机诊断轨迹，不放入device.frame或广播消息
  服务端逐点计算估计位置减参考位置及欧氏总误差
  ImuScene每次绘制轨迹点 -> 仅当与上一点距离大于0.01米时追加
  每次成功room.joined -> 源端发送当前estimatedTrail和referenceTrail快照
  后续imu.frame携带本帧新增的估计轨迹点/参考轨迹点 -> 服务端校验设备会话及有限三轴数值
  快照和增量分别写入estimatedTrail/referenceTrail -> 超过600点移除各自最旧点
  每个接受的imu.frame都更新current和lastFrameAt，并追加一个TrajectoryPoint到实时历史；轨迹快照不刷新位姿时间
  实时历史不按位移抽稀，超过600帧移除最旧帧；设备静止时仍保留实时采样帧
  ImuScene显示轨迹仅当位置变化超过0.01米时追加显示点 -> 超过600点移除该显示轨迹最旧点
  无referencePosition的手机/其他源帧仍保存位姿，误差字段缺省
  清除/重置网页轨迹 -> 源端重新发送空/当前轨迹快照

本机诊断HTTP接口
  GET/HEAD /api/imu/trajectory -> 仅loopback可读
  room缺省为AASCIMU1；显式room须为8位英数字并规范化大写
  deviceId可选；提供时仅返回匹配设备，省略时返回该房间所有输入设备
  limit缺省600，规范化到1..600，对实时points、estimatedTrail及referenceTrail分别返回尾部limit项
  返回{room, roomExists, limit, devices:[{id,label,role,online,current,lastFrameAt,frameAgeMs,stale,
          points,estimatedTrail,referenceTrail}]}
  points逐个对应服务端接受的实时位姿帧，包含接收时间、源序号/时间、估计位姿和可用参考位置/误差
  estimatedTrail只含网页绘制的估计位置；referenceTrail只含模拟真值位置
  current始终返回最新估计位姿和可用参考误差；lastFrameAt为服务端Unix毫秒时间；frameAgeMs按最近已接收位姿帧计算
  WebSocket在线不代表位姿帧新鲜；超过1秒无帧或尚无位姿帧时stale=true
  非loopback -> 403；非法room -> 400；不开放CORS、不写磁盘
  无房间或无设备 -> 成功返回空devices；服务进程结束后轨迹缓存清空

兼容边界
  imu.frame的referencePosition为可选字段；旧发送端和手机发送端仍可发送原消息
  轨迹快照/增量只来自已加入房间的源设备，并按deviceId和generation校验；不广播轨迹真值
  房间广播与room.joined快照只包含估计frame，不包含模拟真值
  现有status/samples接口和环形缓冲行为保持
```

## 默认死区及历史诊断字段（2026-10-17）

```text
默认输入 -> 零偏向量为零、加速度比例为一 -> 初始化重力方向
角速度 -> 现有角速度向量死区 -> 姿态积分
含重力加速度 -> 姿态转换并去重力 -> 世界系滤波 -> 加速度向量死区 -> 速度/位置积分
未执行校准 -> 提示死区处理、校准可选；不阻断采集
高级校准默认折叠 -> 用户主动选择静置/六面采集 -> 沿用标定与结果应用
状态 -> 保留运行消息 + 陀螺仪/加速度实际校准状态；未做六面不作为必做任务
规范化frame -> 复制rawGyro/rawAccel/gyro/linear/gyroBias
  + gyroCalibrated/accelCalibrated/calibrationActive/faces/zeroCorrections/status/message
  -> 同帧TrajectoryPoint -> current及最多600帧points
显示轨迹 -> 沿用各600位置点；新增诊断不进入显示轨迹
旧发送端 -> 缺省计数/标记按既有规范化规则填充；忽略额外平台线性加速度字段
```

## 静置校准死区（2026-10-17）

```text
开始死区校准 -> 取消其他校准 -> 清速度 -> 创建独立采样窗口
有效样本 -> 扣除已有偏置 -> 保存机体系加速度、角速度和采样间隔
窗口完成且含重力 -> 用平均重力方向形成候选姿态 -> 重放窗口并去重力
候选姿态的世界加速度 -> 独立按现有Hz滤波；线性输入不做重力对齐
窗口从死区前角速度/加速度采样，不使用处理后零值或模拟真值
类型变化、长间隔或输入无效 -> 清空窗口；真实移动可能被计入噪声
窗口时间>=3秒 且 样本>=60 -> 阈值=max(99分位,均值+3标准差)+裕量
角速度按0.01度/秒向上取整；加速度按0.01m/s²向上取整
阈值非负且有限 -> 同时应用候选姿态及两个阈值 -> 更新无上限数值输入和结果；零偏和比例保持原值
阈值过大 -> 提示可能忽略真实慢动作；用户可重采或手动减小
校准期间 -> 冻结位姿、速度为零；取消/暂停/重置 -> 丢弃窗口
```

```text
验收记录 -> 16项专项通过
死区前静态扰动 -> 得到非零阈值；gyroBias/accelBias不变
运动/长间隔 -> 窗口重置；取消/超限 -> 旧阈值保持
手机事件持续采满窗口 -> 校准完成 -> 两个数值输入同步；gyroCalibrated保持false
```

## 模拟器静止漂移修正（2026-10-17，已实现）

```text
房间轨迹 -> 取停稳段原始六轴、估计姿态、处理后加速度、速度与参考位置
当前姿态旋转原始加速度并去重力 -> 原始残差大于静稳门限 -> 静稳计时未完成
处理后加速度为零且旧速度不为零 -> 位置继续按旧速度积分

静置死区窗口合格且输入含重力 -> 平均已应用既有偏置和比例的机体系加速度
平均重力方向经当前姿态旋转 -> 求最小倾斜修正 -> 形成候选姿态
窗口每个样本经候选姿态转到世界系并去重力 -> 按原采样间隔独立滤波
重新统计窗口的角速度及世界线性加速度模长 -> 计算候选死区门限
候选门限/窗口质量通过 -> 原子应用倾斜修正与两个门限，清滤波历史
窗口失败/取消/超限 -> 保留旧姿态和两个旧门限
输入为已去重力线性加速度 -> 不执行重力方向对齐，沿用原阈值流程
模拟器正常采样 -> 显著线性加速度与当前估计速度反向 -> 记录最近的减速证据
后续显著加速度不再反向 -> 撤销减速证据；标定/断流/暂停也撤销
减速证据存在 且 六轴静稳窗口连续满足门限 -> 较快清零残留速度，不使用真值
无减速证据但高置信窗口持续更久 -> 兜底清零残留速度，接受长匀速误判
从静止启动或短时限速匀速时仅加速度接近零 -> 不自动清零正在运动的速度
修复后重置实验再复测 -> 比较停稳前后速度和逐轴位置误差
```

```text
固定种子三段平面目标往返 -> 运动中不误清速度 -> 停稳后零速修正一次
停止后继续静置3秒 -> 估计位置基本不动；最终模拟位置误差约0.46m
IMU专用算法、浏览器和房间测试 -> 18项通过
```

## 模拟器六轴窗口 ZUPT（2026-10-17）

```text
每个模拟器含重力样本 -> 记录时间、死区前已校正角速度、同区间去重力世界加速度、机体系力模长
只保留最近0.5秒且最多80个样本；断流、暂停、校准和用户手动清速度 -> 清空窗口
窗口不足20点或覆盖时间不足0.4秒 -> 静稳评分为0
完整窗口 -> 计算角速度均方根、世界加速度均方根/波动、力模长相对重力的平均偏差
各量按好值/坏值线性归一为0到1；世界加速度均方根和力模长偏差取较可信者
静稳置信度 := 各项评分中的最小值；这是六轴一致性评分，不当作真实静止概率
置信度>=0.8 -> 记录候选静稳起点；不满足 -> 清候选计时
有减速证据且静稳持续0.7秒 -> ZUPT清速度
没有减速证据但高置信静稳持续1.5秒 -> ZUPT兜底清速度，接受匀速误判风险
持续静稳 -> 保持零速；检测到加速度突变/角速度突变 -> 清旧窗口和静稳计时
显著正向运动或从零速度重新启动 -> 撤销最近减速证据
手机/远程输入 -> 默认不执行模拟器自动ZUPT；用户手动或显式手持假设流程保持
快照提供静稳置信度和判定原因，便于本机网页与专用测试诊断
```

```text
固定种子三段往返 -> 运动中仅保留校准产生的1次清零；停稳后总计2次
修改前停稳5秒误差[X,Y,Z]=[0.392445,0.121296,-0.196885]米
修改后停稳5秒误差[X,Y,Z]=[0.399706,0.124845,-0.200978]米，总误差约0.4647米
无减速证据且残留速度[0.15,0.31,2.09]m/s -> 约1.9秒后清零，20秒时Z仅漂移约3.95米
旧算法同一静态输入20秒时Z漂移41.8米且速度始终为2.09m/s
长时间匀速且零角速度/零线性加速度 -> 可能触发兜底ZUPT，记录为已知限制
独立浏览器真实拖动 -> 轨迹接口返回同一模拟源实时帧和分轴误差；IMU专项20项通过
```

## 模拟器纯旋转重力泄漏修正（2026-10-17）

```text
已有声明
  ImuEngine.push -> 机体系含重力加速度、角速度、姿态、世界线性加速度、位置和速度
  ImuEngine.updateSimulatorRest -> 六轴静稳窗口及零速判定
  ImuSimulator.step -> 模拟器六轴样本；真值仅供测试比较

新增定义
  CorrectedForceNorm := 扣除已有加速度零偏、比例后且旋转到世界系前的机体系加速度模长
  GravityDirectionCorrection := 当前估计姿态下，测得重力方向到世界竖直方向的最小旋转
  RotationOnlySince := 六轴连续表明正在旋转、重力模长接近标准值、世界线性残差很小时的起点

操作流程
  每个有效含重力样本 -> 在任何世界坐标旋转或去重力操作前保存CorrectedForceNorm
  模拟器启用 且 模长与标准重力相差小于0.12m/s²
    且 ((角速度大于0.03rad/s 且 初步世界线性残差小于0.25m/s²) 或 已判定静稳且角速度小于0.02rad/s)
    -> 按本帧时间间隔和10/s纠倾增益，只对姿态俯仰/横滚应用部分GravityDirectionCorrection
    -> 同步修正用于本帧去重力的中点姿态；不从加速度推断航向
  重新用修正后的中点姿态将机体系力变到世界系 -> 减标准重力 -> 滤波、死区和积分
  更新静稳窗口 -> 使用CorrectedForceNorm与标准重力比较，不使用已去重力的残差模长
  模拟器角速度大于0.08rad/s 且 修正后世界线性残差小于0.18m/s²
    且 CorrectedForceNorm与重力相差小于0.08m/s² -> 开始/延续RotationOnlySince
  已处于仅旋转零速 -> 退出门限放宽到线性残差0.25m/s²、重力模长偏差0.12m/s²，避免单帧噪声反复计数
  上述条件连续超过0.7秒 -> 视为仅旋转并清除平移速度，本帧不积分位置，计数只增加一次
  条件中断、断流、暂停、标定或手动清速度 -> 清RotationOnlySince
  仅旋转与既有静稳ZUPT共享零速生效状态；恢复明显线性运动后继续积分
  手机、APK及kind=linear -> 不执行模拟器重力反馈或仅旋转零速规则
  所有判定只读六轴样本与估计状态，不读取模拟位置、姿态真值或拖动状态
```

```text
复测 -> 固定种子默认噪声纯旋转30秒的位置误差从旧版约99.6米降至0米，零速修正仅计一次
复测 -> 默认噪声组合运动8秒不触发仅旋转零速；手机无自动归零
复测 -> 0.04弧度初始倾斜且机体系力模长为标准重力 -> 窗口评分恢复、速度归零、倾斜恢复
复测 -> 默认噪声纯旋转的浏览器实时轨迹接口误差小于0.05米；浏览器拖动、六轴算法与房间专项共23项通过
现场 -> 旧网页需刷新并重置位置；已有漂移轨迹不回溯修复
限制 -> 匀速平移同时旋转与原地旋转在六轴上无法严格区分，可能误清平移速度
```

## APK 观察模式六轴静稳与平台读数移除（2026-10-17）

修复前水平速度排查所见数据流（历史记录，后文的新批次流程已取代）：

```text
Android陀螺仪事件 -> 取最新含重力加速度；两路时间差超过100ms则丢弃
Android样本 -> WebView保留最新待发样本 -> WebSocket约25Hz发送
服务端sensor.sample -> 电脑source=remote的ImuEngine积分
电脑APK观察页以viewer身份连接且不发布imu.frame -> 服务端只有原始样本，没有处理后水平速度轨迹
```

本次竖直上举/下放样本的只读回放（记录现象，不新增处理分支）：

```text
最近120条原始样本 -> 从静置起点新建source=remote估计器并顺序推送
静置窗口 -> 水平速度归零
末段快速动作 -> 姿态变化约57度；末帧水平速度约1.44m/s
末帧仍在转动且APK随后断开 -> 没有后续静稳窗口，不能观察零速修正
关闭世界加速度滤波或加速度死区重放 -> 水平速度仍约1.44m/s
旧APK只保留最新待处理与待发送样本 -> 该段到达服务器的源时间间隔约40/80ms交替，实际约16.5Hz
此项仅记录修复前流程；新批次与轨迹上报见后文伪代码
```

```text
已有声明
  原生APK -> SensorManager陀螺仪与含重力加速度 -> 固定房间AASCIMU1
  ImuEngine.push -> 用含重力加速度和姿态求世界线性加速度并积分
  RoomClient.onSample -> 电脑source=remote的估计器；手机浏览器走独立source=phone

新增定义
  remoteAutoRest := 仅电脑APK观察模式启用的六轴静稳修正标记，其他输入默认关闭
  RemoteRestWindow := 最近0.8秒且最多80点的校正前角速度与机体系含重力加速度
  LocalGravityMagnitude := 最近可靠静稳窗口的平均含重力加速度模长，默认9.80665m/s²
  RemoteRestCandidateSince := 六轴静稳条件连续成立的起点

操作流程
  Android只注册TYPE_GYROSCOPE和TYPE_ACCELEROMETER -> 样本只含time/gyro/accel/kind
  APK本地页和电脑页移除平台线性加速度输出；浏览器不再附带单独linearAccel值
  服务端接收旧APK的多余linearAccel -> 忽略而不广播/存储；旧frame的platformLinear同样忽略
  source=remote连接或设备更换 -> 新ImuEngine启用remoteAutoRest，保留电脑网页手动清零按钮
  每个remote含重力样本 -> 将扣除已有偏置/比例的机体系力和死区前角速度加入RemoteRestWindow
  窗口达到12点和0.5秒 -> 计算角速度均方根、加速度向量波动、平均力模长
  均方根角速度<0.015rad/s 且 加速度向量波动<0.08m/s²
    且 平均力模长处于9.0..10.4m/s² -> RemoteRestCandidateSince连续计时
  静稳连续0.7秒 -> LocalGravityMagnitude更新为窗口平均力模长
    -> 用平均机体系力对齐估计姿态的俯仰/横滚 -> 清除速度、冻结当前帧位置、计数只增加一次
  持续静稳 -> 维持零速度及位置；样本明显运动或类型/时间断流 -> 清窗口和候选计时
  继续运动 -> 用LocalGravityMagnitude从世界系含重力加速度中去重力，再做既有滤波/积分
  仅手机浏览器或非APK源 -> 使用原有标准重力和默认手动清零，不做remote自动修正
  规则不使用平台线性加速度、模拟真值、外部位置或拖动状态
```

```text
保存的真实APK样本 -> 静置约3.6秒平均加速度模长约9.685m/s²，旧引擎Y位移约-0.80米
复测 -> 同批样本处理后静置段Y位移明显收敛，后续静止时速度归零
兼容 -> 老APK多余字段被服务端忽略；新APK可继续接入同一固定房间
限制 -> 六轴不能区分匀速平移和真静止，remoteAutoRest可能误清匀速；移动中的绝对位置仍会漂移
```

## APK 连续六轴批量传输与观察轨迹（2026-10-17）

```text
已有声明
  Android SensorEvent.timestamp -> 硬件测量时刻，陀螺仪/加速度计共用时间基准
  NativeImuSample -> time、gyro、accel、kind；ImuEngine.push按time积分
  固定房间AASCIMU1 -> sensor设备上传、source设备发布估计位姿
  /api/imu/samples -> 进程内500条原始样本环形缓冲

新增定义
  GyroQueue := 最多128条带硬件时间戳的陀螺仪事件
  AccelQueue := 最多16条带硬件时间戳的加速度事件
  PairedSample := 在陀螺仪时间戳上用前后加速度事件线性插值得到的同刻六轴
  NativePending := 最多128条有序PairedSample；溢出时首条存活样本标记gap
  WebPending := 最多128条有序PairedSample；溢出时首条存活样本标记gap
  ImuSamplesMessage := 每次1..8条有序样本的单个WebSocket消息

操作流程
  Android收到陀螺仪/加速度计事件 -> 分别记录原始硬件时间戳和值
  有陀螺仪时间落在相邻两条加速度事件之间 -> 插值加速度到陀螺仪时间
    -> 生成PairedSample，含time/gyro/accel/kind与两路实际测量时间
  缺少前后加速度或跨度过大 -> 暂候后续事件或丢弃并标记gap，不复用过期加速度
  原生队列正常时保留每条PairedSample -> WebView一次接收至多8条的有序小批次
  WebView发送队列正常时保留每条PairedSample -> 每约20ms发送至多8条
  队列或WebSocket拥塞且超过有界容量 -> 丢弃旧样本，把首条存活样本标记gap
  服务器对整个imu.samples消息检查会话、顺序、批大小、每条数值和递增源时间
    -> 原子接受或拒绝整个批次 -> 逐条写原始环形缓冲，向房间广播sensor.samples
  旧APK的imu.sample仍按原协议接受；浏览器同时理解sensor.sample与sensor.samples
  电脑source=remote用source身份加入房间 -> 按广播批次的源时间逐条推送ImuEngine
  sample.gap为真 -> 估计器先按断流重置速度与滤波，再从该样本时间重新开始
  电脑每约20ms发布本地估计位姿及可见估计轨迹增量 -> 现有trajectory接口可查询
  samples接口单次查询上限提高至500，与进程内环形容量一致；仅loopback可读

兼容与限制
  普通网页手机/模拟器不启用原生样本批量发送，但可继续使用旧单样本流程
  新批量消息的单帧上限有界；旧APK的单样本与无时间元数据字段继续接入
  六轴无法保证任意动作的绝对水平速度；此方案只减少中间样本丢失和时间配对误差
```

## 手持死区无上限与50Hz链路（2026-10-17，已实现）

```text
已有声明
  DeadzoneWindow -> 3秒连续六轴样本、至少60点；阈值用99分位与均值+3倍标准差取较大值
  GyroDeadZone/AccelDeadZone -> 作用于角速度与去重力世界加速度的向量模长
  NativeSensorListener -> 陀螺仪和加速度计带硬件测量时间
  imu.samples/imu.frame -> 传感器批次与电脑估计帧的房间消息

新增定义
  UnboundedDeadzoneValue := 非负且有限的数值；显示和手动输入没有固定上限
  SensorTargetPeriod := 20ms；实际硬件采样间隔单独观测
  MessageTargetPeriod := 20ms；APK批次与电脑估计帧各自独立调度
  MessageRateBudget := 每连接平均50条/秒，允许有界短时突发以吸收定时抖动

实现流程
  死区校准窗口收到有效样本 -> 只因断流、时间无效或输入类型变化重采
  满3秒且不少于60点 -> 先用平均力方向形成候选倾斜，再统计两种未截断阈值
  两个阈值均为非负有限值 -> 原子应用姿态与阈值 -> 数值输入显示实际值
  阈值偏高 -> 提示可能忽略真实慢动作；用户可手动减小或重采
  Android登记两路传感器 -> 请求20ms周期 -> 继续使用硬件时间配对，不伪造50Hz样本
  APK待发队列 -> 每20ms发送一个有界批次；拥塞时继续保持队列和gap语义
  电脑观察端 -> 每20ms发布最新估计帧，不依赖屏幕刷新回调达到50Hz
  电脑发布帧没有新增可见轨迹点 -> 仍显式发送空轨迹增量，服务端不补画浏览器未显示的点
  服务端接收每条消息 -> 按每连接令牌预算检查平均50条/秒 -> 接受正常短时抖动
  状态/轨迹诊断 -> 用实际收到的源时间与消息时间核对采样率和消息率
```

## 2026-12-06 远端观察端漂移与持续加速误停修复（伪代码）

```text
新增状态 := remoteGyroBias 三轴数组(默认[0,0,0])；lastTiltWorldForce 三维向量或null
生命周期 := 显式calibrate完成、resetExperiment或断流/pause只清lastTiltWorldForce；显式calibrate清remoteGyroBias；resetExperiment保留已学remoteGyroBias
有效角速度 := rawGyro - (gyroCalibrated ? gyroBias : (remoteAutoRest ? remoteGyroBias : [0,0,0]))
死区校准初始化 := captureDeadzone窗口reliable且!gyroCalibrated时，若remoteAutoRest则remoteGyroBias = gyroStats.mean(限幅单轴<=0.05)

updateRemoteRest(time, rawMinusUserBiasGyro, force, dt):
  原有窗口与单点运动撤销不变
  计算 meanForce, meanMagnitude, forceVariation, gyroMean, gyroVariation, gyroMeanError
  worldMeanForce := meanForce 经当前 q 旋转到世界系
  horizontalForce := hypot(worldMeanForce.x, worldMeanForce.z)
  horizontalLimit := max(0.35, (noise?.forceVariation || 0) * 1.5)
  stable := gyroStable && forceVariation < variationLimit
            && meanMagnitude > 9 && meanMagnitude < 10.4
            && horizontalForce <= horizontalLimit
  若确认 stopped (持续 >= 0.7s):
    gravityMagnitude := meanMagnitude
    对齐倾斜(meanForce -> UP)，清零速度与滤波，remoteRestActive = true
    若 !gyroCalibrated && dt > 0:
      alpha := 1 - exp(-dt / 2)
      remoteGyroBias 逐轴向 gyroMean 按 alpha 平滑逼近并限幅绝对值 <= 0.05

独立低动态重力纠偏(remoteAutoRest && kind==='gravity' && !calibration && dt > 0 && magnetic.state !== 'active'):
  worldForce := force 经当前姿态旋转到世界系
  forceJump := lastTiltWorldForce ? worldForce.distanceTo(lastTiltWorldForce) : 0
  lastTiltWorldForce := worldForce
  horizontalForce := hypot(worldForce.x, worldForce.z)
  tiltAngle := angle(worldForce.normalize(), UP)
  若 |forceNorm - gravityMagnitude| <= 0.35 && forceJump <= 0.4 && tiltAngle <= 12° && horizontalForce <= 0.5:
    step := min(tiltAngle * (1 - exp(-0.25 * dt)), (1.5°/s) * dt)
    tilt := slerp(I, setFromUnitVectors(worldForce.normalize(), UP), step / tiltAngle)
    q := (tilt * q).normalize()；midpoint := (tilt * midpoint).normalize()
    acceleration 重新用更新后的姿态计算

StopRecovery.update 波动门槛:
  若 frame.restNoise 存在:
    gyroVarLimit := bounded(1.2 * gyroNoise, 0.012, 0.045)
    accelVarLimit := bounded(1.0 * noise.forceVariation, 0.05, 0.18)
  否则(未学习噪声):
    gyroVarLimit := 0.008
    accelVarLimit := 0.03
```

## 2026-12-06 远端平移误判复现伪代码（历史基线）

```text
建立远端观察估计器，开启默认固定延迟降噪
以 50 Hz 生成同刻加速度和角速度端点，角速度恒为零，竖直比力恒为标准重力
从 0 到 10 秒，水平加速度依次取 0、+1、−1、0 m/s²，切换时刻为 3、5、7 秒
读取 4.9 秒的原始静稳标志和延迟输出速度，再读取 10 秒的位置
观测：持续加速中进入静稳且输出速度为零，最终位置约为 (0.027, −0.213, 0) 米
对照：理想连续运动终点为 (4, 0, 0) 米
```

## 2026-12-06 旧手机样本回放伪代码

```text
读取 20261024 备份中的 500 个六轴样本，保留约 20.18 秒的源时间
对两个估计器都开启降噪并请求三秒死区校准，仅切换 remoteAutoRest
依次输入相同样本，读取 restNoise 和最后输出速度
两个分支均无有效学习模型，远端分支末速度归零，另一分支末速度模长约 0.70 m/s
保留原始样本缺少静止真值的限制
```
