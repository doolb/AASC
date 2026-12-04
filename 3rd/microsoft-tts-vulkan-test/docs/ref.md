# 外部参考

- [eSpeak NG 命令行说明](https://github.com/espeak-ng/espeak-ng/blob/master/src/speak-ng.1.ronn)：`-q` 禁止语音输出，`--ipa` / `--sep` 输出音素，`--stdin` 读取文本。本机验证版本 1.52.0，输入补行结束符；只作前处理，不用于生成最终 WAV。
- [eSpeak NG 美国英语音素定义](https://github.com/espeak-ng/espeak-ng/blob/master/phsource/ph_english_us)：英语音素输出的来源。项目映射和音节代码独立实现，不包含微软私有前端或运行库。

- 原 DLL：本机 tts-server/wine/bin/embedded.tts 扩展，版本 SHA-256 与函数定位见 [DLL 复刻设计](design/dll-frontend-replica.md)。仅研究与隔离参考，不进入 CPU 运行时。
- [Ghidra 官方项目](https://github.com/NationalSecurityAgency/ghidra)：本机静态分析使用 11.4.2；生成工程和反编译输出不入 Git。
