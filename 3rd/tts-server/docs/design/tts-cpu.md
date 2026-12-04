# 独立 CPU TTS 兼容服务（实验）

复用 `/api/tts`、`/api/voices`、`/api/tts/status`，在 `tts.server` 显式选择 `cpu` 时启动。Wine 仍为默认，CPU 运行进程不使用 Wine 或微软 Linux SDK。

Node 服务执行有界文本前处理，常驻 Python worker 串行复用 CPU 模型。模型路径和解释器使用部署环境，授权只使用 `AASC_TTS_MODEL_LICENSE`。只声明实际支持的晓晓音色；未知音色和未知文本发音应返回明确错误，不静默替换。

HTTP 请求绑定队列项目和 worker：排队断连移除，执行断连回收当前 worker，超时或进程退出失败当前请求并重建 worker，后续请求不得读取上次音频。worker 未就绪时健康检查返回 503，状态注明 experimental。关闭时取消队列并终止子进程。

语速必须通过参考样本确认模型比例语义，长文本设置上限与分句，防止重复历史计算无界增长。生产替代验收独立于 HTTP 成功；多语言、音色或稳定性不足时保留 Wine。
