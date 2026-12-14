# 批量播放模式实现文档

## 概述

批量播放模式实现"文件夹级播放列表 + 显示端本地自循环"：服务端生成完整播放列表一次性下发，显示端按序播放（图片按间隔、视频播完+间隔、支持循环），上报进度并接受控制端干预。临时模式通过 base64 中转同样支持批量。

## 1. PlaylistManager 模块

### URL 列表请求

```text
playlistUrlRequest 到达时:
    拒绝 temp=true；验证 urls 是 1 至 10000 项数组
    对每项验证 url 为无凭据的绝对 HTTP(S) 地址，长度不超过 16384
    验证 mediaType 为 image、gif、video、audio、html 或 text
    保留输入顺序，生成 {url, fileName, mediaType}；text 可带 plain/markdown format
    不下载媒体，复用普通 playlistStart、循环、进度、控制与非临时状态恢复
    无效项整体返回 playlistError；不可因过滤而静默漏项
```

### playlist-app-service.js

```
常量 MEDIA_TYPES = ['image', 'video', 'gif', 'html']

类 PlaylistManager:
    属性:
        manager: 媒体库管理器（注入）

    方法:
        _sortPlaylist(items, mode, sortBy, direction):
            如果 mode === 'random':
                返回 _shuffle(items)
            dir = direction === 'desc' ? -1 : 1
            返回 items 排序:
                如果 sortBy === 'time':
                    cmp = modifiedTime 差值
                否则:
                    cmp = name.localeCompare
                返回 cmp * dir

        _shuffle(arr):
            Fisher-Yates 洗牌，返回新数组

        async buildFromLibrary(libraryId, path, {recursive, mode, sortBy, direction}):
            all = []
            queue = [path]
            循环直到 queue 空:
                dir = queue.shift()
                items = await manager.list(libraryId, dir)
                遍历 items:
                    如果 type === 'folder':
                        如果 recursive: queue.push(item.path)
                    否则如果 mediaType ∈ MEDIA_TYPES:
                        all.push(item)
            sorted = _sortPlaylist(all, ...)
            返回 sorted 映射为 {url, fileName: name, mediaType}

        buildFromTemp(files, {mode, sortBy, direction}):
            sorted = _sortPlaylist(files, ...)
            返回 sorted 映射为 {data, fileName: name, mediaType, mimeType}
```

## 2. 服务端消息处理 (server-app.js)

### 初始化

```
const { PlaylistManager } = require('../../web-mediacenter/modules/media/playlist-app-service');
const playlistManager = new PlaylistManager(mediaLibraryManager);
```

### playlistRequest（控制端 → 服务端）

```
处理 'playlistRequest':
    异步执行:
        displayIds = data.displayIds
        如果空: 回复 playlistError '没有可用的显示端'
        如果 data.temp:
            playlist = playlistManager.buildFromTemp(data.files, {mode, sortBy, direction})
        否则:
            playlist = await playlistManager.buildFromLibrary(libraryId, path, {recursive, mode, sortBy, direction})
        如果 playlist 空: 回复 playlistError '没有可播放的媒体文件'
        listId = 'pl-' + 时间戳 + 随机
        startData = {listId, playlist, interval, loop, announceName}
        遍历 displayIds:
            dd = displayClients.get(id)
            如果 dd 存在:
                如果非 temp:
                    dd.state.currentPlaylist = {startData, index: 0, state: 'playing'}
                    config.updateDisplayStateById(displayId, ip, {currentPlaylist})
                sendToDisplay(id, {type: 'playlistStart', ...startData, temp})
        ws.send(playlistStarted)
    异常: logError + 回复 playlistError
```

### playlistControl（控制端 → 服务端 → 显示端）

```
处理 'playlistControl':
    遍历 displayIds:
        sendToDisplay(id, {type: 'playlistControl', action, index})
        如果 action === 'stop' 且 dd.state.currentPlaylist:
            dd.state.currentPlaylist = null
            config.updateDisplayStateById(displayId, ip, {currentPlaylist: null})
```

### playlistProgress（显示端 → 服务端）

```
处理 'playlistProgress':
    如果 displayData.state.currentPlaylist:
        更新 index/state
        如果 state ∈ {finished, stopped}:
            currentPlaylist = null，config 同步清除
        否则:
            config.updateDisplayStateById(displayId, ip, {currentPlaylist})
    broadcastToControls({displayId, type:'playlistProgress', listId, index, total, state,
        fileName, url, mediaType, width, height})
    说明: url/mediaType 供控制端裁剪预览区跟随；width/height 为显示端实际播放
          尺寸（临时模式控制端无数据时依赖此尺寸），媒体加载完成后
          loadedmetadata/load 补报一次带尺寸进度，暂停期间补报保持 paused
```

### 单媒体打断

```
mediaBatch / media 分支发送前:
    如果 dd.state.currentPlaylist:
        dd.state.currentPlaylist = null
        config.updateDisplayStateById(displayId, ip, {currentPlaylist: null})
```

### 重连恢复

```
显示端重连时:
    如果 savedState 存在:
        ws.send(restoreState)
    如果 savedState.currentPlaylist 存在:
        ws.send(playlistStart, ...startData,
            resumeIndex: currentPlaylist.index,
            resumeTime: currentPlaylist.currentTime,
            resumeState: currentPlaylist.state)

状态键规则:
    以稳定 displayId 读写 displayStates
    clientIP 只用于旧状态一次性迁移、日志和设备事件

控制端切换显示端:
    清理旧批量面板和预览缓存
    发送 getState(newDisplayId)
    如果 state.currentPlaylist 存在:
        按新显示端当前项绘制批量面板
    否则:
        隐藏全部批量面板
```

## 3. 显示端批量播放循环 (display.html)

### 状态

```
playlistState = null   // {listId, playlist, interval(ms), loop, index, timer, videoEndedHandler, active}
savedAutoTts = null    // 原始 autoTtsEnabled 备份
```

### 函数

```
stopPlaylist():
    如果 playlistState 为空: 返回（幂等）
    active = false
    清除 timer
    移除 video ended 监听
    如果 savedAutoTts 非空: autoTtsEnabled = savedAutoTts
    playlistState = null

handlePlaylistStart(data):
    stopPlaylist()
    savedAutoTts = autoTtsEnabled
    autoTtsEnabled = data.announceName
    如果 playlist 空: stopPlaylist 返回
    resumeIndex = 夹取到 [0, len-1]
    playlistState = {...}
    playCurrentItem()

playCurrentItem():
    如果非 active: 返回
    item = playlist[index]
    构建 mediaData (url 或 base64 类型)
    showMedia(mediaData)

showMedia 图片切项与 TTS 协调修正:
    记录 previousMediaType 和 nextMediaType
    只有上一项为 video 或视频元素仍有有效来源时才 pause、清空来源、load 视频元素
    只有上一项为 audio 或音频元素仍有有效来源时才 pause、清空来源、load 音频元素
    图片切图片时只替换图片来源，不重置隐藏的音视频元素
    继续更新文件名、播放列表进度和按需播报文件名

TTS 恢复:
    收到 pause、waiting、stalled 或音频焦点回调时，先确认当前 TTS 元素确实 paused
    若已在播放，则不安排重试，也不再次调用 play
    新 TTS 音源首次启动仍调用 play；暂停且音源未结束时有限次数重试

showMedia 的 html 媒体分支（display.html）:
    隐藏 img/video，显示 iframe#mediaHtml（铺满、pointer-events:none）
    旋转适配: transform 跟随 rotate(); 90/270° 时宽高互换（100vh × 100vw）并
        top/left 保持 0（清除会让元素回到 flex 静态位置）+ 
        translate(50vw,50vh) translate(-50%,-50%) rotate(deg) 先旋转后平移到视口中心
    非 html 媒体分支: stopHtmlScroll + 隐藏 iframe（清空 src/srcdoc），html 切回图片/视频时清理

applyCrop 的 html 分支（applyHtmlCrop）:
    仅 currentFit === 'crop' 时生效；其他适配方式（contain/cover/height/width）还原 applyRotation 默认铺满
    默认全屏（crop≈100%×100% 且 x/y≈0）: 恢复 applyRotation 基准变换
    否则: scale = max(100/width, 100/height)
        transform = [居中平移] rotate(deg) translate(-cx%,-cy%) scale(s) translate(cx%,cy%)
        （cx,cy 为裁剪框中心；裁剪框区域放大后覆盖铺满屏幕）
    旋转 90/270 时宽高互换（100vh × 100vw）

上传端裁剪预览（crop.js）:
    showPreview html 分支: 不预览 html 内容，显示占位框（#cropPreviewPlaceholder，
        16:9 矩形模拟屏幕；90/270° 切换 9:16 竖矩形并 rotate，与显示端宽高互换一致）
        + 初始化裁剪框为全屏（data={x:0,y:0,width:100,height:100}），拖拽实时缩放显示端
    _applyRotationClass: 旋转类统一作用于 img/video/占位框
    裁剪框拖拽/缩放: html 时基于占位框 rect（媒体不可见且占位框显示时 fallback 占位框），
        其他情况 fallback 容器 rect
    mediaType === 'html':
        url 且扩展名 .mhtml:
            // Chromium 无法直接渲染 mhtml（导航 ERR_ABORTED），需转换
            fetch(url) -> mhtmlToHtml() -> iframe.srcdoc = 转换后 HTML
        url 其他: iframe.src = url
        base64: 解码 -> iframe.srcdoc
    onload -> startHtmlScroll(iframe, htmlScroll)（分页/平滑 + 循环开关）
    htmlScroll 缺省/null 时沿用 currentHtmlScroll 记忆；指定则更新记忆
    temp 上报不含宽高

handleControl 'play'（播放/暂停按钮）:
    html 显示中: value=true → startHtmlScroll 恢复滚动（当前位置继续）;
              value=false → stopHtmlScroll 暂停滚动（滚动位置保留）
    其他: 视频 play/pause 照常
进度上报定时器在 startHtmlScroll 启动 / stopHtmlScroll 清理（暂停时停止上报，恢复继续）

handleControl 'htmlScroll'（控制端显示面板实时切换）:
    currentHtmlScroll = data.value
    如果 html 显示中: startHtmlScroll(mediaHtml, currentHtmlScroll) 立即重启滚动

控制端发送 html 不弹滚动设置（显示面板「HTML 模式」按钮弹面板设置，
    见 controls.js showHtmlModePanel）; htmlScroll 缺省 → 显示端沿用记忆

html 播放进度上报（display.html reportHtmlProgress，每 1s）:
    htmlProgress { scrollProgress(0-100), scale(裁剪缩放倍数), mode, loop }
    控制端: 进度条显示滚动比例，文本显示「缩放 Nx · 滚动 N%」
    currentHtmlScale 在 applyHtmlCrop 更新（无裁剪=1）
    控制端标记 window.currentHtmlPlaying（htmlProgress=true / videoProgress=false）

进度条拖动同步（控制端拖动 → 显示端滚动）:
    控制端 updateProgress: currentHtmlPlaying 时 sendControl('htmlScrollTo', 0-100)
    显示端 handleControl 'htmlScrollTo': html 显示中 scrollTo(0, value% × (scrollHeight-clientHeight))

startHtmlScroll(iframe, htmlScroll):
    opts = htmlScroll || {}; mode = opts.mode === 'loop' ? 'smooth' : (opts.mode || 'page')
    loop = opts.loop || opts.mode === 'loop'   // 兼容旧消息
    内容不溢出（scrollHeight <= clientHeight）: 不滚动
    mode === 'page': 每 pageInterval 秒 scrollBy(0, 视口高); 到底时 loop ? 回顶继续 : 停止
    mode === 'smooth': rAF 匀速 scrollBy; 到底时 loop ? 回顶继续 : 停止

mhtmlToHtml(text):
    解析 multipart/related boundary
    各 part:
        content-type text/html -> 主文档（base64/quoted-printable 解码，charset 支持 utf-8/gbk）
        其他 part（Content-Location/Content-ID）-> 资源表:
            解码后转 base64 data URI
    主文档引用重写: src/href/url() 与资源表匹配（支持 cid: 前缀）-> data: URI
    如果 mediaType === 'video':
        mediaVideo.loop = false      // 批量不循环当前项；单媒体入口 showMedia 会恢复 true
        添加一次性 ended 监听: 移除监听 -> timer = setTimeout(next, interval)
        设置 onerror: 加载失败 -> 等间隔后 next
    否则如果 mediaType === 'audio':
        mediaAudio.loop = false
        添加一次性 ended 监听: 移除监听 -> timer = setTimeout(next, interval)
        设置 onerror: 加载失败 -> 等间隔后 next
    否则如果 mediaType === 'html':
        设置 onerror -> 等间隔后 next
        timer = setTimeout(next, interval)
    否则（image / gif）:
        标记 ps.imageLoadingIndex = itemIndex
        注入 onImageReady / onImageError 回调到 mediaData
        showMedia(mediaData, true, ps.paused, resumeTime)
        onImageReady:
            校验 playlistState === ps 且 active 且 index === itemIndex
            清除 imageLoadingIndex
            补报带真实宽高的 playlistProgress
            若未暂停且非睡眠: 唯一调度 timer = setTimeout(next, interval) 并预加载下一张图片
        onImageError:
            校验 playlistState === ps 且 active 且 index === itemIndex
            清除 imageLoadingIndex
            若未暂停且非睡眠: 唯一调度 timer = setTimeout(next, interval) 并预加载下一张图片
    发送 progress(playing/paused)（图片仍在后台加载时不携带旧图宽高）

showMedia 图片无闪烁切换与预加载 (display-image-preloader.js + display.html):
    canHoldCurrentImage = 前一项为 image/gif 且 mediaImage 当前可见且已完整加载
    如果 canHoldCurrentImage:
        保持原 mediaImage 不变，不立即修改 mediaImage.src
        调用 DisplayImagePreloader.consumeOrLoad(listId, index, data, loadSequence):
            优先命中同 listId/index/url/fallbackUrl 的预加载缓存
            否则后台 Image 按 directUrl -> fallbackUrl 回退加载并等待 decode()
            若 loadSequence != mediaLoadSequence: 丢弃结果直接返回
            就绪后:
                将当前 mediaImage 像素同步绘制到同位绝对定位画布 mediaImageHold 垫底
                mediaImage.style.visibility = 'hidden' 并写入已验证的 resolvedUrl
                mediaImage onload + decode() 后:
                    校验 loadSequence == mediaLoadSequence
                    调用 restartDynamicFitAfterMediaLoad() 应用适配/裁剪/旋转
                    恢复 mediaImage.style.visibility = '' 并隐藏 mediaImageHold
                    触发延迟的 tempMediaInfo 与 onImageReady
            若直连和 fallbackUrl 均失败:
                校验 loadSequence == mediaLoadSequence
                隐藏 mediaImageHold 并恢复 visibility
                触发 onImageError
    否则（无旧图可留，例如首张图或从视频/HTML/文本切来）:
        直接挂载到 mediaImage（setMediaSourceWithFallback 或 base64 src）
        onload/onerror 后校验 loadSequence 并触发适配与 onImageReady / onImageError

prefetchNextPlaylistImage(ps):
    若 ps 非 active 或 paused 或 isSleepPaused(): 返回
    计算 nextIndex（含 loop 回绕，单项目且仅一张不自预加载）
    若 nextItem 为 url 类型且为 image/gif:
        调用 DisplayImagePreloader.prefetchNext({ listId, index: nextIndex, item: nextItem })
        按 directUrl -> fallbackUrl 后台加载并 decode()，供切项直接命中

批量 WebP 一轮播放:
    从文件名、媒体 MIME 或媒体地址（含代理参数）识别 WebP
    预加载时只读取 WebP 字节，复用现有备用代理与在途请求
    校验 RIFF/WEBP 分块并累加 ANMF 帧时长（Chromium 将 0～10 毫秒按 100 毫秒播放）
    若为动图: 仅在显示副本中将 ANIM 循环次数设为 1
    切到该项时创建新的对象地址，让显示图从首帧开始播放
    当主图可见: 下一项等待时间 = 本轮剩余时间 + interval
    暂停时清除切图计时，恢复时重新等待剩余动画时间与 interval
    若读取字节失败: 沿用原图加载及普通 interval；静态图的动画时间为 0

playlistNext():
    如果非 active: 返回
    如果 index+1 >= length:
        如果 loop: index = 0, playCurrentItem()
        否则: finishPlaylist()
    否则: index++, playCurrentItem()

playlistPrev():
    index = index-1 < 0 ? (loop ? length-1 : 0) : index-1
    playCurrentItem()

playlistJump(index):
    越界返回
    index 赋值, playCurrentItem()

playlistPause():
    ps.paused = true
    清除 timer
    取消后台预加载 prefetch
    如果 videoEndedHandler 存在: 移除监听 + mediaVideo.pause()
    如果 audioEndedHandler 存在: 移除监听 + mediaAudio.pause()
    清除图片/音视频临时失败切项回调
    发送 progress(paused)

playlistResume():
    ps.paused = false
    如果视频正在播放状态 (timer/handler 均空): mediaVideo.play + 重建 ended 监听
    否则如果音频正在播放状态: mediaAudio.play + 重建 ended 监听
    否则如果为图片项且 ps.imageLoadingIndex === ps.index（仍在加载中）:
        等待当前图片加载完成后由 onImageReady/onImageError 启动唯一 timer 与下一张预加载
    否则:
        清除残留 timer，重新设置 timer = setTimeout(next, interval)
        若是图片项则触发下一张预加载，若是 html 项则继续滚动
    发送 progress(playing)

finishPlaylist():
    记录 info
    清理 timer/ended 监听/恢复 autoTtsEnabled
    playlistState = null
    发送 progress(finished)

handlePlaylistControl(data):
    如果 playlistState 为空: 返回
    switch action:
        pause -> playlistPause
        resume -> playlistResume
        next -> playlistNext
        prev -> playlistPrev
        jump -> playlistJump(data.index)
        stop -> 记录 info, stopPlaylist(), 发送 progress(stopped)
```

### 消息接入

```
WS onmessage:
    'playlistStart' -> handlePlaylistStart + ack
    'playlistControl' -> handlePlaylistControl + ack
    else（单媒体）-> stopPlaylist() + showMedia(data) + ack
```

## 4. 控制端 (websocket.js / media-library.js / upload.js)

### websocket.js

```
sendPlaylistRequest(payload):
    displayIds = DisplayList.getSelectedDisplayIds()
    如果空: toast 提示，返回 false
    发送 {type: 'playlistRequest', ...payload, displayIds}
    返回 true

sendPlaylistControl(displayIds, action, index):
    发送 {type: 'playlistControl', displayIds, action, index}

handleMessage:
    'playlistProgress' -> MediaLibrary.renderPlaylistPanel(data)
        renderPlaylistPanel 内同步: 媒体库面板/显示控制界面/快捷面板 + updateCropPreview
        updateCropPreview:
            媒体库模式（有 url）: Crop.showPreview(url, mediaType)
            临时模式: 优先用控制端缓存 base64（tempPlaylistFiles[index]）dataURL 预览
            控制端刷新缓存丢失: 显示占位提示（第 x/y 项 · 文件名 · 显示端回传宽x高）
            去重: _lastCropPreviewUrl 相同则不更新
    'playlistError' -> toast 错误
    'playlistStarted' -> toast 已发送
```

### media-library.js

```
showPlaylistSettingsDialog({title, hideRecursive, onConfirm}):
    创建模态框:
        扫描范围 radio（hideRecursive 时隐藏）
        间隔时间 number（默认 5）
        播放模式 radio: 顺序/随机（默认顺序）
        排序方式 radio: 按文件名（默认）/按时间
        播放方向 radio: 正序/反序
        循环播放 checkbox（默认勾选）
        播报文件名 checkbox（默认不勾选）
    随机模式选中时排序/方向行置灰禁用
    确认 -> 收集 settings 传给 onConfirm

showBatchPlayDialog(folderPath):
    显示设置框
    确认 -> sendPlaylistRequest({libraryId, path: folderPath, ...settings})

入口（upload.html）:
    - 文件夹项右侧「批量播放」按钮 -> showBatchPlayDialog(item.path)
    - 工具栏「批量播放当前文件夹」按钮 -> showBatchPlayDialog(MediaLibrary.currentPath)（支持根目录）

ensurePlaylistPanel():
    动态创建媒体库进度面板（无则建）
    （插入到 mediaLibraryContent 之前）

renderPlaylistPanel(info):
    同步更新三处:
        renderMediaLibraryPanel: 媒体库进度面板（动态创建）
        renderDisplayControlPanel: 显示控制界面 #displayPlaylistStatus
        renderFloatingControlPanel: 快捷控制面板 #floatingPlaylistStatus
    每处: stopped/finished -> 隐藏
    否则显示: "第 x/y 项 · 文件名 · 播放中/已暂停"
    切换暂停/继续按钮文案（dataset.action 记录 pause/resume）

controlPlaylist(action, btn):
    toggle -> 根据按钮 dataset.action 转 pause/resume
    sendPlaylistControl(displayIds, action)

### 重连播放进度

```
config 中每显示端非临时 currentPlaylist:
    startData: 原播放列表配置
    index: 当前索引
    state: playing | paused
    currentTime: 当前项 video/audio 播放秒数
    duration: 当前项 video/audio 总秒数

显示端重连:
    如果 savedState.currentPlaylist:
        ws.send(playlistStart, ...startData,
            resumeIndex: currentPlaylist.index,
            resumeTime: currentPlaylist.currentTime,
            resumeState: currentPlaylist.state)

显示端 handlePlaylistStart(data):
    resumeIndex = 夹取到合法索引
    resumeTime = 非负有限数，否则 0
    paused = data.resumeState === paused
    playlistState = {..., index: resumeIndex, paused, resumeTime}
    playCurrentItem({allowPausedLoad: true, resumeTime})

显示端 playCurrentItem(options):
    showMedia(currentItem, true, playlistState.paused, options.resumeTime)
    video/audio loadedmetadata 后设置 currentTime 并上报实际 duration
playlistProgress 携带 currentTime/duration
```

### upload.js（临时模式批量）

```
handleDroppedFiles(dataTransfer):
    entries = webkitGetAsEntry 列表
    如果含目录: 递归收集所有文件（collectDir/collectFile）
    否则: 收集 dataTransfer.files
    单文件 -> sendTempFile（原有）
    多文件 -> showBatchTempUpload

prepareTempFiles(files):
    总大小 > 350MB -> toast 提示，返回 null
    逐文件: fileToBase64 + getMediaDimensions
    返回 [{name, data, mediaType, mimeType, modifiedTime, width, height}]

showBatchTempUpload(files):
    MediaLibrary.showPlaylistSettingsDialog({hideRecursive: true})
    确认 -> sendPlaylistRequest({temp: true, files: items, ...settings})
```

## 5. 持久化结构

```
config 中每显示端状态:
    currentPlaylist: {
        startData: {listId, playlist, interval, loop, announceName},
        index: 当前索引,
        state: 'playing' | 'paused',
        currentTime: 当前项 video/audio 播放秒数,
        duration: 当前项 video/audio 总秒数
    }
    仅非临时列表持久化；临时列表仅在显示端连接对应的服务端内存中保留轻量元数据
```

控制端刷新恢复:
    displayState.currentPlaylist 存在时
    item = currentPlaylist.startData.playlist[currentPlaylist.index]
    MediaLibrary.renderPlaylistPanel({listId, index, total, state, ...item})
    临时列表只读取 fileName/mediaType/url/尺寸元数据，不读取或传输 base64

## 6. 音频与睡眠手动 next

```text
MEDIA_TYPES = image/video/gif/html/audio

playCurrentItem():
    若 isSleepPaused(): return
    audio 项绑定 mediaAudio.ended
    ended 后 timer = setTimeout(playlistNext, interval)

handlePlaylistControl({action: 'next'}):
    activateTemporarily()       // 只有用户手动 next 触发主动唤醒
    playlistNext()

自动 timer/ended 在睡眠态:
    仍由 playCurrentItem 的 sleep 守卫拦截
    不修改 playlistState.index，不产生待执行队列
```

## 夸克分享按目录增量播放

```text
夸克播放请求:
    创建遍历游标(root, stack=[root], recursive, loop, 排序和媒体筛选)
    重复读取 stack 顶部目录并按名称排列子目录、压栈
    过滤并排序当前目录媒体；首个非空目录立即下发，保存剩余游标
显示端播放到当前批次末尾:
    发送 playlistNeedNext(listId)，等待服务端响应
服务端验证显示端和 listId，并按游标继续读取下一个非空目录
    目录消失时跳过；其他读取错误返回明确错误，不推进游标
    栈空且循环时从根重新扫描一轮；整轮无媒体时结束，避免空循环
    保存当前批次及游标后下发 playlistStart；游标独立保存在各显示端状态
显示端停止或替换播放列表时，失效异步扫描结果
显示端重连使用保存的当前批次、索引及游标恢复
```

### B 站文件夹批量播放

```text
控制端选择 B 站文件夹并点击批量播放:
  打开现有播放设置，确认后发送 playlistRequest(libraryType=bilibili, folderId, 设置)
服务端收到请求:
  校验文件夹存在；从已保存视频及分类关系筛选当前文件夹（空 ID 为未分类）
  按标题或加入顺序排序，或随机打乱；为每项生成服务器 DASH 与 MP4 地址
  复用现有播放列表的下发、进度、控制和重连机制
显示端播放每一项:
  尝试 DASH；失败时尝试 MP4；仍失败则等待间隔并播放下一项
  播放结束后等待间隔再切换，遵守暂停、循环和手动切换
```

### B 站收藏播放列表

```text
识别 bilibili.com/list/ml数字，忽略链接中当前选中视频参数并保存规范列表 URL
加入列表:
  查询 B 站公开收藏列表，保存列表标题与封面；沿用现有分类、移动、复制及移除
播放单个列表或当前文件夹:
  每次重新读取列表，逐页获取视频；按列表顺序展开每个视频的全部分集
  无效资源跳过；获取失败或超过 500 播放项时返回明确错误，不下发不完整列表
  转换为既有 DASH/MP4 播放项并沿用批量播放控制
```

### 浏览 B 站收藏列表

```text
点击收藏列表卡片或“打开”:
  进入列表视图并显示加载中，向服务端请求列表内容
服务端校验列表 URL 并重新读取公开列表:
  返回标题、封面及每个视频分集的 BV、页码和标题，或返回错误
控制端只接受当前打开列表的最新请求结果:
  显示视频封面和分集，可单独播放、复制链接或批量播放整个列表
  返回分类或切换分类后忽略过期响应；失败时可重试
```
# 播放列表媒体地址回退

```text
播放列表项加载失败时：
  先调用媒体元素已有的错误处理，尝试跨域重试或备用地址
  如果已经开始重试，则等待重试结果，保留当前播放项
  否则按原来的间隔调度下一项（暂停状态不自动切换）
图片原有的定时切换保持有效；不要为一次失败重复安排定时器
```
