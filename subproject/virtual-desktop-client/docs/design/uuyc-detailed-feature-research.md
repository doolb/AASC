# UU 远程 4.48.2 功能细项补充

日期：2026-12-05。对象为用户提供的 Android APK，供 `virtual-desktop-client` 后续需求分析；本轮只读资源、DEX 接口和配置，不修改产品功能。此前手机会话和映射编辑器观察见[功能与交互分析](uuyc-apk-functional-interactions.md)；下文除明确标注实机以外，均为静态线索，不证明按钮可用、服务开放或行为已经跑通。

## 设备、授权和远程开机

| 功能细项及交互 | APK 证据和限制 |
| --- | --- |
| 快速启动应用：设备页搜索应用并管理清单；编辑未保存时提示放弃；设备被控时不能添加；低版本提示升级 | `device_app_picker_*`；入口曾实机可见，未添加或启动 |
| 被控冲突：接管远控或应用、连接无线副屏时提示会断开副屏；手机正在被其他设备查看时不能从本机发起远控 | `homepage_takeover_*`、`homepage_casting_takeover_warning`、`homepage_control_conflict_desc`；未触发接管 |
| 远程协助：输入伙伴 ID 与验证码，受控方选择同意；分别提示离线、拒绝、取消、无响应、被控开关关闭、对方不在前台等 | `remote_device_*`、`controlled_request_*`、`controlled_receive_request_*`；验证码路径未实测 |
| 多人查看 Android：显示一个或多个查看者，可逐个或全部断开，屏幕共享状态常驻展示 | `controlled_status_viewing_*`、`disconnect_all_controllers`；具体人数限制及是否允许同时操作待测 |
| 局域网辅助唤醒：在线设备可作为辅助设备，转发唤醒同局域网内关机的 Windows 设备；若没有辅助设备在线则提示失败 | `wol_boot_no_router_devices`、`wol_setting_desc`；后台驻留、供电、省电白名单及网卡/BIOS 前置条件见文案，未实机唤醒 |
| 扫码登录：二维码超时或加载失败后刷新/重试，扫描成功后在手机确认 | `qr_code_status_*`；未执行登录 |

## 画面、兼容和连接质量

| 功能细项及交互 | APK 证据和限制 |
| --- | --- |
| 分辨率、宽高、DPI、方向、缩放和跟随设置；自适应避开控制端摄像头等遮挡 | `fragment_remote_settings_*`、`toolbar_auto_avoid_cutout_*`；实机看过设置，未改显示配置 |
| 多屏管理及快捷切屏 | `toolbar_manage_screen_title`、`toolbar_change_screen_tip`（Ctrl+Alt+方向键）；没有执行多屏切换 |
| 超级屏与隐私显示：提示创建后适配画面并关闭被控显示屏；退出时恢复先前显示状态 | `switch_to_super_screen_dialog_desc`、`exit_super_screen_desc`；有创建/退出失败提示，未启用 |
| HDR、色度、虚拟屏能力开关 | `assets/device/default_controlled_ability_map.json` 含 `screen_hdr`、`screen_chroma`、`screen_virtual`；不能据名称确定色度格式、实际 HDR 输出或各平台支持 |
| 解码兼容配置 | `assets/streamer/streamer-config.json` 有按角色、平台、显卡筛选禁用 H.265，以及特定 Android 型号解码能力和 Windows 驱动年份软件解码配置字段；配置存在不代表该规则命中、加载或当前使用 H.265 |
| 自动降画质及卡顿归因 | `device_auto_downgrade_screen_quality_tip`；`lagging_hint_*` 区分控制端/被控端资源、驱动、网络，以及建议降低画质或帧率；不知具体阈值与判定算法 |
| 移动流量保护 | `high_bitrate_hint_dialog_*` 有高码率提示、前往调整及本次不再提醒；`toolbar_mobile_data_cost_hint_*` 有每分钟预计消耗；未测估算公式 |
| 浮窗 | `float_window_*` 支持后台自动进入、权限引导、双指缩放以及顶部快捷入口配置；未启用或测试后台生命周期 |
| 状态和故障 | `detail_*` 区分带宽、延迟、丢包、帧率、采集和软硬编解码；系统会话变化时提示短暂卡顿。网络状态页已实机打开，值是瞬时指标 |

## 音频、输入、映射和手柄

| 功能细项及交互 | APK 证据和限制 |
| --- | --- |
| 被控端静音但控制端仍播放；可选结束远控后恢复被控端原声音设置 | `remote_mute_enable_description`、`remote_mute_resume_title`；未改变状态 |
| 控制端麦克风转到被控端；提供麦克风权限及应用重启提示 | `microphone_permission_*`、`microphone_invalid_need_restart_userapp`；未验证实际音频路由 |
| 虚拟音频驱动异常诊断：缺文件、驱动安装失败、权限不足、软件冲突、旧系统、虚拟麦克风/扬声器禁用，以及 ARM 设备限制 | `virtual_audio_driver_error_*`、`virtual_audio_arm_not_support`；仅 APK 文案，不推断所有设备均安装该驱动 |
| 屏幕快捷键：命名、拖动排序、删除、保存或恢复默认 | `sk_add_*`、`drag_sk_toast`、`remove_sk_confirm`、`reverse_sk_confirm_*`；未保存修改 |
| 功能夹：列表收纳功能/锁定键，轮盘收纳技能键，可增删栏位，移出的键恢复原位置 | `add_vk_collection_*`、`vk_collection_*`；入口此前实机可见，效果待测 |
| 映射辅助控件：临时缩放并在松手后恢复、按住将左键替换为右键、显隐所有按键、通过按键打开键盘 | `add_vk_quick_zoom_desc`、`add_vk_right_mouse_mode_desc`、`add_vk_visible_desc`、`add_vk_keyboard_switch_desc`；未测试运行效果 |
| 宏按键：设置按键动作和触发间隔；对仅按下未松开的序列给出保存确认 | `vk_macro_*`、`edit_vk_macro_sequence_incomplete_*`；未执行宏或验证释放 |
| 映射冲突：游戏锁定鼠标时可禁止非映射区域点击；游戏解锁鼠标时可自动隐藏映射；与平板多点触控存在冲突 | `vk_disable_game_screen_clicks_desc`、`vk_hide_key_desc`、`vk_not_support_multi_touch`；实际判定机制待测 |
| 实体键盘替代：右 Alt 映射 Esc、右 Ctrl 映射 Win/Cmd、Alt+Caps 映射 Alt+Tab；针对系统拦截键提供无障碍权限入口 | `toolbar_keyboard_*`；均为资源描述，未验证系统版本差异 |
| 手柄操作桌面：摇杆控制鼠标，映射左右键/滚轮、方向键、修饰键、Esc/Tab/Enter 等，以及打开键盘、桌面和工具栏 | `gamepad_control_desktop_*`；未确认是否允许用户自定义或所有手柄生效 |
| 手柄连接和振动：界面文案称最多同时连接四个手柄并支持振动 | `gamepad_hint_desc`；未连接手柄或验证数量/振动 |

## 文件、终端和系统操作

| 功能细项及交互 | APK 证据和限制 |
| --- | --- |
| 传输任务批量暂停/继续、重复任务拒绝、单次最多选择 100 项；旧版被控端可能不支持暂停 | `pause_all`、`tip_no_task_to_resume`、`tip_task_transferring`、`tip_transferring_task_too_many`、`tip_controlled_version_not_support_pause`；未传输验证 |
| 清理已完成记录不删除实际文件；终止传输需确认；文件变化可能无法断点续传 | `tip_clear_all_transferred_record`、`tip_delete_transferring_record`、`tip_error_transfer_not_resumable`；不能据此断言所有任务均可续传 |
| 传输后台通知：展示活动任务数及完成后的成功/失败数量，移动网络时提醒流量 | `file_transfer_foreground_notification_*`、`file_transfer_end_notification`、`file_tip_transferring_data_attention`；未执行任务 |
| 接收路径由 PC 端设置；与无线副屏、其他被控会话或另一设备任务发生冲突时先提示 | `remote_target_tips*`、`file_transfer_disconnect_casting_warning`、`file_transfer_force_tip`、`file_transfer_transferring_task_tip`；未触发冲突 |
| 远程终端：支持进入、会话终止及退出并终止进程，区分未登录、断线、版本与系统不支持 | `terminal_*` 和 `TerminalActivity`；只看到入口，未打开终端或执行命令 |
| 终端身份验证区分系统：资源描述 Mac 锁屏时可验证身份而不解锁屏幕，Windows 可通过密码或自动解锁登录；错误和指纹状态有提示 | `terminal_manual_unlock_hint`、`terminal_win_auto_unlock_start`、`terminal_fingerprint_waiting`；未验证任何凭据，不推断内部认证协议 |
| 终端有两页专用键盘布局，含 Esc、修饰/字母、F1–F12、导航及编辑键 | `assets/terminal_keyboard_page1.json`、`terminal_keyboard_page2.json`；未确认所有修饰组合的行为 |
| 电源和隐私：锁屏、重启、关机、定时关机、任务管理器；隐私屏预设或自定义图片，结束后状态恢复依功能而异 | `toolbar_*`、`privacy_screensaver_*`；图片文案要求至少 1920×1080、JPG/PNG 不超过 2 MB，属于版本内文案而非服务承诺；未执行 |
| Android 被控端授权：共享屏幕、声音、悬浮窗和辅助权限分别有状态及引导；可显示查看者并主动断开 | `controlled_status_*`、`controlled_setting_*`；未执行被控端到端流程 |

## MuMu 和云端专用功能

| 功能细项及交互 | APK 证据和限制 |
| --- | --- |
| MuMu 多开管理：新建、启动、关闭、重启、复制和删除；运行中不允许复制或删除，删除提示数据丢失 | `switch_emulator_*`、`dialog_emulator_edit_*`；组件与资源存在，未实际管理模拟器 |
| MuMu 设置：CPU、内存、分辨率、DPI、DirectX/Vulkan 渲染；部分设置下次启动或重启后生效 | `dialog_emulator_settings_*`；渲染描述是产品文案，未测兼容和性能 |
| 游戏排队提醒：首次下载被控端插件，检测排队并通过通知提醒；存在通知权限和失败提示 | `toolbar_wow_queue_reminder_*`、`wow_queue_reminder_*`；未下载插件 |
| 云设备排队、确认、余额、开机/关机/后台运行；断连时有防超额计费提示 | `cloud_pc_queue_*`、`cloud_pc_exit_*`、`cloud_pc_need_shutdown_*`；时长和计费只反映包内文案，不代表当前线上规则 |
| 云硬盘挂载、续费、过期、重置和数据抹除确认；AI 对话与云设备接管 | `cloud_disk_*`、`ai_chat_*`；服务、账号、地区和费用未验证，也不意味着可复用厂商服务 |

## 配置能力与数据接口线索

- 被控能力映射中平台编号 `1`、`4`、`51` 分别有 47、11、40 条记录，各能力含起始版本，`file_trans_v1` 同时含终止版本。平台编号的含义、版本比较规则和线上覆盖方式均未独立确认。
- `StreamerController`/`AndroidStreamerController` 暴露控制、二进制、文件、文本的发送接口和相应回调，以及连接统计、NAT 信息、音视频启动停止；接口不证明使用独立 socket、具体协议、传输顺序或功能已启用。
- 下一步应在独立测试环境按设备/操作系统版本、账号和授权矩阵，验证手柄输入释放、文件与权限、终端生命周期、多屏与恢复、唤醒和公网穿透；涉及远端输入、进程、电源及付费操作时应先准备无业务影响的测试条件。
