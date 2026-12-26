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
定时器每 60 秒检查 → 请求最多执行三次 → 若仍失败则 try-restart，恢复单元限频
~~~

~~~text
控制端或宿主反向握手成功 → 刷新最近活动和可选版本，心跳及关闭事件刷新活动
设备在线 ← 目录在线 或 反向宿主在线 或 存在两端已接通的控制路由
普通列表、管理员列表和汇总复用在线判定，配对前和撤销后不计入路由
~~~
