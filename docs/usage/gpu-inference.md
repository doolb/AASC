# 正式GPU推理

桌面当前支持Linux x64硬件GPU：ASR/声纹默认Vulkan Compute，Qwen3.5支持GPU文本和图片，沿用原Chat/Responses接口及llm-server任务。无有效GPU、运行库或模型时报告该能力不可用，不回退CPU。显式选择Android目标仍经原路由。

Android控制端的语音/声纹设置内新增“移动语音GPU”，ASR和声纹可分别选择OpenGL MRT4-FP16（默认）或Vulkan MRT4-FP16，防卡顿默认关闭。配置经AASC连接持久化、广播与重连补发；设备状态显示实际后端和错误。旧APK须更新才能生效。移动LLM继续CPU图文推理，原核数和亲和性设置保留。

防卡顿会缩小提交批次并请求低优上下文/队列，吞吐可能下降；硬件低优能力取决于驱动。它不是固定帧率保证。历史声纹库仍为512维，不需要重注册；测试不会覆盖用户数据库。

开发环境安装CMake、Vulkan/EGL/GLES开发库、glslangValidator及spirv-val。执行npm run prepare:gpu-inference生成正式平台资源；首次缺少MNN源码缓存会从官方仓库检出固定revision，已有不同revision会拒绝构建。Android预编译库沿用prepare:mnnllm-android入口。Linux验证使用GCC14。产物位于src/native/gpu-inference/runtime/linux-x64，包含worker、MNN库和尺寸/SHA256清单，不提交Git。部署代码与模型数据可分目录，分别由AASC_CODE_ROOT与AASC_PROJECT_ROOT确定；图片临时文件默认置于稳定数据根tmp/gpu-inference，可用TMPDIR显式覆盖。

验证命令：

```sh
npm run test:gpu-inference
npm run test:gpu-inference:host
npm run test:gpu-inference:service
AASC_TEST_DEVICE=192.168.1.6:5555 AASC_TEST_DISPLAY=2 npm run test:gpu-inference:device
```

service测试默认现有https://127.0.0.1:8081，临时改变GPU配置后恢复原值。device测试需要最新withserver debug APK、同签名androidTest APK和手机缓存的SenseVoice/ERes2Net/Pyannote/Qwen模型；保留DeX显示屏2，不使用迁到默认屏的Instrumentation运行方式。可通过scrcpy --display-id=2 --mouse=uhid输入。报告位于build/gpu-inference-{host,service,device}-results.json，包含真实设备与本轮runId。

Offline服务包、依赖包与min APK仍需出包机签名生成；待发布状态以release/offline-release-status.json为准。
