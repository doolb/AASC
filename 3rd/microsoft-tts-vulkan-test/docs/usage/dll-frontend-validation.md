# 原 DLL 参考验证

在本组件目录执行普通自测：

```sh
PATH="$PWD/.venv/bin:$PATH" TMPDIR=/mnt/AASC/tmp npm test
```

普通自测不运行 Wine。以下两项是显式隔离参考工具，要求保留本机原 Wine 运行文件和授权资源，不能作为 CPU 服务依赖：

```sh
npm run probe:dll-tones
AASC_TTS_TEXT='我很好，想买两把雨伞。' npm run capture:reference
npm run compare:reference -- .cache/references.json ../tts-server/models/extracted .cache/comparison.json
```

probe 还需要 MinGW；版本不符会在调用内部函数前拒绝。reference 列表为本地 JSON 数组，每项包含 text 和 directory（capture 输出的参考目录）。差分会读取全部编码器分句，完整匹配才退出 0。输出报告区分词界、声调和音素差异；实验不支持某项输入也会报告失败。

模型语言资源仍留在授权模型目录，CPU 服务自动只读加载 ChineseToneData。缺少该文件时保留有限规则，损坏则报错。运行时不执行 DLL，不需要 Wine；eSpeak NG 和 FFmpeg 的既有部署要求保持不变。

不要提交 .cache 内的工具、探针、反编译、PDB、参考张量或 WAV，不打印环境授权。Ghidra/JDK 仅供本机静态研究，不属于生产依赖。
