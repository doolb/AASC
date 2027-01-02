# 办公传输伪代码

画面格式按流协商。最新混合编码见[办公 ClearCodec + RemoteFX 伪代码](office-clear-rfx.md)，色度分档见[办公色度伪代码](office-yuv.md)。

```text
on office.start:
    if negotiated(ClearRfxExtensions):
        process in ClearCodec + RemoteFX hybrid mode
    else if negotiated(YuvExtensions):
        process in selected sampling mode
    else:
        run compatible VDF1 path below
```

## 兼容路径

```text
插件完成认证
  仅对协议 2 且有 media 权限、Windows 支持普通桌面采集的连接声明 office 能力
  保留 video、webRtc 等原能力及原有授权
  office.start(id, kind) 校验会话、档位和当前媒体互斥条件
  建立本轮独有的标识、桌面采集基线、待修复区域表及取消源
  每轮在普通输入桌面上读取最新 BGRA，显示拓扑变化时废弃旧基线
    对每个 128×128 区域比较 32×32 小块，裁切右下边界
    跳过未变化且无需修复的区域
    纯色小块集合只发 4 字节 BGRX，其余稀疏更新或无损档使用 Deflate 压缩变动小块
    快速压缩导致膨胀时改为相同格式的无压缩存储块，保持尺寸有界
    密集更新根据档位和数据量决定是否采用 JPEG，并跟踪需要补清的区域
    到期稳定区域即使没有新像素也发无损数据
    分片发送带版本、流标识、序号、分片号、宽高、重建与结束标记的二进制消息
    每个分片释放发送锁，声音和控制可穿插
    收到同一轮 office.ack 后继续，要求同步时丢弃基线，超时退出
  video.stop、断线、授权失效时取消任务并释放资源
```

## 发送限制及恢复

```text
用 office.start 的 id 和 kind 查找档位
  空缺默认为 economy，显式未知值、无效流标识或媒体占用则拒绝
  成功采到首屏再回 office.ready，通告本次标识和档位
逐轮执行
  不支持的输入桌面或授权失效立即停止，逐片发送前再次核对
  拓扑在采集中变化则清基线，最多连续重试 10 次，每次等待 100 毫秒
  遍历所有 128 × 128 区域，按区内 32 × 32 变化掩码计算精确数据量
  对到期且本轮变化不足一半的区域整块无损修复
  其余区域按档位阈值试压，只有 JPEG 长度乘 10 小于无损长度乘 9 才预览
  使用二进制类型 5，VDF1 小端头，单个办公负载不超过 96 KiB
  若本轮无块则不发图像，不占用序号，也不等待确认
  若本轮有块则发完等匹配 id 和序号的确认，忽略过期回执
    office.ack 继续，office.sync 清基线，15 秒未确认则结束
退出
  取消等待及媒体任务，按授权与失败原因报告 office.failed，释放采集与媒体锁
```
