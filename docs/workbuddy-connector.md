# WorkBuddy 本机用量同步

成员继续使用 WorkBuddy 桌面端，Windows 单文件 PowerShell 同步程序只读扫描本机 `~/.workbuddy/projects/*/*.jsonl` 里的用量事件，聚合成「按天 × 按模型」的 Token 与积分快照后直接上报到爱之家（AI Workbench）。**不依赖 Git、Node.js 或第三方包，也不上传任何对话正文、代码、文件、Cookie 或凭据。**

同步后的数据会自动汇入：
- 「账户与用量 → WorkBuddy 本机同步」个人快照页
- 「账户与用量 → 用量分析」独立账户「WorkBuddy（本机同步）」
- 首页「AI 工作台」总览、个人模型排行与 WorkBuddy 卡片
- 「团队空间 → 团队排行」、每日昨日冠军评选与「团队空间 → 模型调用榜」

## 1. 服务端启用

在 Web 进程环境变量中配置 `AIW_WORKBUDDY_CONNECTOR_ENABLED=true`（默认关闭）。模拟上报另需 `AIW_WORKBUDDY_CONNECTOR_ALLOW_MOCK=true`，生产环境保持关闭。

## 2. Windows 一键配置（零依赖）

1. 打开「账户与用量 → WorkBuddy 本机同步」（`/ai/workbuddy-connector`），点击「下载 Windows 同步程序」保存 `ai-workbench-workbuddy-sync.ps1`。
2. 点「生成上传密钥」并复制（30 天有效，换发即时失效旧密钥，可随时撤销）。
3. 复制网页上的 PowerShell 一键命令粘贴回车，按隐藏提示粘贴密钥即可完成配对、首次上传与每 5 分钟后台静默增量计划任务注册（原生 COM + `wscript` 无黑框，无需管理员权限，含文件缓存与无变动跳过）。
4. 后续重复运行同一条命令会自动免密钥原地升级脚本并刷新定时任务。

## 3. 读取范围与隐私边界

脚本仅读取 `<session>.jsonl` 中三类计数事件：
- `model-usage`（及带 `providerData.usage` / `rawUsage` 的事件）：请求数、输入/缓存/输出/推理 Tokens、积分与模型名，按 `conversationRequestId + stepSeq` 去重；
- `credit-usage`：工具型任务积分；
- `context-usage`：按时间戳取最新的上下文 Token 占用。

正文消息、思维链文本、工具调用参数与返回值均被跳过。密钥以 Windows DPAPI 加密存储在 `%LOCALAPPDATA%\AI Workbench\WorkBuddy Usage\local.json`，目录权限仅限当前 Windows 账号。

## 4. 常用调试命令

```powershell
# 查看本机扫描范围与聚合概况（不上传）
powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\ai-workbench-workbuddy-sync.ps1 -Action status

# 本地演练聚合输出（不上传）
powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\ai-workbench-workbuddy-sync.ps1 -Action sync -DryRun

# 卸载后台定时任务
powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\ai-workbench-workbuddy-sync.ps1 -Action uninstall-task
```
