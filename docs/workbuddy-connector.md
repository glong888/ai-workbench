# WorkBuddy 本机用量同步

成员继续使用 WorkBuddy 桌面端，本机脚本只读扫描 WorkBuddy 已经写在本地的用量事件，聚合成「按天 × 按模型」的 Token 与积分快照，直接上报到 Workbench。Workbench 只保存聚合结果和采样时间，不接收任何对话正文、代码、文件、Cookie 或凭据。

Workbench 的「账户与用量 → WorkBuddy 本机同步」展示个人快照；「用量分析」里会出现一个独立的「WorkBuddy（本机同步）」账户，可按今日 / 本周 / 本月查看模型排行与 Token 趋势。快照超过 24 小时或窗口过期后，页面标注为过期。上传密钥有效期为 30 天，换发会让旧密钥立即失效，撤销后保留上次快照。

![WorkBuddy 本机同步页，展示最近采样、覆盖天数、窗口积分、按模型排行的请求与 Tokens、上传密钥与本机配置步骤](screenshots/workbuddy-connector.png)

## 1. 启用接收端

接收端由 Web 进程的 `AIW_WORKBUDDY_CONNECTOR_ENABLED=true` 启用，默认关闭。模拟上报另外需要 `AIW_WORKBUDDY_CONNECTOR_ALLOW_MOCK=true`，生产环境保持关闭。

```bash
export AIW_DATA_DIR="$(mktemp -d)"
export AIW_WORKBUDDY_CONNECTOR_ENABLED=true
export AIW_WORKBUDDY_CONNECTOR_ALLOW_MOCK=true
npm ci
npm run user -- add wb-test
npm run dev -- --port 3119
```

## 2. 本机配对

先确认本机有 WorkBuddy 数据目录（默认 `~/.workbuddy`，可用 `WORKBUDDY_HOME` 指向别处），然后：

```bash
npm run workbuddy-connector -- status              # 预览本地覆盖范围，不上传
npm run workbuddy-connector -- setup http://127.0.0.1:3119   # 隐藏输入粘贴上传密钥
npm run workbuddy-connector -- sync --dry-run      # 查看聚合结果
npm run workbuddy-connector -- sync                # 真正上报
```

`setup` 会把站点地址、上传密钥和本机数据目录写入 `~/.ai-workbench-workbuddy/local.json`（权限 0600）；可用 `AIW_WORKBUDDY_CONNECTOR_DIR` 改目录。密钥只在网页上显示一次。

## 3. 读取范围与隐私边界

脚本只解析 `<session>.jsonl` 里三种事件：

| 事件 | 取用字段 | 用途 |
| --- | --- | --- |
| `model-usage` | `providerData.usage`（requests / input / output / total、缓存与推理明细）、`providerData.credit`、模型名 | 按天 × 模型的 Token 与积分 |
| `credit-usage` | `providerData.credit` | 工具型任务（转写、生成）积分 |
| `context-usage` | `contextTokens` | 当前上下文占用（仅最新值） |

`message`、`reasoning`、`function_call`、`function_call_result`、文件快照等事件一律跳过；脚本不写入 WorkBuddy 数据目录，也不读取 `workbuddy.db`、`auth` 类文件或浏览器数据。上报体最大 256 KB，最多 400 行，仅保留最近 31 天。

## 4. 定时同步

Windows 可用任务计划程序、macOS/Linux 可用 cron 每 30–60 分钟执行：

```bash
npm run workbuddy-connector -- sync
```

也可以把 `.agents/skills/aiw-workbuddy-usage/SKILL.md` 交给 WorkBuddy 自己，让它在自动化里执行同一条命令。该命令不发起模型对话，只读本地文件并做一次 HTTPS 上报。

## 5. 撤销与排查

- 网页点「撤销上传密钥」后，本机 `sync` 会返回 401，需要重新 `setup`。
- `404`：接收端未启用或地址不对；`415`：请求体不是 JSON；`400`：快照字段不合法或采样时间超窗。
- 怀疑扫描范围异常时，先 `status` 看 `filesScanned` / `eventsScanned` / `firstDate`，再用 `sync --dry-run` 检查聚合后的模型名与 Token 数，最后才上报。
