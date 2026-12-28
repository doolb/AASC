# 远程唤醒

```text
route.host.ready 宣告 wakeVersion=1 → 接收本机网卡摘要和 MAC → 随目录原子保存
device.wake.options → 筛选离线目标与在线授权宿主，共同网段和网关摘要匹配 → 出口相同可自动选择
device.wake → 重新校验权限、在线状态、限流 → 向指定宿主发送固定格式任务 → 校验回执来自该套接字，超时返回失败
```
