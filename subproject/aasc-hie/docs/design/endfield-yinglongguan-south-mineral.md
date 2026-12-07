# 应龙关南侧采集路线

这条路线覆盖《明日方舟：终末地》武陵应龙关南侧，从本次登录所在的浅水弯到稀有矿物区，沿原路返回时采集水边和岩脚的两个萤壳虫点。大地图上可用矿区图标和石涧崖东南的传送点图标对齐画面。起点位于矿区图标正北侧，沿浅水旁的土路向南约 38 米抵达矿区。

| 导航点 | 地图像素 `x, z` | 现场辨认 |
|---|---|---|
| 浅水弯起点 | 538, 353 | 浅水旁的土路 |
| 水边萤壳虫 | 535, 359 | 池边发光草丛 |
| 岩脚萤壳虫 | 537, 362 | 同一块岩石靠土路一侧的发光草丛 |
| 矿区入口 | 534, 370 | 土路旁出现描边的结晶 |
| 矿区东侧接近点 | 538, 378 | 巨大结晶台旁的草地 |
| 矿区西侧接近点 | 533, 379 | 靠回程土路一侧的草地 |

坐标使用最低缩放、对齐后的 960 × 600 大地图截图像素。向右为 `x` 正向，向下为 `z` 正向。11 个网格覆盖实机走过的短路段，包含 9 个截图位置和 5 个走廊插值样本。屏幕像素坐标供局部寻路使用，实地高度和岩石边缘仍需根据画面判断。

2026-12-07 实测矿区由 4/8 降至 0/8。首份拾取回执确认中黯石 ×1，末次采集又核对携带数量由 60 增至 61，确认累计至少到账 2 枚。两处萤壳虫均显示获得 ×3。HIE 给出回程方向，人工读地图和操作视角、键鼠及拾取，末帧位置距起点 1 地图像素。

在 `subproject/aasc-hie` 运行以下命令可重建地图。地图通过既有 NavMesh 和定位接口读取。

```sh
npm run nav-map-build -- --map endfield-yinglongguan-south-mineral --file data/navmesh/surveys/endfield-yinglongguan-south-mineral.json
```

复用文件见 [导航网格](../../data/navmesh/maps/endfield-yinglongguan-south-mineral.navmesh)、[勘测数据](../../data/navmesh/surveys/endfield-yinglongguan-south-mineral.json) 和 [执行伪代码](../spec/endfield-yinglongguan-south-mineral.md)。

## 中层采集提示

[终末地导航包](../../data/packages/cloud-endfield-daily.nav.md) 现在可输出 `pickup-glowbug`（F 萤壳虫）和 `pickup-mid-onyx`（F 中黯石）。两个状态都以同一区域的按键标记、图标和资源名识别当前可拾取对象。中黯石状态对应击碎结晶后出现的拾取提示。两个状态只输出观察结果。

Windows 1280 × 800 简体中文画面上，萤壳虫通过当前实机帧复测，中黯石通过本次采集时的历史帧回放。未击碎结晶、拾取回执、领奖后日常页均未触发采集提示。矿物刷新后还需用另一段实机中黯石画面复测。

在 `subproject/aasc-hie` 下运行 `npm run nav-observe -- data/packages/cloud-endfield-daily.nav.md <截图.png>` 可查看观察状态。Windows 插件返回的 JPEG 可先转存为 PNG 再回放。

### OpenCV 模板和局部 OCR 联合确认

终末地采集观察模式在 Windows 界面的交互区域复用现有 OpenCV 模板。命中后，AASC OCR 读取同一局部截图中的资源名。模板与文字一致时，宿主输出 `collectionPrompt`，包括状态、资源名、原图提示框和两项置信度。模板无命中时跳过 OCR。出现歧义或识别服务异常时，保留未确认状态。

采集观察模式接受 1280 × 800 的 PNG 和 Windows 插件 JPEG。在仓库根目录可用以下命令对单帧验证。

```sh
node subproject/aasc-agent/src/game-nav-cli.js --endfield-collection --image <截图路径>
```

Windows 新抓取的萤壳虫画面和中黯石历史实机帧均返回 `confirmed`。未击碎的矿石、拾取回执和日常页均返回 `absent`。这些结果只表明当前画面中的可拾取提示。
