# UU远程4.48.2 APK界面参考分析

2026-12-05 补充完整静态功能分类、条件提示和交互状态，见 [功能与交互分析](uuyc-apk-functional-interactions.md)；其证据边界与待实机事项也在新文档中说明。

日期：2026-11-27。来源：用户指定本机APK，只读静态分析；没有运行本APK的远控会话，因此不把资源和类结构推断当作实际页面截图或完整点击顺序。

## 输入核对

- 文件：/mnt/uuyc_4.48.2.apk，27475875字节。
- 包名：com.netease.uuremote；versionName=4.48.2，versionCode=448002；minSdk=26，targetSdk=35。
- SHA-256：5a410a842eaf598d550005d7c3d151450c628bbef119cf73f64f6ea5374c88ef。
- 使用现有Android SDK的aapt/aapt2、apkanalyzer和ZIP/DEX元数据读取；APK原件未修改。完整资源转储和ScreenMenuToolbar反汇编仅保存在忽略的artifacts目录，不纳入Git。

## 观察证据与可借鉴交互

| 包内证据 | 确认的结构 | 对统一客户端的建议 |
| --- | --- | --- |
| ScreenMenuToolbar、ToolbarFloatingButton、ScreenToolbarFragment | 会话工具与浮动入口分离；ScreenMenuToolbar提供setMode、setMenuCutout、setOnItemClick等接口 | 播放时画面优先，工具入口可收起，展开工具面板时保持视频视口和输入坐标一致 |
| toolbar_auto_hide及三个选项资源 | 工具栏支持随按键映射隐藏、全局隐藏或不隐藏 | 统一UI具备明确工具显隐状态和恢复入口，避免全部控件常驻挤占画面 |
| ControlCenterFragment、RemoteDisplaySettingsFragment、NetworkStatusFragment | 存在独立控制中心、画面设置与网络状态组件 | 用控制中心分类展示声音、画面/网络、输入、外设、设备操作；仅呈现本项目已有能力 |
| KeyboardManagerFragment、MouseManagerFragment、GamepadManagerFragment、ExternalDeviceFragment | 键盘、鼠标、手柄和外设有独立管理组件 | 控制模式按需切换，常用快捷键/手柄从面板打开，切换时释放原输入状态 |
| touch_mode、mouse_cursor及手势引导动画 | 区分屏幕触控与鼠标指针；包含拖拽、滚轮、缩放、切屏等引导素材 | 首轮明确触控/相对鼠标语义，按实际能力提供简短操作提示；未实现手势不作为可用功能展示 |
| assets/fullkeyboard/*.json | Windows主键区6行74键、Mac主键区6行73键；另有5行14键数字区和5行13键功能区 | 键盘采用结构化分区而非一长串按钮；本轮优先复用现有快捷键，完整键盘与编辑器仍按确认范围推进 |
| assets/vkplan/default_vk_plan.json | 默认方案13控件，类型有single_key、direction_swipehold、directional_mouse_scroll；位置以rel_x/rel_y及layout描述，另有radius/visibility和按住拖动/锁定参数 | 移动端游戏输入独立于设备设置表单；保留扩展为数据驱动布局的能力，不把完整键位编辑器纳入已实现范围 |
| assets/device/default_controlled_ability_map.json | 按platform和功能版本声明能力，包含画面、声音、键鼠/手柄等 | 同一UI依据真实宿主/平台能力隐藏或禁用控件；已有300KB/s档位只在支持的网页路径显示 |
| color/brand6、brand6_2、brand1 | 分别为#3A7BFC、#F0F4F7、#E8F2FF | 浅色设备页、蓝色主操作、分层背景；画面区域保持深色，采用自己的设计与图标 |

包内没有HTML/JS/CSS页面文件，有228项composeRes资源，DEX包含Compose组件及原生View/Fragment；资源表还包含252个layout项。应描述为混合原生/Compose体系，不能据ZIP里没有res/layout路径就误判成没有XML布局，也不能作为可直接搬入三端的网页模板。

## 实施约束

用户最新要求Android/WPF均使用原生控件。三端复用布局、操作分组和状态规范，分别用网页HTML/CSS、WPF XAML控件和现有.NET Android原生View实现；WPF/Android入口不依赖共享HTML或WebView桥。两端继续使用现有原生视频与输入实现，画面与工具叠放以可点击、无HWND/SurfaceView遮挡为验收条件；必要时面板展开先为工具预留区域。

APK中的keyboard keyCode属于其输入模型，不能直接视为Windows VK或本项目原生扫描码。借鉴键盘分区时，使用本项目自己的逻辑按键与平台转换，保持跨端语义一致。

建议把此前“手机常驻底部四按钮”的方案细化为“可收起快捷入口+控制中心+按需键盘/手柄”；首页仍为设备卡片。APK调研已完成，原生控件方案已记录，修订后的代码范围待确认；尚未修改运行代码。

## 浮动工具入口复核（2026-11-27）

进一步读取ToolbarFloatingButton反汇编：构造器安装OnTouchListener，事件中修改setX/setY；getMovableMin/MaxX/Y限制移动区域；setInitPosition恢复初始坐标；setOnClickListener独立提供点击回调。结合ScreenMenuToolbar和自动隐藏字符串，可确认工具浮动入口、工具栏和控制面板不是三个并列的主导航页面。此前三端同时常驻工作台与控制中心入口的实现需要调整。静态观察未覆盖真实账号/会话页面跳转，不将推断记录为实机验证。
