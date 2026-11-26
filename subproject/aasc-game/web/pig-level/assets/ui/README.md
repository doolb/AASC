# 迷途猪参考图 UI 与字体资源

运行时的纸面与主按钮颜料全部由 `../../ui-watercolor.mjs` 离屏 Canvas 程序生成，无生图材质图片依赖。固定种子、多尺度湿润池、羽化积色、颗粒和纸纤维组合为三张缓存图片：日间纸面、夜间纸面、主动作颜料；同一季节/天气只生成一次，缓存最多 8 组。

视觉基准是 `docs/design/assets/mitu-ui-environment-watercolor-reference-v1.png`，生图探索输出和提示词仅保留在本机参考证据目录，不作为游戏资源。真实 DOM 绘制全部文字、按钮、输入、开关与三圈时钟。

## 圆润字体

`mitu-rounded-700-v1.woff2` / `mitu-rounded-900-v1.woff2` 基于 [文渊圆体官方仓库](https://github.com/takushun-wu/WenYuanFonts) 的 `otf/WenYuanRoundedSC-Bold.otf` / `Heavy.otf`，2026-11-26 下载。原许可全文为 `mitu-rounded-OFL.txt`，SIL OFL 1.1。

使用 fontTools 保留 GB2312 汉字、ASCII 与当前游戏文本的字符并转换 WOFF2。衍生字体家族已改名 **Mitu Rounded**，PostScript 名 `MituRounded-Bold` / `MituRounded-Heavy`，不使用原字体保留名称。许可、版权与作者信息保留；字形未修改。少数自定义罕见字使用系统字体回退。

原图文字为生图位图，不含字体文件；采用真实圆润粗体接近其字形，90px 标题、40px 按钮、30px 标签为 724×543 单格校准值。生产界面依视口重排，辅助文字至少 14px，原生输入至少 16px。
