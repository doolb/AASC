# SSH 会话管理待办

- 待实机联调（可选，需用户提供受控测试 SSH 主机与 `known_hosts`）：验证 `CliSshAdapter` 在真实 OpenSSH 服务端下的 ConPTY 交互式 Shell、`shell.resize` 窗口变化传播及一次性命名管道 `SSH_ASKPASS` 认证。
- 后续可选（非首版）：SFTP 文件传输、Windows Service 宿主封装、双向 mTLS 客户端证书与命令审批流。
