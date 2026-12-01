// 截图与纸形来自同一次实际鼠标操作；此处只整理说明，不生成折叠几何。
export const examples = [
  {
    "id": "crane",
    "name": "千纸鹤 · 实际折叠记录",
    "summary": "从白纸到成品，33张实际过程截图。可查看步骤，也可打开这只纸鹤的独立副本。",
    "cover": "./example-crane-33-standing-crane.png",
    "desk": "./example-crane-desk.json",
    "steps": [
      {
        "title": "四方向预折痕",
        "body": "两条对角线和两组对边分别对齐，压平后点“展开上一折”，留下四方向折痕。",
        "image": "./example-crane-01-four-creases.png"
      },
      {
        "title": "扶住中心，收拢",
        "body": "点“按住”并选择纸中心；抓标记纸角，沿箭头拖到目标圆环。",
        "image": "./example-crane-02-collapse.png"
      },
      {
        "title": "压实双正方形",
        "body": "进度到位后点“压实底形”，再“松开扶纸”和“居中”。",
        "image": "./example-crane-03-square-base.png"
      },
      {
        "title": "为上层纸袋留痕",
        "body": "上层左右外边各折向中线，压平后展开。再把闭合顶角向下折，折线对齐两侧预折痕交点。",
        "image": "./example-crane-04-front-prepared.png"
      },
      {
        "title": "掀开前面的纸袋",
        "body": "抓最上层的下角，沿箭头向上拖。两侧沿刚才的预折痕收进去。",
        "image": "./example-crane-05-petal-open.png"
      },
      {
        "title": "压实第一面",
        "body": "纸袋打开到位后点“压实纸瓣”，得到一面细长的菱形。",
        "image": "./example-crane-06-front-petal.png"
      },
      {
        "title": "翻面，完成鸟基",
        "body": "点“翻面”和“居中”。未打开的尖角现在朝上；左右外边向中线留痕，再掀起这一层并压实。",
        "image": "./example-crane-07-bird-base.png"
      },
      {
        "title": "收窄四条外边",
        "body": "找到分叉的两个细尖，把这一端左右外边折向中线并压平；翻面重复。本次不展开。",
        "image": "./example-crane-08-narrowed.png"
      },
      {
        "title": "选择颈部纸层",
        "body": "点“选纸层”，再点一个细尖；在候选层中查看高亮，选靠近自己的纸瓣。",
        "image": "./example-crane-09-neck-layers.png"
      },
      {
        "title": "拖出颈部目标",
        "body": "把选中的细尖向外斜上方拖，松手后保留预览，暂不压平。",
        "image": "./example-crane-10-neck-target.png"
      },
      {
        "title": "开始颈部内反折",
        "body": "点“内反折”。纸形回到这次反折的起点，进度从0%开始。",
        "image": "./example-crane-11-reverse-start.png"
      },
      {
        "title": "打开颈部两侧",
        "body": "向右拖进度。图中约25%，两侧纸层沿折脊向相反方向打开；可向左回拖。",
        "image": "./example-crane-12-neck-open.png"
      },
      {
        "title": "颈部合拢到位",
        "body": "继续拖到100%，细尖沿新折痕反折，两侧纸层重新合拢。",
        "image": "./example-crane-13-neck-closed.png"
      },
      {
        "title": "确认颈部",
        "body": "点“合拢并确认”，留下这次反折。",
        "image": "./example-crane-14-neck.png"
      },
      {
        "title": "选择尾部纸层",
        "body": "再次点“选纸层”，在另一细尖的候选层中确认高亮。",
        "image": "./example-crane-15-tail-layers.png"
      },
      {
        "title": "拖出尾部目标",
        "body": "把另一细尖向身体另一侧斜上方拖，松手后点“内反折”。",
        "image": "./example-crane-16-tail-target.png"
      },
      {
        "title": "尾部反折中",
        "body": "图中进度约75%。此前的颈部会沿原折痕配合打开，合拢时恢复。",
        "image": "./example-crane-17-tail-reverse.png"
      },
      {
        "title": "完成颈和尾",
        "body": "把进度拉到100%，点“合拢并确认”。两个细尖已分居身体两侧。",
        "image": "./example-crane-18-neck-tail.png"
      },
      {
        "title": "拖出头尖目标",
        "body": "在颈的最尖端向下拖一小段，保留预览，准备形成头部。",
        "image": "./example-crane-19-head-target.png"
      },
      {
        "title": "内反折头尖",
        "body": "点“内反折”，再向右拖进度。图中为反折途中，两侧纸层正在合拢。",
        "image": "./example-crane-20-head-reverse.png"
      },
      {
        "title": "确认头部",
        "body": "进度到100%后点“合拢并确认”。头尖向下折，颈部其余部分保持。",
        "image": "./example-crane-21-head.png"
      },
      {
        "title": "选择第一片宽翼",
        "body": "点“选纸层”，选择身体上方较宽的翼片，查看高亮确认。",
        "image": "./example-crane-22-wing-layers.png"
      },
      {
        "title": "拖动第一片翼",
        "body": "把宽翼尖端朝身体另一侧拖，松手后保留折角预览。",
        "image": "./example-crane-23-wing-preview.png"
      },
      {
        "title": "第一片翼保持65°",
        "body": "拖“折角”滑块到约65°。这里使用普通折叠，不点内反折。",
        "image": "./example-crane-24-wing-angle.png"
      },
      {
        "title": "保留第一片翼",
        "body": "点“保持角度”，让翼片离开身体平面。",
        "image": "./example-crane-25-first-wing.png"
      },
      {
        "title": "翻面找另一片翼",
        "body": "点“翻面”和“居中”。两片翼的尖端可能靠得很近，需要核对高亮。",
        "image": "./example-crane-26-other-wing.png"
      },
      {
        "title": "选择尚未展开的翼",
        "body": "点“选纸层”，选择仍贴在身体平面上的宽翼，避免重复选到刚展开的翼。",
        "image": "./example-crane-27-second-wing-layers.png"
      },
      {
        "title": "拖动第二片翼",
        "body": "把这一片宽翼的尖端朝身体另一侧拖，松手保留预览。",
        "image": "./example-crane-28-second-wing-preview.png"
      },
      {
        "title": "第二片翼保持65°",
        "body": "将折角设为约65°，再点“保持角度”。",
        "image": "./example-crane-29-second-wing-angle.png"
      },
      {
        "title": "双翼完成",
        "body": "颈、头、尾和两片翼均已折好。接下来切到“摆放”检查各个方向。",
        "image": "./example-crane-30-two-wings.png"
      },
      {
        "title": "旋转检查成品",
        "body": "切到“摆放”，用右键拖动空白处环视。触屏可拖空白处，双指调整视角。",
        "image": "./example-crane-31-crane-view.png"
      },
      {
        "title": "换个方向检查",
        "body": "继续转动视角，检查颈尾和双翼。这里仍是平放姿态。",
        "image": "./example-crane-32-crane-angle.png"
      },
      {
        "title": "竖起展示",
        "body": "在“摆放”里点“竖起展示”，再旋转视角。这就是本示例的实际成品，可打开副本继续查看。",
        "image": "./example-crane-33-standing-crane.png"
      }
    ]
  }
];
