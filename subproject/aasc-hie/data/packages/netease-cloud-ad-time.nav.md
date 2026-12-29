# 网易云游戏广告时长导航包

目标由 `NeteaseCloudAdTime` 状态控制器执行，节点优先，仅在必要时对当前阶段相关区域进行 OCR。此包描述目标及交接点；通用导航链本身不执行广告闭环。运行方式和限制见子工程使用文档。

## 网易云公共入口与广告识别（2026-12-01）

- **实测**：我的 → 游玩历史按当前排序定位游戏，异步广告可能推移列表。每日福利签到与广告时长分别核对，结果回我的刷新余额。
- **实测**：广告倒计时结束与第三方奖励提示不等于平台到账；以网易奖励秒数及刷新后余额增量核验。显示今日次数已用完时停止，不硬编码8次剩余。
- **待扩展**：2026-12-01小圆X及右下关闭/广告落地页曾令中层unknown；系统安装确认需取消。未知广告布局先人工接续，不能用任意X视作关闭成功。
- **已实现**：保留NeteaseCloudAdTime节点优先、局部OCR循环；本导航包无模板标记，不由通用页面观察器猜测mine/ad/reward/limit状态。

2026-12-11 实测：签到与广告各自领奖；外部应用落地页可返回云客户端重试，只有出现平台奖励弹窗才计入，显示今日次数用完后停止。

中层接入：`NavigationPageRecognizer` 读取已有 markers；下述流程知识不会自动生成点击动作。缺少稳定截图的页面仍需采样。

```navigation-json
{
  "dailyProfileId": "netease-cloud-ad-time",
  "operationalKnowledge": {
    "updatedAt": "2026-12-29",
    "source": "goal与本会话实机记录；历史结果不代表今日完成",
    "items": [
      {
        "id": "verified-ad-controls",
        "evidence": "实测",
        "description": "仅处理结果层上方的关闭按钮，排除素材内关闭按钮。奖励完成后重新确认左上或右上跳过。以网易结果秒数和刷新后的手游余额确认到账。"
      },
      {
        "id": "entry",
        "evidence": "实测",
        "description": "我的 → 游玩历史按当前排序定位游戏，异步广告可能推移列表。每日福利签到与广告时长分别核对，结果回我的刷新余额。"
      },
      {
        "id": "ad-result",
        "evidence": "实测",
        "description": "广告倒计时结束与第三方奖励提示不等于平台到账；以网易奖励秒数及刷新后余额增量核验。显示今日次数已用完时停止，不硬编码8次剩余。"
      },
      {
        "id": "ad-gap",
        "evidence": "待扩展",
        "description": "广告加速弹窗、右下关闭及外部应用落地页按当前画面核验；等待正常倒计时并用明确关闭入口返回，外跳未确认奖励不计成功，未知布局人工接续。"
      },
      {
        "id": "controller",
        "evidence": "已实现",
        "description": "保留NeteaseCloudAdTime节点优先、局部OCR循环；本导航包无模板标记，不由通用页面观察器猜测mine/ad/reward/limit状态。"
      }
    ]
  },
  "metadata": {
    "id": "netease-cloud-ad-time",
    "name": "网易云游戏广告时长",
    "version": "2026.11.24"
  },
  "scenarios": [
    {
      "id": "ad-time",
      "priority": 50
    }
  ],
  "goals": [
    {
      "id": "claim-ad-time",
      "title": "领取广告时长",
      "kind": "ui",
      "delegate": "ui",
      "scenarioId": "ad-time",
      "flowId": "ad-time-runtime",
      "period": "daily"
    }
  ],
  "states": [
    {
      "id": "mine",
      "uis": [
        "mine"
      ],
      "topmost": "mine"
    },
    {
      "id": "ad",
      "uis": [
        "ad"
      ],
      "topmost": "ad"
    },
    {
      "id": "reward",
      "uis": [
        "reward"
      ],
      "topmost": "reward"
    },
    {
      "id": "limit",
      "uis": [
        "limit"
      ],
      "topmost": "limit"
    }
  ],
  "flows": [
    {
      "id": "ad-time-runtime",
      "scenarioId": "ad-time",
      "steps": [
        {
          "id": "controller",
          "kind": "handoff",
          "action": {
            "action": "manual",
            "reason": "netease-ad-time-controller"
          }
        }
      ]
    }
  ]
}
```
