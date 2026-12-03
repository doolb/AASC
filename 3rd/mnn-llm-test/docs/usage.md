# Qwen3.5 MNN 独立测试 APK

状态：独立Android测试APK已构建、安装并完成当前范围验收；本版固定开启思考，没有网页版。

在AASC根目录运行：

```sh
npm run test:mnn-test
npm run build:apk:mnn-test
```

构建要求本地具有Android SDK/NDK和仓库固定MNN预编译包。模型默认从`res/models/llm/qwen3.5-0.8b-claude-opus-distilled-mnn`读取；可通过`AASC_MNN_TEST_MODEL_DIR`指定已有同版本完整模型目录。输入9文件全部按固定清单校验，不能用同名不同模型替换。构建同时运行JVM测试、生成测试APK及设备验收用instrumentation APK，并检查主包签名、包名、ABI和实际包内模型摘要。

产物路径为`3rd/mnn-llm-test/output/aasc-mnn-qwen35-test.apk`，摘要及模型revision见同目录`build-manifest.json`。包名`com.aasc.mnntest`，可以和普通/Offline显示端并存。首次启动会在本应用私有目录准备完整模型；之后按就绪标记及文件大小复用。

应用中设置大核数、小核数和最大输出token数，再输入问题或通过系统选择图片，点击“开始”。本版固定开启思考；关闭模式按用户要求留到后续。默认2大0小；核数改变在下一次加载或运行时生效。一个请求使用全部选中CPU共同计算，同一时间只接纳一个请求。点击“停止”发出取消，在当前原生步骤结束后返回就绪；“释放”释放本测试应用模型，“清空输出”仅清空界面。

统计分别标明模型准备、最近一次加载、首个可见输出和本次生成耗时。首个可见输出从模型就绪后开始推理起算，不包含此前解包和加载时间。PSS只覆盖本测试进程，native heap单独显示；两者不能相加。工作线程允许CPU列表用于核对实际亲和性，失败时显示系统调度降级。未提供token/s，避免用字符或chunk数量冒充token计数。

可用ADB安装独立主包：

```sh
adb -s 192.168.1.6:5555 install -r 3rd/mnn-llm-test/output/aasc-mnn-qwen35-test.apk
adb -s 192.168.1.6:5555 shell am start --display 2 --windowingMode 1 -n com.aasc.mnntest/.MainActivity
```

设备验收runner安装与执行：

```sh
adb -s 192.168.1.6:5555 install -r 3rd/mnn-llm-test/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s 192.168.1.6:5555 shell am instrument -w com.aasc.mnntest.test/com.aasc.mnntest.DeviceSmokeInstrumentation
adb -s 192.168.1.6:5555 shell run-as com.aasc.mnntest cat files/device-smoke.json
```

runner对短文本的四个CPU组合（2大、增至4大、1大1小、1小）、图片、思考开启、生成取消及取消后再运行做本地验收，不发送正式端聊天或服务请求。结果的短样本生成成功不等于总体准确率或长稳验收。

只验证默认开启模式的真实界面生成时，可给runner加参数：`am instrument -w -e ui_only true com.aasc.mnntest.test/com.aasc.mnntest.DeviceSmokeInstrumentation`，结果为私有`files/ui-smoke.json`。该用例核对界面固定开启、实际显示生成文本、耗时/CPU/内存及释放按钮。

## 本次已验证产物

544,890,120字节（519.65MiB），SHA-256 `bedc28901fe15f9e27bbc81f8d0e2bb943b21191948088e97180467ab2fff6bd`。最终安装包摘要与本地一致。默认2大核的最终界面短样本（上限16token，含思考输出）统计为：

```text
模型准备 51ms · 最近加载 1314ms
首可见输出 2213ms · 本次生成 6023ms
本进程PSS 628.7 MiB · native heap 158.6 MiB
工作线程允许CPU 4-5
```

原生runner用于底层可调用性、CPU线程及取消检查，其raw非空结果不证明关闭思考成功或语义准确度。当前推荐以固定开启的界面用例验证产品行为；后续关闭模式另行处理。
