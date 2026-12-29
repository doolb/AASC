# 官方《云·蓝色星原》每日导航包

依据 2026-12-29 官方客户端实机操作整理。仅提供流程知识和人工交接，没有页面识别模板或自动升级动作。每次确认当日状态，未知页面停止。

```navigation-json
{
  "dailyProfileId": "cloud-blue-star-daily",
  "operationalKnowledge": {
    "updatedAt": "2026-12-29",
    "source": "本轮实机记录与用户要求。历史等级不代表当前状态",
    "items": [
      {
        "id": "entry",
        "evidence": "实测",
        "description": "仅使用官方《云·蓝色星原》com.manjuu.promilia.cloud，核对蛮啾通行证、剩余免费时长并进入游戏。每日登录任务和额外活动签到分别核验，不以登录画面证明额外奖励已领。"
      },
      {
        "id": "upgrade",
        "evidence": "实测",
        "description": "按当前角色、灵子和奇波的身份、等级及材料逐项确认。兰香子、来者何人和苗鸡为本轮操作对象，使用少量经验材料并核验升级结果，断线后先核对再继续。"
      },
      {
        "id": "activity",
        "evidence": "实测",
        "description": "日常活跃领取登录、角色升级、灵子升级、奇波升级四项；根据左下实际活跃值核对已解锁宝箱，不追补未达档位。"
      },
      {
        "id": "exit",
        "evidence": "实测",
        "description": "通过云侧栏退出游戏，核对“结束串流并关闭云游戏”，确认后回到首页，等待余额刷新并复核，再强停并验证本地客户端。"
      }
    ]
  },
  "metadata": {
    "id": "netease-cloud-blue-star-daily",
    "name": "官方《云·蓝色星原》每日导航",
    "version": "2026.12.29"
  },
  "scenarios": [
    {
      "id": "daily",
      "title": "蓝色星原每日",
      "priority": 50,
      "navigators": [
        "ui"
      ]
    }
  ],
  "states": [],
  "flows": [
    {
      "id": "manual-daily",
      "scenarioId": "daily",
      "steps": [
        {
          "id": "handoff",
          "kind": "handoff",
          "action": {
            "action": "manual",
            "reason": "verify-blue-star-screen-and-daily-actions"
          }
        }
      ]
    }
  ],
  "goals": [
    {
      "id": "blue-star-daily",
      "title": "蓝色星原每日",
      "kind": "ui",
      "delegate": "ui",
      "scenarioId": "daily",
      "flowId": "manual-daily",
      "period": "daily"
    }
  ]
}
```
