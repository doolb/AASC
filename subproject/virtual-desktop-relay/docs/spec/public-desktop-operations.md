# 公网远控与运维

~~~text
认证后记录活动和可选版本，列表仅向授权范围返回
管理请求先校验权限、账号范围和目标，再撤销或仅关闭该设备关联连接
健康检查只返回服务状态，进程故障由 systemd 重启
~~~

~~~text
目录事务复制吊销集合，移除设备与授权后原子写 v6，重启后拒绝原证书注册与轮换。踢出只断开实时连接。隔离测试拆分 Input 大端头、跨限额和同帧尾部，运行插件测试后再运行 --plugin-tunnel-test。
~~~

~~~text
目录和反向宿主握手 → 保存校验过的 X-VD-Version，pong 更新活动时间
admin.account.list → 附 devices，含 online、lastSeen、version、manageable
admin.device.kick / admin.device.revoke → 校验管理员控制端、禁止自身与其他管理员
    revoke 时先原子落盘 → 断开该设备的目录、路由、授权监听和内置 TURN
GET {basePath}/healthz → 返回 ok，不含标识或运行参数
定时器启动 60 秒后首次检查，之后每次激活约 60 秒后再检查，允许 5 秒调度精度
~~~

~~~text
控制端或宿主反向握手成功 → 刷新最近活动和可选版本，心跳及关闭事件刷新活动
设备在线 ← 目录在线 或 反向宿主在线 或 存在两端已接通的控制路由
普通列表、管理员列表和汇总复用在线判定，配对前和撤销后不计入路由
~~~

## systemd 模板与故障恢复

~~~text
选取一套模板，四个单元都归同一管理器
    用户级 → 使用 as 的 default.target 和 linger，沿用 Node 已有的低端口能力
    系统级 → 使用 multi-user.target 和 User=as
             将 AmbientCapabilities 与 CapabilityBoundingSet 限定为 CAP_NET_BIND_SERVICE
             保留 NoNewPrivileges、PrivateTmp、ProtectSystem

主服务 → 在 /home/as/vd-relay-service 执行现有 start-public.sh
    异常退出 → 等待 5 秒重启，300 秒内最多启动 6 次
    管理员停止 → 定时器按 PartOf 一同停止
定时器 → 安装到 vd-relay.service.wants，不声明 After=vd-relay.service
检查服务 → After + Requisite 指向主服务，仅探测回环 /vd-relay/healthz
    curl 单次最多 4 秒，传输或 HTTP 错误最多重试 2 次，间隔 2 秒
    用 shell 比较响应正文与 {"ok":true}，包体不符直接失败，检查总时限 25 秒
    失败 → OnFailure 触发恢复单元，600 秒内最多启动 2 次
恢复单元 → 同级 systemctl --no-block try-restart，用户级额外指定 --user
~~~

~~~text
普通 npm test → 检查两套模板的作用域、端口能力、依赖、限频和健康命令
Linux 模板验证 → 为两套模板分别构造临时目标和服务的 .wants 链接
    仅加载该套模板与系统基础单元 → systemd-analyze 按相应管理器 verify
显式隔离演练 → 为用户模板分配唯一名称，主进程替换成 sleep，HTTP 指向本机随机端口
    首轮定时检查成功保持 PID → 替身退出自动重启 → 连续 503 共请求 3 次后恢复
    HTTP 200 但 ok 为假 → 一次请求后触发第二次恢复
    第三次启动恢复单元应被限频，主进程不变 → 仅对替身重置失败计数
    停止主服务 → 校验定时器停止且 try-restart 不拉起主服务
    无论成功失败 → 关闭 HTTP 服务，停止已加载的替身
    仅重置仍处于 failed 的单元 → 检查四者均已停止 → 只移除本次临时文件和链接
线上核验 → 对比四个文件 SHA-256、启用状态、Linger、检查结果及监听状态
~~~
