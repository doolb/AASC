# 批量播放模式设计文档

## 功能概述

控制端也可通过 `playlistUrlRequest.urls` 直接提交通用 HTTP(S) 媒体地址列表。服务端验证每项并保留请求顺序，不下载媒体；列表按非临时列表持久化，复用既有显示端加载、循环、进度、控制与重连流程。使用独立消息类型使旧服务端不会误将 URL 请求当作媒体库目录播放。地址必须由显示端访问，失效的上游签名仍需调用方重新生成；不允许携带 URL 凭据或非 HTTP(S) 协议。

控制端媒体库支持文件夹级别批量播放：选择文件夹后弹出模式设置框（扫描范围、间隔时间、播放模式、排序方式、方向、循环播放、播报文件名），服务端扫描文件夹生成完整播放列表一次性下发给显示端，显示端本地自循环播放（图片按间隔、视频播完+间隔，支持列表循环），并上报播放进度、接受控制端干预（暂停/继续/上一个/下一个/停止）。临时模式（base64 中转不落盘）同样支持批量：在显示控制面板的画面裁剪区域多选文件，弹出同一模式设置框，控制端一次性上传文件 base64，服务端生成列表下发。批量播放可被单文件播放打断。

## 已确认的设计决策

| 决策点 | 结论 |
|--------|------|
| 列表生成位置 | 服务端（PlaylistManager），控制端只发请求参数与临时文件数据 |
| 播放节奏控制 | 混合：列表一次性下发，显示端本地自循环，同时上报进度供控制端查看/干预 |
| 随机语义 | 洗牌后顺序播一遍（Fisher-Yates），每项只播一次 |
| 间隔语义 | 图片固定展示间隔；视频播放自身时长，播完后再等间隔 |
| 循环 | 默认开启，播完最后一项回绕到第 0 项 |
| 排序 | 默认按文件名；可选按时间；支持正序/反序；随机模式忽略排序 |
| 播报文件名 | 默认关闭；批量期间覆盖 autoTtsEnabled，结束后恢复 |
| 打断 | 任何单媒体消息/新列表到达时停止当前批量循环（幂等） |
| 临时模式传输 | 控制端全部转 base64 一次性 playlistRequest，服务端组列表后一次性下发 |
| 重连恢复 | 非临时列表持久化到 config，重连补发 playlistStart + resumeIndex 断点续播 |
| 临时批量上限 | base64 总量 350MB（预留膨胀，WS maxPayload 500MB） |

## 架构

```
控制端 (upload.html)
  ① 媒体库文件夹：playlistRequest {libraryId, path, recursive, interval, mode, sortBy, direction, loop, announceName, displayIds}
  ② 临时模式多选：playlistRequest {files:[{name, base64, mediaType, mimeType, modifiedTime}...], interval, mode, sortBy, direction, loop, announceName, displayIds, temp:true}
      ▼
服务端 (server-app.js + PlaylistManager)
  ① 扫描文件夹（递归/单层）→ 过滤媒体 → 排序/洗牌 → [{url, fileName, mediaType}]
  ② 接收 base64 数组 → 排序/洗牌 → [{data, fileName, mediaType, mimeType}]
  → 持久化 currentPlaylist（仅非临时）→ playlistStart 一次性下发
      ▼
显示端 (display.html)
  本地自循环：图片间隔计时器 / 视频 ended+间隔；循环回绕
  → playlistProgress 上报 → 接受 playlistControl 干预
```

## 消息协议

### playlistRequest（控制端 → 服务端）
```json
{ "type": "playlistRequest", "libraryId": "local_uploads", "path": "/相册",
  "recursive": true, "interval": 5, "mode": "sequence",
  "sortBy": "name", "direction": "asc", "loop": true, "announceName": false,
  "displayIds": ["display-xxx"] }
```
临时模式：`"temp": true` + `"files": [{name, data(base64), mediaType, mimeType, modifiedTime}]`

### playlistStart（服务端 → 显示端）
```json
{ "type": "playlistStart", "listId": "pl-xxxx",
  "playlist": [{ "url": "...", "fileName": "a.jpg", "mediaType": "image" }],
  "interval": 5, "loop": true, "announceName": false, "temp": false,
  "resumeIndex": 0 }
```
`resumeIndex` 仅重连恢复时携带。

### playlistProgress（显示端 → 服务端 → 控制端）
```json
{ "type": "playlistProgress", "displayId": "display-xxx",
  "listId": "pl-xxxx", "index": 3, "total": 20,
  "state": "playing|paused|finished|stopped", "fileName": "a.jpg" }
```

### playlistControl（控制端 → 服务端 → 显示端）
```json
{ "type": "playlistControl", "displayIds": ["display-xxx"],
  "action": "pause|resume|next|prev|stop|jump", "index": 5 }
```

### 响应（服务端 → 控制端）
- `playlistStarted`：{listId, total, displayIds}
- `playlistError`：{message}

## 音频与睡眠手动切换补充

- `audio` 与 image/video/gif/html 一样纳入播放列表；音频自然结束后等待 interval 再切换。
- 自动定时器或媒体 ended 回调在睡眠态触达 `playCurrentItem()` 时继续拦截，不推进索引、不排队。
- 控制端手动发送 `playlistControl(next)` 时，显示端先 `activateTemporarily()` 进入 60 秒 active，再执行 `playlistNext()`。
- 显示端实时回传当前 `fileName`；控制端刷新后从 `displayState.currentPlaylist` 恢复当前项，临时批量只保留轻量元数据并显示文件名占位。

## 2026-09-24 图片切换与 TTS 协调

批量图片自动或手动进入下一张时，显示端只替换图片来源。`showMedia()` 只在离开视频、音频或对应元素仍持有来源时清理该媒体元素，不再对空音视频元素重复执行 `pause()` 和 `load()`，避免 WebView 在纯图片切换时触发音频焦点波动。

TTS 恢复仅在当前语音元素确实暂停、尚未结束时有限重试；焦点回调不应对正在播放的语音重复调用 `play()`。视频和音频项仍按原规则释放旧资源，批量文件名播报开关及播放列表间隔保持原语义。

## 视频循环边界

- 批量播放 video 项时 `playCurrentItem()` 设置 `mediaVideo.loop=false`，由 `ended` 等间隔切换下一项。
- 单媒体或重连恢复入口 `showMedia()` 在 URL/base64 video 分支设置 `mediaVideo.loop=true`，保证批量播放结束后恢复单视频循环。

## 打断规则

- 服务端：mediaBatch/media 发送单媒体前清除目标显示端 currentPlaylist（config 同步）
- 显示端：收到单媒体消息（else 分支）先 stopPlaylist() 再 showMedia
- playlistControl 在列表已被打断后无效（playlistState 为 null 直接忽略）

## 相关文件

| 文件 | 说明 |
|------|------|
| src/apps/web-mediacenter/modules/media/playlist-app-service.js | PlaylistManager 列表生成/排序/洗牌 |
| src/apps/server/boot/server-app.js | playlistRequest/Control/Progress 处理、持久化、重连恢复、打断 |
| src/apps/web-mediacenter/ui/public/display.html | 显示端批量播放循环 |
| src/apps/web-mediacenter/ui/public/js/websocket.js | sendPlaylistRequest/Control、进度消息处理 |
| src/apps/web-mediacenter/ui/public/js/media-library.js | 文件夹批量按钮、模式设置框、进度面板 |
| src/apps/web-mediacenter/ui/public/js/upload.js | 裁剪区多文件/文件夹批量上传 |
| src/apps/web-mediacenter/ui/public/css/upload.css | 设置框与进度面板样式 |
| tests/playlist-app-service.test.js | PlaylistManager 单元测试 |

## 重连播放进度补充

- 非临时列表持久化当前索引、当前 video/audio 项的 `currentTime`/`duration` 和 `playing/paused` 状态。
- 重连补发 `playlistStart` 时携带 `resumeIndex`、`resumeTime`、`resumeState`。
- 显示端在媒体 `loadedmetadata` 后恢复时间；暂停列表恢复后保持暂停，播放列表从缓存位置继续。
- 图片批量仍按当前索引恢复；HTML 滚动位置不改变本次既有语义。

## 显示端身份与控制端切换隔离

- `currentPlaylist` 持久化以稳定 `displayId` 为键，IP 只作为旧数据迁移线索，避免 `127.0.0.1` Agent 与真实显示端状态混用。
- 显示端重连时先发送 `restoreState` 恢复通用显示设置，再发送 `playlistStart` 恢复列表断点。
- 控制端切换显示端时先清理旧批量 UI；新显示端 `currentPlaylist` 存在时重绘，不存在时隐藏批量面板。

### 夸克分享逐目录播放

夸克库批量播放按深度优先逐目录扫描，当前目录有媒体时立即播放，播完后读取下一个目录。目录和文件按当前目录排序；随机模式只在目录内洗牌。每次进入目录读取最新内容，已访问目录的变更在循环的下一轮发现；空目录跳过，一整轮没有媒体时停止。播放状态和遍历位置按显示端保存以支持重连。已删除的文件依现有媒体加载失败逻辑跳过。

### B 站视频文件夹批量播放

B 站视频标签提供当前文件夹批量播放入口，未分类也可播放。服务端根据已保存的分类关系生成列表，保留分集；支持标题或加入顺序排序、随机、循环及既有播放控制。每个视频优先使用 DASH，失败时回退 MP4，仍不可用则跳过。列表是开始播放时的快照，分类变化在下次开始播放时生效。

### B 站收藏列表

B 站 `list/ml` 收藏列表可以作为单个链接加入分类或直接播放，播放时重新读取公开列表并按资源顺序展开分集，循环期间使用本次读取的快照。默认单次批量最多 500 项；超限或列表无法读取时给出错误，不静默截断。暂不支持私密列表和其他类型列表。

收藏列表卡片可打开查看其视频分集与封面，单项可播放或复制链接，并可返回分类、重试加载失败的列表或批量播放整个列表。每次打开都重新读取，离开或切换分类后忽略已过期的响应。

### 媒体地址回退

播放列表中的图片、视频和音频沿用单媒体的直连及备用代理流程；直连失败先使用备用地址，所有地址失败后再按原有间隔切换。

## 2026-11-21 图片批量无闪烁切换与预加载

- 切换图片时若屏幕上已有正在展示的图片，显示端保持原 `mediaImage` 画面不动，在后台通过 [display-image-preloader.js](../../src/apps/web-mediacenter/ui/public/js/display-image-preloader.js) 尝试直连地址与 `fallbackUrl` 备用代理并等待图像解码就绪，避免修改 `mediaImage.src` 后下载解码期间露出 `#mediaContainer` 背景及光晕。
- 新图片就绪后先将上一帧同位绘制到绝对定位垫底画布 `#mediaImageHold`，待 `mediaImage` 切换并完成适配/裁剪/旋转排版后再撤除垫底画布，避免即便遇 `no-store` 响应或重排时闪出背景。
- 播放列表当前图片加载就绪且非暂停、非睡眠态时，自动在后台按 `directUrl -> fallbackUrl` 预加载下一张图片（支持列表 `loop` 回绕）；图片加载期间不提前启动 `interval` 切页定时器，等新图真正上屏就绪或所有候选地址均失败后再唯一调度下一项，避免慢网吞噬展示时长或重复定时器。
- 每次切项、暂停、恢复、上一张/下一张/跳转、新列表替换或切入非图片媒体时，通过递增 `mediaLoadSequence` 与取消预加载立即作废旧异步加载结果，并确保不误把旧图宽高作为新项尺寸上报。

## 2026-12-08 批量 WebP 播完后切换

- 动态 WebP 播放一轮后停在末帧，等待列表间隔再切图。图片文件内的循环次数与列表的循环设置分别处理。
- 显示端读取当前及下一张 WebP，复用现有的直连与代理地址。只调整显示副本的循环次数，媒体来源文件保持原样。
- 静态图按列表间隔切换。地址限制导致动画字节不可读时，使用普通图片播放流程。
