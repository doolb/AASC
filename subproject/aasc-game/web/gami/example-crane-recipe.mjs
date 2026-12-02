import {PAPER_THICKNESS} from './paper-topology.mjs';
// 从实际鼠标提交事务提取的动作参数；不包含任何预制面片或逐帧模型。
export const craneRecipe = {
  "version": 1,
  "id": "crane",
  "name": "千纸鹤 · 实时折叠",
  "paper": {
    "front": "#668f99",
    "back": "#f5ead3",
    "thickness": PAPER_THICKNESS,
    "seed": 69970
  },
  "actions": [
    {
      "title": "第一条对角线对折",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            -1,
            1
          ]
        ],
        "dest": [
          1,
          -1
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          0
        ],
        "kind": "corner",
        "index": 0,
        "material": [
          0,
          1
        ]
      },
      "keepAngle": false,
      "body": "把一只纸角折到对角，压出第一条对角折痕。",
      "duration": 3
    },
    {
      "title": "展开，留下对角折痕",
      "type": "unfold",
      "body": "沿刚才的折轴回到起手纸形，保留压出的折痕。",
      "duration": 3
    },
    {
      "title": "另一条对角线对折",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            -1,
            -1
          ]
        ],
        "dest": [
          1,
          1
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          0,
          1
        ],
        "kind": "corner",
        "index": 0,
        "material": [
          0,
          0
        ]
      },
      "keepAngle": false,
      "body": "换另一对纸角，对齐后压出第二条对角折痕。",
      "duration": 3
    },
    {
      "title": "再次展开",
      "type": "unfold",
      "body": "沿刚才的折轴回到起手纸形，保留压出的折痕。",
      "duration": 3
    },
    {
      "title": "对齐第一组对边",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            0.0036580255954681284,
            1
          ]
        ],
        "dest": [
          0.0036580255954681284,
          -1
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          0,
          1,
          3
        ],
        "kind": "edge",
        "index": 0,
        "material": [
          0.5018290127977341,
          1
        ]
      },
      "keepAngle": false,
      "body": "把一条边折到它的对边，让两个角分别对齐。",
      "duration": 3
    },
    {
      "title": "展开横向折痕",
      "type": "unfold",
      "body": "沿刚才的折轴回到起手纸形，保留压出的折痕。",
      "duration": 3
    },
    {
      "title": "对齐另一组对边",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            -1,
            0
          ]
        ],
        "dest": [
          1,
          0
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          0,
          1,
          2,
          3
        ],
        "kind": "corner",
        "index": 0,
        "material": [
          0,
          0.5
        ]
      },
      "keepAngle": false,
      "body": "换另一组对边对齐，补齐最后一条预折痕。",
      "duration": 3
    },
    {
      "title": "展开成四方向折痕",
      "type": "unfold",
      "body": "沿刚才的折轴回到起手纸形，保留压出的折痕。",
      "duration": 3
    },
    {
      "title": "沿折痕收成双正方形",
      "type": "base",
      "state": {
        "version": 1,
        "type": "square",
        "amount": 1,
        "support": [
          0.5,
          0.5
        ]
      },
      "body": "两侧纸层沿四方向折痕同时收拢，形成双正方形底形。",
      "duration": 5
    },
    {
      "title": "上层左边折向中线",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            -0.34060748763785487,
            1.07360607473524
          ]
        ],
        "dest": [
          -5.551115123125783e-17,
          0.9325218339098145
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          5,
          7
        ],
        "kind": "edge",
        "index": 0,
        "material": [
          0.7591541357683597,
          5.347852477114231e-17
        ]
      },
      "keepAngle": false,
      "body": "只折上层的左边，让外边贴齐中线。",
      "duration": 3
    },
    {
      "title": "展开左边留痕",
      "type": "unfold",
      "body": "沿刚才的折轴回到起手纸形，保留压出的折痕。",
      "duration": 3
    },
    {
      "title": "上层右边折向中线",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            0.3362002126762872,
            1.078013349696808
          ]
        ],
        "dest": [
          -2.220446049250313e-16,
          0.938754661933571
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          4,
          7
        ],
        "kind": "edge",
        "index": 0,
        "material": [
          1,
          0.2377294502197621
        ]
      },
      "keepAngle": false,
      "body": "只折上层的右边，让外边贴齐中线。",
      "duration": 3
    },
    {
      "title": "展开右边留痕",
      "type": "unfold",
      "body": "沿刚才的折轴回到起手纸形，保留压出的折痕。",
      "duration": 3
    },
    {
      "title": "折下闭合顶角",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            0,
            0
          ]
        ],
        "dest": [
          -1.1102230246251565e-16,
          0.8284271247461896
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          0,
          1,
          2,
          3,
          4,
          6,
          8,
          10
        ],
        "kind": "corner",
        "index": 0,
        "material": [
          0.5,
          0.5
        ]
      },
      "keepAngle": false,
      "body": "把闭合的顶角向下折，折线经过两侧预折痕的交点。",
      "duration": 3
    },
    {
      "title": "掀起并压实前面纸袋",
      "type": "petal",
      "state": {
        "version": 1,
        "kind": "petal",
        "tip": [
          1,
          0
        ],
        "angle": 180,
        "sign": 1
      },
      "body": "上层纸角向外翻起，两侧沿预折痕向内收，压成细长菱形。",
      "duration": 5
    },
    {
      "title": "翻到背面",
      "type": "flip",
      "body": "整张纸翻到另一面，材料和已有折痕不改变。",
      "duration": 2
    },
    {
      "title": "背面一侧折向中线",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": -1,
        "starts": [
          [
            -0.3646130311289526,
            1.0496005312441423
          ]
        ],
        "dest": [
          0,
          0.8985728687325668
        ],
        "angle": -180,
        "curl": 0,
        "scope": [
          1,
          3
        ],
        "kind": "edge",
        "index": 0,
        "material": [
          5.724761705134011e-17,
          0.7421796531797358
        ]
      },
      "keepAngle": false,
      "body": "翻面后，先把这一侧的外边折向中线。",
      "duration": 3
    },
    {
      "title": "展开这一侧",
      "type": "unfold",
      "body": "沿刚才的折轴回到起手纸形，保留压出的折痕。",
      "duration": 3
    },
    {
      "title": "背面另一侧折向中线",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": -1,
        "starts": [
          [
            0.36471642954507916,
            1.0494971328280156
          ]
        ],
        "dest": [
          1.6653345369377348e-16,
          0.8984266412901526
        ],
        "angle": -180,
        "curl": 0,
        "scope": [
          0,
          3
        ],
        "kind": "edge",
        "index": 0,
        "material": [
          0.2578934605414713,
          0.9999999999999999
        ]
      },
      "keepAngle": false,
      "body": "把另一侧的外边也折向中线，为打开纸袋留痕。",
      "duration": 3
    },
    {
      "title": "展开另一侧",
      "type": "unfold",
      "body": "沿刚才的折轴回到起手纸形，保留压出的折痕。",
      "duration": 3
    },
    {
      "title": "掀开背面，形成鸟基",
      "type": "petal",
      "state": {
        "version": 1,
        "kind": "petal",
        "tip": [
          0,
          1
        ],
        "angle": 180,
        "sign": -1
      },
      "body": "上层纸角向外翻起，两侧沿预折痕向内收，压成细长菱形。",
      "duration": 5
    },
    {
      "title": "收窄第一条外边",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": -1,
        "starts": [
          [
            -0.2176104813631551,
            0.8888553869516278
          ]
        ],
        "dest": [
          5.551115123125783e-17,
          0.8455699709370559
        ],
        "angle": -180,
        "curl": 0,
        "scope": [
          2,
          3,
          5,
          7,
          14,
          16
        ],
        "kind": "edge",
        "index": 0,
        "material": [
          0.10880524068157778,
          0.26267908771073356
        ]
      },
      "keepAngle": false,
      "body": "找到分叉的细尖，把这一侧外边折到中线；这次保留折叠。",
      "duration": 3
    },
    {
      "title": "收窄第二条外边",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": -1,
        "starts": [
          [
            0.22533683518053002,
            0.8702023187780284
          ]
        ],
        "dest": [
          -2.7755575615628914e-17,
          0.8253800354344295
        ],
        "angle": -180,
        "curl": 0,
        "scope": [
          12,
          13,
          14,
          15,
          22,
          23
        ],
        "kind": "edge",
        "index": 0,
        "material": [
          0.7279943782024667,
          0.8873315824097349
        ]
      },
      "keepAngle": false,
      "body": "把同一面另一侧的外边也折到中线，让两个细尖变窄。",
      "duration": 3
    },
    {
      "title": "翻面继续收窄",
      "type": "flip",
      "body": "整张纸翻到另一面，材料和已有折痕不改变。",
      "duration": 2
    },
    {
      "title": "收窄第三条外边",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            -0.18794792087259787,
            0.9604671427826437
          ]
        ],
        "dest": [
          0,
          0.9230819768977907
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          25,
          26,
          28,
          31,
          33,
          35
        ],
        "kind": "edge",
        "index": 0,
        "material": [
          0.22687320979522566,
          0.09397396043629908
        ]
      },
      "keepAngle": false,
      "body": "翻面后，把这一侧的外边向中线收窄。",
      "duration": 3
    },
    {
      "title": "收窄第四条外边",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            0.19204132537394553,
            0.9505847901192113
          ]
        ],
        "dest": [
          -1.1102230246251565e-16,
          0.9123853954543527
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          24,
          25,
          26,
          27,
          28,
          29
        ],
        "kind": "edge",
        "index": 0,
        "material": [
          0.9039793373130272,
          0.7681856138730581
        ]
      },
      "keepAngle": false,
      "body": "收窄最后一条外边，两只细尖将分别折成颈和尾。",
      "duration": 3
    },
    {
      "title": "内反折颈部",
      "type": "reverse",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            -5.441064552294508e-16,
            1.414213562373095
          ]
        ],
        "dest": [
          -0.4964442550604095,
          0.1450580204395709
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          14,
          15,
          20,
          21,
          24,
          27,
          32,
          35
        ],
        "kind": "corner",
        "index": 0,
        "material": [
          2.7755575615628914e-17,
          5.551115123125783e-17
        ],
        "inward": true
      },
      "keepAngle": false,
      "body": "打开一个细尖的两侧纸层，向外斜上方反折，再合拢成颈部。",
      "duration": 5
    },
    {
      "title": "内反折尾部",
      "type": "reverse",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            0,
            1.4142135623730951
          ]
        ],
        "dest": [
          0.5157935106911712,
          0.1635979353239969
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          20,
          21,
          22,
          23,
          32,
          33,
          34,
          35
        ],
        "kind": "corner",
        "index": 0,
        "material": [
          1,
          1
        ],
        "inward": true
      },
      "keepAngle": false,
      "body": "把另一只细尖向身体另一侧斜上方反折，合拢成尾部。",
      "duration": 5
    },
    {
      "title": "向下内反折头尖",
      "type": "reverse",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            -0.49644425506041007,
            0.14505802043957072
          ]
        ],
        "dest": [
          -0.43801693863976787,
          0.5030307705135038
        ],
        "angle": 180,
        "curl": 0,
        "scope": [
          24,
          25,
          26,
          27,
          36,
          37,
          38,
          39
        ],
        "kind": "corner",
        "index": 0,
        "material": [
          0,
          0
        ],
        "inward": true
      },
      "keepAngle": false,
      "body": "打开颈部最尖端，向下反折一小段，再合拢形成头部。",
      "duration": 5
    },
    {
      "title": "展开第一片翼",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": 1,
        "starts": [
          [
            0,
            -0.5857864376269057
          ]
        ],
        "dest": [
          0.022040628536294363,
          1.1707658097873832
        ],
        "angle": 65,
        "curl": 0,
        "scope": [
          0,
          1,
          6,
          7,
          66,
          67,
          70,
          71
        ],
        "kind": "corner",
        "index": 0,
        "material": [
          0,
          1
        ]
      },
      "keepAngle": true,
      "body": "把一片宽翼向外展开，停在约65°，保留立体角度。",
      "duration": 3
    },
    {
      "title": "翻面找到另一片翼",
      "type": "flip",
      "body": "整张纸翻到另一面，材料和已有折痕不改变。",
      "duration": 2
    },
    {
      "title": "展开第二片翼",
      "type": "fold",
      "fold": {
        "handVersion": 2,
        "foldSign": -1,
        "starts": [
          [
            0,
            -0.5857864376269053
          ]
        ],
        "dest": [
          0,
          1.4142135623730951
        ],
        "angle": -65,
        "curl": 0,
        "scope": [
          0,
          1,
          2,
          3,
          6,
          7,
          14,
          15,
          44,
          45,
          58,
          59,
          60,
          61,
          62,
          63
        ],
        "kind": "corner",
        "index": 0,
        "material": [
          1,
          0
        ]
      },
      "keepAngle": true,
      "body": "把另一片宽翼向相反方向展开，也保留约65°。",
      "duration": 3
    },
    {
      "type": "stand",
      "title": "竖起，观察完成的纸鹤",
      "body": "将成品竖起展示。拖动画面可从各个方向观察。",
      "duration": 2
    }
  ]
};
