# 外部参考

- [Origami.me：传统纸鹤教程](https://origami.me/crane/)：核对基础折痕、方形收拢、选上层花瓣折、颈尾及内反折头所需动作；2026-11-30查阅。用于单鼠标完整流程验收，不作为直接切换预成型模型的实现指令。

- [Position Based Dynamics（作者原文）](https://matthias-research.github.io/pages/publications/posBasedDyn.pdf)：折纸抓取的交替位置约束投影思路参考。当前实现仅使用材料长度、面内对角线及抓点约束，不是该论文完整动力学系统；实现见 spec/gami.md。

- [Origami-Fun：传统纸鹤12步图解](https://www.origami-fun.com/origami-crane.html)：2026-12-01查阅；重点核对收窄后的颈尾预折痕、内反折及头部反折，与现有普通拖折区分。[同图解公开PDF](https://911memorial.org/sites/default/files/inline-files/origami-crane_0.pdf)。
- [Origami.me：传统纸鹤28步](https://origami.me/crane/)：2026-12-01重新查阅；第15至25步采用翻层、抬尖、翻回和侧向调整，第27步内反折头，第28步展开双翼。步骤拆分与Origami-Fun不同，不机械混合两条路线。

## 100g/m²参考纸厚

Mondi Color Copy Original 100g/m²厂商技术表给出106±4µm厚度，当前折纸以106µm与20cm方纸标定，内部厚度0.00106，界面0.053%。

[厂商技术表](https://eu.evocdn.io/dealer/1458/catalog/product/documents/tds-color-copy-original-100gsm-en_1663942036.pdf)
