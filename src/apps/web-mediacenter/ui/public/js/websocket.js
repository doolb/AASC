// 临时 render 刷新诊断默认关闭，保留埋点便于后续现场需要时重新开启。
const WEBSOCKET_RENDER_REFRESH_DIAGNOSTICS_ENABLED = false;
const CONTROL_REMOTE_CONFIG_HANDLERS = Object.freeze({
    serverLlmConfig: data => window.ServerLlmSettings?.apply(data),
    serverLlmBenchmarkStatus: data => window.ServerLlmSettings?.applyBenchmark(data.benchmark || data),
    gpuInferenceConfig: data => window.GpuInferenceSettings?.apply(data),
    gpuInferenceConfigs: data => window.GpuInferenceSettings?.applyAll(data),
    gpuInferenceStatus: data => window.GpuInferenceSettings?.applyStatus(data),
    taskMediaSources: data => window.MediaLibrary?.handleTaskMediaSources(data),
    bilibiliDownload: data => window.MediaLibrary?.handleBilibiliDownload(data),
    quarkDirectoryDownload: data => window.MediaLibrary?.handleQuarkDirectoryDownload(data),
    playlistCacheStatus: data => { window.MediaLibrary?.handleQuarkCacheProgress(data); if (data.status === 'error') window.showToast?.('视频缓存失败：' + data.message, 'error'); },
    shareFolders: data => window.MediaLibrary?.handleShareFolders(data),
    shareFoldersError: data => window.showToast?.(data.message || '文件夹操作失败', 'error'),
    taskMediaCollections: data => window.MediaLibrary?.handleTaskMediaCollections(data),
    taskMediaAddResult: data => window.MediaLibrary?.handleTaskMediaAddResult(data),
    taskMediaCollectionsError: data => window.showToast?.(data.message || '媒体分类操作失败', 'error'),
    bilibiliList: data => window.MediaLibrary?.handleBilibiliList(data),
    bilibiliCollection: data => window.MediaLibrary?.handleBilibiliCollection(data),
    bilibiliListError: data => window.showToast?.(data.message || 'B站视频操作失败', 'error'),
    autoBlackBordersConfig: data => window.Controls?.handleAutoBlackBordersConfig?.(data),
    chat2apiRemoteLoginConfig: data => window.Chat2APIRemoteLogin?.handleConfig(data),
    chatProfilesConfig: data => window.Chat?.handleProfilesConfig(data),
    piDependencyStatus: data => window.Chat?.handlePiDependencyStatus(data),
    displayTtsBackgroundOpacityConfig: data => window.Settings?.handleTtsBackgroundOpacityConfig(data),
    displayTtsBackgroundOpacityConfigError: data => window.Settings?.handleTtsBackgroundOpacityConfigError(data),
    controlThemeChanged: data => window.UiTheme?.applyRemoteTheme(data.theme),
    serverPortConfig: data => window.Settings?.handleServerPortConfig(data),
    serverPortConfigError: data => window.Settings?.handleServerPortConfigError(data),
    // 代理配置驱动设置面板代理列表、B 站下拉框与任务页签下拉框。
    userMediaCaptureToken: data => data.error ? window.showToast?.(data.error, 'error') : window.prompt('油猴采集凭据，请复制并在油猴脚本设置中粘贴', data.token),
    webProxyConfig: data => window.MediaLibrary?.handleWebProxyConfig?.(data),
    webProxyConfigError: data => window.MediaLibrary?.handleWebProxyConfigError?.(data)
});

const WebSocketManager = {
    ws: null,
    // 重启基准属于当前页面实例，不能由其他同源页面的存储写入覆盖。
    observedServerStartTime: null,
    serverReloadRequested: false,
    // 临时诊断：统计服务端 displayList 消息，和 DeviceList.render 日志对照刷新来源。
    _displayListDebug: {
        windowStartedAt: 0,
        count: 0,
        displayIds: []
    },
    
    connect() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/control`;
        
        this.ws = new WebSocket(wsUrl);
        
        this.ws.onopen = () => {
            console.log('WebSocket 连接成功');
            window.ControlTtsVoices?.handleConnected();
            window.ControlChatModelTier?.handleConnected();
            window.Chat2APIControl?.handleDoubaoWebViewConnected();
            if (window.Chat) {
                window.Chat.onWebSocketOpen();
            }
            if (window.DeviceList) {
                const host = window.location.hostname || '127.0.0.1';
                const port = window.location.port || '8081';
                window.DeviceList.setServerInfo(host, port);
            }
            this.ws.send(JSON.stringify({ type: 'getConversationConfirmationConfig' }));
            void window.MediaLibrary?.refreshQuarkDirectoryDownload?.();
            void window.MediaLibrary?.refreshBilibiliDownload?.();
            this.ws.send(JSON.stringify({ type: 'bilibiliListGet' }));
            this.ws.send(JSON.stringify({ type: 'shareFoldersGet' }));
            this.ws.send(JSON.stringify({ type: 'taskMediaCollectionsGet' }));
        };
        
        this.ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                this.handleMessage(data);
            } catch (e) {
                console.error('解析消息失败:', e);
            }
        };
        
        this.ws.onclose = () => {
            window.ServerLlmSettings?.disconnect();
            window.GpuInferenceSettings?.disconnected();
            window.ControlMediaLoop?.disconnected();
            window.Chat?.onProfileConnectionClosed();
            window.TtsAudioCacheSettings?.handleDisconnected();
            window.TtsProviderSettings?.handleDisconnected();
            window.ControlTtsVoices?.handleDisconnected();
            window.ControlChatModelTier?.handleDisconnected();
            window.Chat2APIControl?.handleDoubaoWebViewDisconnected();
            window.AsrDevice?.handleLongQueueDisconnected?.();
            window.DeviceList?.handleVoiceContinuousDisconnected?.();
            setTimeout(() => this.connect(), 3000);
        };
    },
    
    handleServerStartTime(time) {
        if (!['number', 'string'].includes(typeof time)) return;
        const timestamp = Number(time);
        if (!Number.isFinite(timestamp) || timestamp <= 0) return;
        const nextTime = String(timestamp);
        const previousTime = this.observedServerStartTime;
        this.observedServerStartTime = nextTime;
        // 首次连接只建立基准；刷新后的新页面不会再读取旧存储而循环刷新。
        if (previousTime === null || previousTime === nextTime || this.serverReloadRequested) return;
        this.serverReloadRequested = true;
        location.reload();
    },

    handleMessage(data) {
        if (data.type === 'chatModelTierConfig' || data.type === 'chatActionStatus') {
            window.ControlChatModelTier?.handleMessage(data);
            if (data.type === 'chatModelTierConfig') window.Chat?.requestContextUsage();
            return;
        }
        if (data.type === 'ttsProviderConfig') {
            window.TtsProviderSettings?.handleConfig(data);
            window.ControlTtsVoices?.handleMessage(data);
            return;
        }
        if (data.type === 'ttsProviderVoices') {
            window.TtsProviderSettings?.handleVoices(data);
            window.ControlTtsVoices?.handleMessage(data);
            return;
        }
        if (data.type === 'ttsVoicePreview') {
            window.ControlTtsVoices?.handleMessage(data);
            return;
        }
        if (data.type === 'ttsAudioCacheConfig') {
            window.TtsAudioCacheSettings?.handleConfig(data);
            return;
        }
        if (data.type === 'serverStartTime') {
            this.handleServerStartTime(data.time);
            return;
        }
        const remoteConfigHandler = CONTROL_REMOTE_CONFIG_HANDLERS[data.type];
        if (remoteConfigHandler) {
            remoteConfigHandler(data);
            return;
        }
        
        if (data.type === 'displayList') {
            if (WEBSOCKET_RENDER_REFRESH_DIAGNOSTICS_ENABLED) {
                const debug = this._displayListDebug;
                const now = Date.now();
                if (!debug.windowStartedAt) debug.windowStartedAt = now;
                debug.count += 1;
                debug.displayIds = Array.isArray(data.list)
                    ? data.list.map((display) => display.id)
                    : [];
                if (now - debug.windowStartedAt >= 1000) {
                    console.warn('[WebSocketManager] displayList 刷新诊断', {
                        count: debug.count,
                        displayIds: debug.displayIds
                    });
                    debug.windowStartedAt = now;
                    debug.count = 0;
                }
            }
            if (window.DeviceList) {
                window.DeviceList.setDisplayList(data.list);
            }
            
            if (window.AsrDevice) {
                window.AsrDevice.updateUI();
            }
            if (window.TtsDevice) {
                window.TtsDevice.updateUI();
            }
        } else if (data.type === 'llm.modelManifest') {
            if (window.DeviceList) {
                window.DeviceList.setLlmModelManifest(data);
            }
        } else if (data.type === 'llm.statusList') {
            if (window.DeviceList) {
                (data.list || []).forEach((status) => {
                    window.DeviceList.handleLlmStatus({ type: 'llm.status', ...status });
                });
            }
        } else if (data.type === 'llm.status') {
            if (window.DeviceList) {
                window.DeviceList.handleLlmStatus(data);
            }
        } else if (data.type === 'llm.modelSwitchAccepted') {
            if (window.showToast) {
                window.showToast(`${data.displayId} 的 LLM 模型切换已排队`, 'success');
            }
        } else if (data.type === 'llm.modelSwitchError') {
            if (window.showToast) {
                window.showToast(`LLM 模型切换失败: ${data.message || '未知错误'}`, 'error');
            }
        } else if (data.type === 'capabilitiesUpdated') {
            if (window.DeviceList) {
                window.DeviceList.handleCapabilitiesUpdated(data);
            }
        } else if (data.type === 'globalRecordingPauseState') {
            if (window.FloatingControl) {
                window.FloatingControl.handleGlobalRecordingPauseState(data);
            }
        } else if (data.type === 'capabilitiesUpdateError') {
            if (window.DeviceList) {
                window.DeviceList.handleCapabilitiesUpdateError(data);
            }
        } else if (data.type === 'displayControlAccessUpdated') {
            if (window.DisplayList) {
                window.DisplayList.handleAndroidControlPageUpdated(data);
            }
        } else if (data.type === 'displayControlAccessError') {
            if (window.DisplayList) {
                window.DisplayList.handleAndroidControlPageError(data);
            }
        } else if (data.type === 'displayVoiceListeningConfig') {
            window.DeviceList?.handleVoiceContinuousConfig(data);
        } else if (data.type === 'displayRecordingModeChanged') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayRecordingModeChanged(data);
            }
        } else if (data.type === 'displayVoiceCaptureConfigChanged' || data.type === 'voiceCaptureConfig') {
            if (window.DeviceList) {
                window.DeviceList.handleVoiceCaptureConfigChanged(data);
            }
        } else if (data.type === 'audioInputDevices') {
            if (window.DeviceList) {
                window.DeviceList.handleAudioInputDevices(data);
            }
        } else if (data.type === 'displayAudioOutputConfigChanged' || data.type === 'audioOutputConfig') {
            if (window.DeviceList) {
                window.DeviceList.handleAudioOutputConfigChanged(data);
            }
        } else if (data.type === 'audioOutputDevices') {
            if (window.DeviceList) {
                window.DeviceList.handleAudioOutputDevices(data);
            }
        } else if (data.type === 'audioOutputStatus') {
            if (window.DeviceList) {
                window.DeviceList.handleAudioOutputStatus(data);
            }
        } else if (data.type === 'voiceCaptureStatus') {
            if (window.DeviceList) {
                window.DeviceList.handleVoiceCaptureStatus(data);
            }
        } else if (data.type === 'voiceCaptureConfigError' || data.type === 'audioInputDevicesError'
            || data.type === 'audioOutputConfigError' || data.type === 'audioOutputDevicesError') {
            if (window.showToast) {
                window.showToast(data.message || '音频设备配置操作失败', 'error');
            }
        } else if (data.type === 'displayRecordingStatus') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayRecordingStatus(data);
            }
        } else if (data.type === 'displayRecordingChunk') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayRecordingChunk(data);
            }
        } else if (data.type === 'displayRecordingResult') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayRecordingResult(data);
            }
        } else if (data.type === 'displayCameraDevices') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayCameraDevices(data);
            }
        } else if (data.type === 'displayCameraStatus') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayCameraStatus(data);
            }
        } else if (data.type === 'displayCameraFrame') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayCameraFrame(data);
            }
        } else if (data.type === 'displayCameraResult') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayCameraResult(data);
            }
        } else if (data.type === 'voiceVadConfig') {
            if (window.DeviceList) {
                window.DeviceList.handleVoiceVadConfig(data);
            }
        } else if (data.type === 'voiceVadNoiseStarted') {
            // 设备列表的检测按钮已在发送请求时进入 pending，开始回执仅用于兼容其他控制端。
            console.log('[WS] 底噪检测已开始:', data.displayId, data.requestId);
        } else if (data.type === 'voiceVadNoiseResult') {
            if (window.DeviceList) {
                window.DeviceList.handleVoiceVadNoiseResult(data);
            }
        } else if (data.type === 'conversationConfirmationConfig') {
            if (window.VoiceprintPanel) {
                window.VoiceprintPanel.handleConversationConfirmationConfig(data);
            }
        } else if (data.type === 'voiceConversationConfig') {
            if (window.VoiceprintPanel) {
                window.VoiceprintPanel.handleConversationWindowConfig(data);
            }
        } else if (data.type === 'playlistProgress') {
            window.ControlMediaLoop?.progress(data);
            // 只处理当前选中显示端的播放列表进度
            if (data.displayId && data.displayId !== window.currentDisplayId) return;
            if (window.MediaLibrary) {
                window.MediaLibrary.renderPlaylistPanel(data);
                if (data.state === 'stopped' || data.state === 'finished') window.MediaLibrary.setCurrentMedia?.(null);
                else if (data.url) window.MediaLibrary.setCurrentMedia?.(data.url, data.fileName || '');
            }
            // 批量播放中的文本项也要同步文本分页按钮，但不改变列表级别的控制按钮。
            if (data.mediaType === 'text' || data.pageTotal !== undefined) {
                if (window.Controls) window.Controls.updateTextPlaybackStatus(data);
                if (window.FloatingControl) window.FloatingControl.updateTextPlaybackStatus(data);
            }
        } else if (data.type === 'tempMediaInfo') {
            // 只处理当前选中显示端的临时媒体信息
            if (data.displayId && data.displayId !== window.currentDisplayId) return;
            if (window.MediaLibrary) {
                window.MediaLibrary.handleTempMediaInfo(data);
            }
        } else if (data.type === 'playlistError') {
            showToast(data.message || '批量播放失败', 'error');
        } else if (data.type === 'mediaError') {
            showToast(data.message || '媒体地址不可用，无法播放', 'error');
        } else if (data.type === 'playlistStarted') {
            if (data.temp && Array.isArray(data.playlist) && window.MediaLibrary) {
                window.MediaLibrary.handleTempPlaylistStarted(data.playlist);
            }
            showToast(`播放列表已发送（共 ${data.total} 项）`, 'success');
        } else if (data.type === 'deviceEventExecuted') {
            const eventLabel = data.eventType === 'onConnect' ? '连线' : '掉线';
            if (window.showToast) {
                window.showToast(`设备 ${data.ip} ${eventLabel}指令已执行: ${data.command}`, 'success');
            }
        } else if (data.type === 'asrDeviceChanged') {
            if (window.AsrDevice) {
                window.AsrDevice.handleDeviceChanged(data.device);
            }
        } else if (data.type === 'doubaoWebViewConfig') {
            window.Chat2APIControl?.handleDoubaoWebViewConfig(data);
        } else if (data.type === 'asrLongQueueConfig') {
            window.AsrDevice?.handleLongQueueConfig(data);
        } else if (data.type === 'ttsDeviceChanged') {
            if (window.TtsDevice) {
                window.TtsDevice.handleDeviceChanged(data.device);
            }
        } else if (data.type === 'serverVoiceChanged') {
            if (window.VoiceprintPanel) {
                window.VoiceprintPanel.applyServerVoiceConfig(data);
            }
        } else if (data.type === 'cpuAffinityChanged') {
            if (window.CpuAffinitySettings) {
                window.CpuAffinitySettings.handleConfigChanged(data.cpuAffinity);
            }
        } else if (data.type === 'backgroundMediaChanged') {
            if (data.displayId === window.currentDisplayId) window.BackgroundMediaControl?.render(data.backgroundMedia);
        } else if (data.type === 'backgroundMediaStatus') {
            if (data.displayId === window.currentDisplayId) window.BackgroundMediaControl?.renderStatus(data);
        } else if (data.type === 'backgroundMediaError') {
            if (data.displayId === window.currentDisplayId) showToast(data.message, 'error');
        } else if (data.type === 'displayState') {
            console.log('[WS] displayState 收到, displayId:', data.displayId, 'currentDisplayId:', window.currentDisplayId);
            
            if (!window.currentDisplayId && data.displayId) {
                console.log('[WS] 自动选择显示端:', data.displayId);
                window.currentDisplayId = data.displayId;
                if (window.DisplayList) {
                    window.DisplayList.render();
                }
            }
            
            if (data.displayId === window.currentDisplayId) {
                window.BackgroundMediaControl?.render(data.state.backgroundMedia);
                if (data.state.backgroundMediaStatus) window.BackgroundMediaControl?.renderStatus(data.state.backgroundMediaStatus);
                window.Controls?.setAutoBlackBorders?.(data.state.autoBlackBorders);
                window.Controls?.setBlackBorderTransition?.(data.state.blackBorderTransition);
                window.ControlMediaLoop?.restore(data.displayId, data.state);
                // 睡眠状态（切换显示端/getState 响应）：有值显示真实状态，未上报过则按钮回落「设置」
                if (window.Controls) {
                    window.Controls.updateSleepStatus(data.state.sleepState);
                }

                if (window.Crop) {
                    window.displayCanvasSize = data.state.canvasSize;
                }

                if (data.state.dynamicFitConfig !== undefined && window.Controls) {
                    window.Controls.setDynamicFitConfig(data.state.dynamicFitConfig);
                }

                if (typeof data.state.mmdVisible === 'boolean' && window.Controls) {
                    window.Controls.updateMmdVisibilityState(data.state.mmdVisible);
                }
                
                if (data.state.fit !== undefined && window.Controls) {
                    window.Controls.setFitMode(data.state.fit);
                }
                
                if (data.state.fit !== undefined && window.FloatingControl) {
                    window.FloatingControl.setFitMode(data.state.fit);
                }
                
                if (data.state.volume !== undefined) {
                    const volumeSlider = document.getElementById('volumeSlider');
                    const volumeValue = document.getElementById('volumeValue');
                    if (volumeSlider) volumeSlider.value = data.state.volume;
                    if (volumeValue) volumeValue.textContent = data.state.volume;
                    
                    if (window.FloatingControl) {
                        window.FloatingControl.updateVolume(data.state.volume);
                    }
                }
                
                if (data.state.isPlaying !== undefined && window.Controls) {
                    window.Controls.setPlayingState(data.state.isPlaying);
                }
                
                if (data.state.isPlaying !== undefined && window.FloatingControl) {
                    window.FloatingControl.setPlayingState(data.state.isPlaying);
                }

                // 显式空媒体状态同样用于切换显示端或刷新控制端，避免残留旧预览。
                if (data.state.currentMedia === null && !data.state.currentPlaylist) {
                    this.resetMediaControls();
                    return;
                }

                if (data.state.currentTextProgress) {
                    if (window.Controls) window.Controls.updateTextPlaybackStatus(data.state.currentTextProgress);
                    if (window.FloatingControl) window.FloatingControl.updateTextPlaybackStatus(data.state.currentTextProgress);
                }
                
                const mediaResetSequence = this.mediaResetSequence;
                if (data.state.currentMediaUrl && window.Crop) {
                    const savedCrop = { ...data.state.crop };
                    const savedRotation = data.state.rotation;
                    if (window.Crop.currentMedia !== data.state.currentMediaUrl) {
                        console.log('[WS] 调用 showPreview, url:', data.state.currentMediaUrl, 'mediaType:', data.state.currentMediaType);
                        window.Crop.showPreview(data.state.currentMediaUrl, data.state.currentMediaType, () => {
                            window.Crop.setData(savedCrop);
                            window.Crop.setRotation(savedRotation);
                            setTimeout(() => {
                                if (this.mediaResetSequence === mediaResetSequence) window.Crop.updateBox();
                            }, 350);
                        });
                    } else {
                        if (window.Crop) {
                            window.Crop.setData(savedCrop);
                            window.Crop.setRotation(savedRotation);
                            window.Crop.updateContainerSize();
                            setTimeout(() => {
                                if (this.mediaResetSequence === mediaResetSequence) window.Crop.updateBox();
                            }, 350);
                        }
                    }
                } else if (!data.state.currentMediaUrl) {
                    console.log('[WS] currentMediaUrl 不存在，跳过 showPreview');
                    // 无媒体预览（如临时模式占位）时也恢复裁剪框，允许拖动发送裁剪指令
                    if (window.Crop && data.state.crop) {
                        window.Crop.setData({ ...data.state.crop });
                        window.Crop.box.style.display = 'block';
                        setTimeout(() => {
                            if (this.mediaResetSequence === mediaResetSequence) window.Crop.updateBox();
                        }, 100);
                    }
                }

                if (window.MediaLibrary) {
                    const playlist = data.state.currentPlaylist;
                    const item = playlist?.startData?.playlist?.[playlist.index || 0];
                    window.MediaLibrary.setCurrentMedia(playlist ? item?.url || null : data.state.currentMediaUrl || null, item?.fileName || data.state.currentMedia?.fileName || '');
                }

                // 控制端刷新后，服务端通过 displayState 返回当前播放列表及索引；
                // 立即重绘当前项，恢复文件名、媒体类型和批量预览，不等待下一条实时进度。
                const currentPlaylist = data.state.currentPlaylist;
                if (currentPlaylist && currentPlaylist.startData && window.MediaLibrary) {
                    const playlist = currentPlaylist.startData.playlist || [];
                    const item = playlist[currentPlaylist.index || 0];
                    if (item) {
                        window.MediaLibrary.renderPlaylistPanel({
                            displayId: data.displayId,
                            listId: currentPlaylist.startData.listId,
                            index: currentPlaylist.index || 0,
                            total: playlist.length,
                            state: currentPlaylist.state || 'playing',
                            fileName: item.fileName,
                            url: item.url,
                            mediaType: item.mediaType,
                            tempPreviewKey: item.tempPreviewKey,
                            format: currentPlaylist.currentTextFormat || item.format,
                            pageIndex: currentPlaylist.currentTextPage,
                            pageTotal: currentPlaylist.currentTextPageTotal,
                            sentenceIndex: currentPlaylist.currentTextSentence,
                            sentenceTotal: currentPlaylist.currentTextSentenceTotal,
                            width: item.width,
                            height: item.height
                        });
                    } else {
                        window.MediaLibrary.clearPlaylistPanel();
                    }
                } else if (window.MediaLibrary) {
                    // 切换到没有批量播放的显示端时，不能保留上一个显示端的列表。
                    window.MediaLibrary.clearPlaylistPanel();
                }
            } else {
                console.log('[WS] displayState displayId 不匹配，跳过处理');
            }
        } else if (data.type === 'mediaClearResult') {
            if (data.displayId !== window.currentDisplayId
                && data.displayId !== window.FloatingControl?.selectedDisplayId) return;
            if (data.success !== true) {
                window.showToast?.(data.message || '清空媒体失败', 'error');
                return;
            }
            if (data.displayId === window.currentDisplayId) this.resetMediaControls();
            if (data.displayId === window.FloatingControl?.selectedDisplayId) {
                window.FloatingControl.setPlayingState(false);
                window.FloatingControl.updateTextPlaybackStatus({ state: 'stopped', pageTotal: 0 });
            }
            window.showToast?.('当前媒体已清空', 'success');
        } else if (data.type === 'mmdVisibilityChanged') {
            // 服务端广播的是按 displayId 保存后的权威值，只更新当前选中的显示端。
            if (data.displayId === window.currentDisplayId
                && typeof data.visible === 'boolean' && window.Controls) {
                window.Controls.updateMmdVisibilityState(data.visible);
            }
        } else if (data.type === 'displayStatusBarConfigChanged') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayStatusBarConfigChanged(data);
            }
        } else if (data.type === 'displayStatusBarConfigError') {
            if (window.DeviceList) {
                window.DeviceList.handleDisplayStatusBarConfigError(data);
            }
        } else if (data.type === 'displayBackgroundGlowConfig') {
            if (window.DisplayBackgroundGlow) {
                window.DisplayBackgroundGlow.handleConfig(data);
            }
        } else if (data.type === 'displayBackgroundGlowConfigError') {
            if (window.DisplayBackgroundGlow) {
                window.DisplayBackgroundGlow.handleConfigError(data);
            }
        } else if (data.type === 'mmdVisibilityError') {
            if (data.displayId === window.currentDisplayId && window.showToast) {
                window.showToast(data.message || 'MMD 状态更新失败', 'error');
            }
        } else if (data.type === 'sleepStateReport') {
            // 显示端睡眠状态上报：匹配当前选中显示端才更新按钮
            if (data.displayId === window.currentDisplayId && window.Controls) {
                window.Controls.updateSleepStatus(data.sleepState);
            }
        } else if (data.type === 'playStateReport') {
            // 显示端播放状态上报：同步当前选中显示端的播放/暂停按钮
            if (data.displayId === window.currentDisplayId && window.Controls) {
                window.Controls.setPlayingState(!!data.isPlaying);
            }
        } else if (data.type === 'textProgress') {
            // 文本分页状态只能更新当前选中显示端，防止多个显示端之间串页码和按钮状态。
            if (data.displayId !== window.currentDisplayId) return;
            if (window.Controls) window.Controls.updateTextPlaybackStatus(data);
            if (window.FloatingControl) window.FloatingControl.updateTextPlaybackStatus(data);
        } else if (data.type === 'mediaLoopState') {
            window.ControlMediaLoop?.receive(data);
            if (data.displayId === window.currentDisplayId && data.error) window.showToast?.(data.error, 'warning');
        } else if (data.type === 'videoProgress') {
            window.ControlMediaLoop?.progress(data);
            // 只显示当前选中显示端的进度
            window.currentHtmlPlaying = false;
            if (data.displayId && data.displayId !== window.currentDisplayId) return;
            var slider = document.getElementById('progressSlider');
            var label = document.getElementById('progressValue');
            if (slider && data.duration) {
                var pct = Math.round((data.currentTime / data.duration) * 100);
                slider.value = pct;
                if (label) label.textContent = pct + '%';
            }
        } else if (data.type === 'audioProgress') {
            window.ControlMediaLoop?.progress(data);
            // 音频与视频共用控制端进度条，但单独标记当前不是 html 滚动媒体。
            window.currentHtmlPlaying = false;
            if (data.displayId && data.displayId !== window.currentDisplayId) return;
            const slider = document.getElementById('progressSlider');
            const label = document.getElementById('progressValue');
            if (slider && data.duration) {
                const pct = Math.round((data.currentTime / data.duration) * 100);
                slider.value = pct;
                if (label) label.textContent = pct + '%';
            }
        } else if (data.type === 'htmlProgress') {
            window.ControlMediaLoop?.progress({ ...data, duration: 0 });
            // 只处理当前选中显示端的 html 播放进度
            if (data.displayId && data.displayId !== window.currentDisplayId) return;
            // html 播放进度：进度条显示滚动比例，文本显示缩放倍数 + 滚动比例
            console.log('[WS] << htmlProgress scrollProgress:', data.scrollProgress, 'scale:', data.scale, 'mode:', data.mode);
            window.currentHtmlPlaying = true;
            var slider = document.getElementById('progressSlider');
            var label = document.getElementById('progressValue');
            if (slider) {
                slider.value = data.scrollProgress || 0;
                if (label) {
                    var scaleText = data.scale && data.scale > 1 ? '缩放 ' + data.scale.toFixed(1) + 'x · ' : '';
                    label.textContent = scaleText + '滚动 ' + (data.scrollProgress || 0) + '%';
                }
            }
        } else if (data.type === 'controlScreenshot') {
            // 控制模式截图回传：更新裁剪面板底图
            if (data.displayId && data.displayId !== window.currentDisplayId) return;
            if (window.Crop && window.Crop.showControlScreenshot) {
                window.Crop.showControlScreenshot(data);
            }
        } else if (data.type === 'chatInput') {
            if (window.Chat) {
                window.Chat.handleDisplayChatInput(data);
            }
        } else if (data.type === 'chatChunk') {
            if (window.Chat) {
                window.Chat.handleChunk(data);
            }
        } else if (data.type === 'chatStatus') {
            window.Chat?.handleStatus(data);
        } else if (data.type === 'chatGameProtocol') {
            if (window.Chat) window.Chat.handleGameProtocol(data);
        } else if (data.type === 'chatContextUsage') {
            window.Chat?.handleContextUsage(data);
        } else if (data.type === 'chatImageMessage') {
            window.Chat?.handleImageMessage(data);
        } else if (data.type === 'chatResponse') {
            if (window.Chat) {
                window.Chat.handleResponse(data);
            }
        } else if (data.type === 'temporaryConversation') {
            if (window.Chat) {
                window.Chat.handleTemporaryConversation(data);
            }
        } else if (data.type === 'temporaryConversationError') {
            if (window.Chat) {
                window.Chat.handleTemporaryConversationError(data);
            }
        } else if (data.type === 'showHelp') {
            if (window.Chat) {
                window.Chat.showHelp();
            }
        } else if (data.type === 'chatHistory') {
            if (window.Chat) {
                window.Chat.history = data.history;
                window.Chat.renderHistory();
            }
        } else if (data.type === 'voiceInput') {
            if (window.DeviceList) {
                window.DeviceList.handleVoiceInput(data);
            }
            if (window.Chat) {
                window.Chat.handleDisplayVoiceInput(data);
            }
        } else if (data.type === 'voiceConversationState') {
            if (window.DeviceList) {
                window.DeviceList.updateVoiceConversationState(data);
            }
        } else if (data.type === 'commandMode') {
            if (window.Chat) {
                window.Chat.session.commandMode = data.enabled;
                window.Chat.renderModeIndicator();
            }
        } else if (data.type === 'privateMode') {
            if (window.Chat) {
                window.Chat.setMode('private', data.target, data.source || 'serverSync');
            }
        } else if (data.type === 'groupMode') {
            if (window.Chat) {
                window.Chat.setMode('group', null, data.source || 'serverSync');
            }
        } else if (data.type === 'searchHistory') {
            if (window.Chat) {
                window.Chat.searchHistory = data.history;
                window.Chat.renderSearchHistory();
            }
            if (window.Search) {
                window.Search.setHistory(data.history);
            }
        } else if (data.type === 'searchChannel') {
            if (window.Search) {
                window.Search.handleChannel(data);
            }
        } else if (data.type === 'assistantConfig') {
            if (window.Chat && data.config) {
                window.Chat.assistantConfig = data.config;
            }
        } else if (data.type === 'chatSession') {
            if (window.Chat) {
                window.Chat.handleSession(data);
            }
        } else if (data.type === 'privateSessions') {
            if (window.Chat) {
                window.Chat.handleSessionList(data);
            }
        } else if (data.type === 'privateSessionCreated') {
            if (window.Chat) {
                window.Chat.handleSessionList(data);
                window.showToast('会话已创建', 'success');
            }
        } else if (data.type === 'privateSessionDeleted') {
            if (window.Chat) {
                if (window.Chat.session.privateTarget) {
                    window.Chat.loadSessions(window.Chat.session.privateTarget);
                }
                window.Chat.loadHistory();
                window.showToast('会话已删除', 'success');
            }
        } else if (data.type === 'privateSessionSwitched') {
            if (window.Chat) {
                window.Chat.handleSessionSwitched(data);
            }
        } else if (data.type === 'chatCommands') {
            if (window.Chat) {
                window.Chat.handleCommands(data);
            }
        } else if (data.type === 'builtinVoiceCommands') {
            if (window.Chat) {
                window.Chat.handleBuiltinCommands(data);
            }
        } else if (data.type === 'playOnControl') {
            if (window.Chat) {
                window.Chat.handlePlayOnControl(data);
            }
        } else if (data.type === 'stopChatTts') {
            if (window.Chat) {
                window.Chat.handleStopChatTts(data);
            }
        } else if (data.type === 'newChatMessage') {
            if (window.Chat) {
                window.Chat.handleNewMessage(data);
            }
        } else if (data.type === 'profileSwitched') {
            if (window.Chat) {
                window.Chat.handleProfileSwitched(data);
            }
        } else if (data.type === 'chatConfigChanged') {
            if (window.Chat && data.config) {
                window.Chat.config.agentBackend = data.config.agentBackend || 'codex';
                window.Chat.renderModeIndicator();
                window.Chat.requestContextUsage();
            }
        } else if (data.type === 'commandRouting') {
            if (window.Settings) {
                window.Settings.handleRoutingUpdate(data.routing);
            }
        } else if (data.type === 'displayVersionConfig') {
            if (window.Settings) {
                window.Settings.handleDisplayVersionConfig(data.intervalMs);
            }
        } else if (data.type === 'muteResult') {
            if (window.Chat) {
                window.Chat.addSystemMessage(data.message);
            }
        } else if (data.type === 'muteState') {
            if (window.Chat) {
                const msg = data.isMuted ? '当前处于静音状态' : '当前未静音';
                window.Chat.addSystemMessage(msg);
            }
        } else if (data.type === 'commandAck') {
            if (data.commandType === 'crop' && data.extraData) {
                updateCropDisplayInfo(data.extraData);
            }
            if (data.commandType === 'control' && data.extraData && data.extraData.sleepState && window.Controls) {
                window.Controls.updateSleepStatus(data.extraData.sleepState);
            }
            if (data.commandType === 'control' && data.extraData
                && typeof data.extraData.mmdVisible === 'boolean' && window.Controls) {
                window.Controls.updateMmdVisibilityState(data.extraData.mmdVisible);
            }
            if (window.SelfTest) {
                window.SelfTest.handleAck(data);
            }
            if (window.Chat) {
                window.Chat.addCommandAckMessage(data.displayId, data.commandType, data.success, data.details);
            }
        } else if (data.type === 'serverLog') {
            if (window.LogViewer && data.entry) {
                window.LogViewer.addEntry(data.entry);
            }
        } else if (data.type === 'logUpdate') {
            if (window.LogViewer && data.entries) {
                data.entries.forEach(entry => window.LogViewer.addEntry(entry));
            }
        } else if (data.type === 'logHistory') {
            if (window.LogViewer && data.entries) {
                window.LogViewer.addHistory(data.entries, data.categories);
            }
        } else if (data.type === 'systemStats') {
            if (window.LogViewer && data.stats) {
                window.LogViewer.updateSystemStats(data.stats);
            }
        } else if (data.type === 'logReportConfig') {
            if (window.LogViewer) {
                window.LogViewer.handleLogReportConfig(data);
            }
            if (data.target === 'display') {
                const check = document.getElementById('logReportDisplayCheck');
                const level = document.getElementById('logReportDisplayLevel');
                if (check) check.checked = data.enabled;
                if (level) level.value = data.level || 'error';
            } else if (data.target === 'control') {
                const ctrlCheck = document.getElementById('logReportControlCheck');
                const ctrlLevel = document.getElementById('logReportControlLevel');
                if (ctrlCheck) ctrlCheck.checked = data.enabled;
                if (ctrlLevel) ctrlLevel.value = data.level || 'error';
                // 同步到LogViewer的控制台拦截
                if (window.LogViewer) {
                    window.LogViewer.logReportConfig = { enabled: data.enabled, level: data.level };
                    window.LogViewer._updateConsoleIntercept();
                }
            }
        } else if (data.type === 'logReportConfigApplied') {
            if (data.targetType === 'control') {
                // 控制端配置确认后，更新UI和处理console拦截
                if (window.LogViewer) {
                    window.LogViewer.logReportConfig = data.config;
                    window.LogViewer._updateConsoleIntercept();
                }
                const ctrlCheck = document.getElementById('logReportControlCheck');
                const ctrlLevel = document.getElementById('logReportControlLevel');
                if (ctrlCheck) ctrlCheck.checked = data.config.enabled;
                if (ctrlLevel) ctrlLevel.value = data.config.level || 'error';
            } else if (data.targetType === 'display') {
                if (window.showToast) {
                    window.showToast(`日志上报配置已应用 (${data.targetType})`, 'success');
                }
            }
        } else if (data.type === 'logBlocklist') {
            if (window.LogViewer) {
                window.LogViewer.loadBlocklist(data);
            }
        } else if (data.type === 'logBlocklistApplied') {
            if (window.showToast) {
                window.showToast('日志分类屏蔽已应用', 'success');
            }
        } else if (data.type === 'roleList') {
            if (window.Chat) {
                window.Chat.aiRoles = data.roles || [];
                if (window.Chat.pendingRoleAdd && window.Chat.aiRoles.some((role) => role.name === window.Chat.pendingRoleAdd)) {
                    window.Chat.hideRoleCatalog();
                }
                if (window.Chat.isLoading) {
                    window.Chat.updateRoleStatuses();
                } else {
                    window.Chat.render();
                }
            }
        } else if (data.type === 'roleCatalog') {
            if (window.Chat) {
                window.Chat.roleCatalog = data.members || [];
                window.Chat.renderRoleCatalog();
            }
        } else if (data.type === 'repairModeConfig') {
            if (window.VoiceprintPanel) {
                window.VoiceprintPanel.applyRepairModeConfig(data);
            }
        } else if (data.type === 'roleHistory') {
            if (window.Chat && data.role) {
                window.Chat.roleHistories[data.role] = data.history || [];
                // 仅当正在查看该角色时刷新历史，避免打断其他模式
                if (window.Chat.session.mode === 'role' && window.Chat.session.roleTarget === data.role) {
                    window.Chat.renderHistory();
                }
            }
        } else if (data.type === 'roleError') {
            if (window.Chat) {
                window.Chat.pendingRoleAdd = '';
                window.Chat.renderRoleCatalog();
            }
            window.showToast(data.message || '操作失败', 'error');
        }
    },
    
    // 清空结果和重连空快照共用恢复入口，不发送配置或播放命令。
    resetMediaControls() {
        this.mediaResetSequence += 1;
        window.currentHtmlPlaying = false;
        window.Controls?.setPlayingState(false);
        window.Controls?.updateTextPlaybackStatus({ state: 'stopped', pageTotal: 0 });
        window.FloatingControl?.setPlayingState(false);
        window.FloatingControl?.updateTextPlaybackStatus({ state: 'stopped', pageTotal: 0 });
        const slider = document.getElementById('progressSlider');
        const label = document.getElementById('progressValue');
        if (slider) slider.value = 0;
        if (label) label.textContent = '0%';
        if (window.MediaLibrary) {
            window.MediaLibrary.setCurrentMedia(null);
            window.MediaLibrary.clearPlaylistPanel();
            window.MediaLibrary.tempPlaylistFiles = null;
            window.MediaLibrary.lastTempFileSent = null;
        }
        const crop = window.Crop;
        if (!crop) return;
        crop.currentMedia = null;
        // 阻止旧预览的重试和恢复回调，不能再次显示已经清空的裁剪框。
        crop._callbackExecuted = true;
        crop._onReadyCallback = null;
        crop._loadComplete = false;
        crop.controlModeOn = false;
        const controlModeToggle = document.getElementById('controlModeToggle');
        const controlTextRow = document.getElementById('controlTextRow');
        if (controlModeToggle) controlModeToggle.checked = false;
        if (controlTextRow) controlTextRow.style.display = 'none';
        for (const element of [crop.previewImg, crop.previewVideo]) {
            if (!element) continue;
            element.onload = null;
            element.onloadedmetadata = null;
            element.onerror = null;
            element.style.display = 'none';
            if (typeof element.pause === 'function') element.pause();
            element.removeAttribute('src');
            if (typeof element.load === 'function') element.load();
        }
        if (crop.box) crop.box.style.display = 'none';
        if (crop.placeholder) {
            crop.placeholder.style.display = 'none';
            crop.placeholder.textContent = '';
        }
    },

    sendControl(action, value) {
        if (!window.currentDisplayId) {
            showToast('请先选择显示端', 'error');
            return;
        }
        
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({
                type: 'control',
                displayId: window.currentDisplayId,
                action: action,
                value: value
            }));
            showToast('指令已发送', 'success');
        }
    },
    
    async sendMedia(mediaData) {
        await this.sendMediaWithRatio(mediaData, null);
    },
    
    async sendMediaWithRatio(mediaData, mediaRatio) {
        if (!window.DisplayList) {
            showToast('显示端列表未初始化', 'error');
            return;
        }

        if (mediaData?.type === 'url') {
            const normalizeUrl = value => {
                if (typeof value !== 'string') return '';
                const url = value.trim();
                return url && !['null', 'undefined'].includes(url.toLowerCase()) ? url : '';
            };
            const directUrl = normalizeUrl(mediaData.url);
            const fallbackUrl = normalizeUrl(mediaData.fallbackUrl);
            if (!directUrl && !fallbackUrl) {
                showToast('媒体地址不可用，无法播放', 'error');
                return;
            }
            mediaData = {
                ...mediaData,
                url: directUrl || fallbackUrl,
                ...(directUrl && fallbackUrl && directUrl !== fallbackUrl ? { fallbackUrl } : {})
            };
        }
        
        if (mediaRatio === null) {
            mediaRatio = await this.getMediaRatio(mediaData);
        }
        
        const displayIds = window.DisplayList.getSelectedDisplayIds(mediaRatio);
        console.log('[控制端] sendMedia displayIds:', displayIds, 'mediaRatio:', mediaRatio);
        
        if (displayIds.length === 0) {
            showToast('没有可用的显示端', 'error');
            return;
        }
        
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({
                type: 'mediaBatch',
                displayIds: displayIds,
                media: mediaData
            }));
            showToast(`已发送到 ${displayIds.length} 个显示端`, 'success');
        }
    },
    
    sendPlaylistRequest(payload) {
        if (!window.DisplayList) {
            showToast('显示端列表未初始化', 'error');
            return false;
        }
        const displayIds = window.DisplayList.getSelectedDisplayIds();
        if (displayIds.length === 0) {
            showToast('请先选择显示端', 'error');
            return false;
        }
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: 'playlistRequest', ...payload, displayIds }));
            return true;
        }
        showToast('WebSocket 未连接', 'error');
        return false;
    },

    sendPlaylistControl(displayIds, action, index) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: 'playlistControl', displayIds, action, index }));
        }
    },

    async getMediaRatio(mediaData) {
        // HTML 无固有宽高比且铺满显示，不创建 img 探测
        if (mediaData.mediaType === 'html' || mediaData.mediaType === 'audio' || mediaData.mediaType === 'text') {
            return 1;
        }
        if (mediaData.width && mediaData.height) {
            return mediaData.width / mediaData.height;
        }
        
        if (!mediaData.url) {
            return 1;
        }
        
        return new Promise((resolve) => {
            if (mediaData.mediaType === 'video') {
                const video = document.createElement('video');
                video.onloadedmetadata = () => {
                    resolve(video.videoWidth / video.videoHeight);
                };
                video.onerror = () => resolve(1);
                video.src = mediaData.url;
            } else {
                const img = new Image();
                img.onload = () => {
                    resolve(img.naturalWidth / img.naturalHeight);
                };
                img.onerror = () => resolve(1);
                img.src = mediaData.url;
            }
        });
    },
    
    sendTts(action, data = {}) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            const selectionMode = window.DisplayList ? window.DisplayList.selectionMode : 'single';
            
            if (selectionMode === 'all' || selectionMode === 'adaptive') {
                const selectedIds = window.DisplayList ? window.DisplayList.getSelectedDisplayIds() : [];
                if (selectedIds.length === 0) {
                    showToast('请先选择显示端', 'error');
                    return;
                }
                
                this.ws.send(JSON.stringify({
                    type: 'tts',
                    action: action,
                    displayIds: selectedIds,
                    ...data
                }));
            } else {
                if (!window.currentDisplayId) {
                    showToast('请先选择显示端', 'error');
                    return;
                }
                
                this.ws.send(JSON.stringify({
                    type: 'tts',
                    displayId: window.currentDisplayId,
                    action: action,
                    ...data
                }));
            }
        }
    },
    
    send(data) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(data));
        }
    }
};

window.sendControl = WebSocketManager.sendControl.bind(WebSocketManager);
window.sendMedia = WebSocketManager.sendMedia.bind(WebSocketManager);
window.WebSocketManager = WebSocketManager;

function updateCropDisplayInfo(info) {
    const container = document.getElementById('cropDisplayInfo');
    const grid = document.getElementById('cropInfoGrid');
    
    if (!container || !grid) return;
    
    container.style.display = 'block';
    
    const items = [];
    
    if (info.容器尺寸) {
        items.push({ label: '容器宽度', value: info.容器尺寸.width + 'px' });
        items.push({ label: '容器高度', value: info.容器尺寸.height + 'px' });
    }
    
    if (info.媒体原始尺寸) {
        items.push({ label: '媒体宽度', value: info.媒体原始尺寸.width + 'px' });
        items.push({ label: '媒体高度', value: info.媒体原始尺寸.height + 'px' });
    }
    
    if (info.当前旋转 !== undefined) {
        items.push({ label: '旋转角度', value: info.当前旋转 + '°' });
    }
    
    if (info.当前适配模式) {
        items.push({ label: '适配模式', value: info.当前适配模式 });
    }
    
    if (info.当前裁剪百分比) {
        const crop = info.当前裁剪百分比;
        if (crop.x != null) items.push({ label: '裁剪X', value: crop.x.toFixed(1) + '%' });
        if (crop.y != null) items.push({ label: '裁剪Y', value: crop.y.toFixed(1) + '%' });
        if (crop.width != null) items.push({ label: '裁剪宽度', value: crop.width.toFixed(1) + '%' });
        if (crop.height != null) items.push({ label: '裁剪高度', value: crop.height.toFixed(1) + '%' });
    }
    
    if (info.最终样式) {
        items.push({ label: '显示宽度', value: info.最终样式.width });
        items.push({ label: '显示高度', value: info.最终样式.height });
        items.push({ label: '左边距', value: info.最终样式.left });
        items.push({ label: '上边距', value: info.最终样式.top });
    }
    
    if (info.状态) {
        items.push({ label: '状态', value: info.状态 });
    }
    
    grid.innerHTML = items.map(item => `
        <div class="crop-info-item">
            <span class="info-label">${item.label}:</span>
            <span class="info-value">${item.value}</span>
        </div>
    `).join('');
}
