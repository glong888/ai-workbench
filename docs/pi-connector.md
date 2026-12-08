# Pi Agent 本机用量同步

把 pi coding agent（含 PI-Desktop）在本机消耗的 Tokens、请求数与估算花费同步到 AI Workbench，汇入首页总览、用量分析、团队排行与全站模型调用榜。与 Codex / WorkBuddy / DeepSeek Harness 本机同步同构：零 Git / 零 Node 依赖的单文件 Windows PowerShell 脚本，对话正文与凭据不出本机。

## 数据来源

pi 把每个会话追加写入 JSONL 日志：

```
~/.pi/agent/sessions/<项目目录>/<时间戳>_<会话ID>.jsonl
```

自定义数据目录由环境变量 `PI_CODING_AGENT_DIR` 指定。脚本只读取其中 `type === "message"` 且 `message.role === "assistant"` 的条目，提取：

| 字段 | 含义 |
| --- | --- |
| `usage.input` | 未命中缓存的输入 Tokens |
| `usage.cacheRead` | 缓存命中输入 Tokens |
| `usage.cacheWrite` | 缓存写入 Tokens |
| `usage.output` | 输出 Tokens |
| `usage.totalTokens` | 总 Tokens（缺失时按分项求和） |
| `usage.cost.total` | pi 按本地模型定价计算的 USD 花费；为 0 视为未知 |
| `message.provider` / `message.model` | 渠道与模型 |
| `message.timestamp` | 毫秒时间戳，归入北京时间日期 |

不读取、不缓存、不上报任何消息正文、工具结果、代码或 API Key。

## 启用与配对

1. 服务器在 `.env.local` 设置 `AIW_PI_CONNECTOR_ENABLED=true` 并重启 Web（模拟上报另需 `AIW_PI_CONNECTOR_ALLOW_MOCK=true`）。
2. 登录 Workbench，打开「账户与用量 → Pi Agent 本机同步」（`/ai/pi-connector`）。
3. 点击「下载 Windows 同步程序」保存 `ai-workbench-pi-sync.ps1`。
4. 复制页面生成的 PowerShell 一键命令，在 Windows PowerShell 窗口粘贴回车。脚本自动检查站点连接、扫描本机会话并提示输入上传密钥。
5. 在页面点击「生成上传密钥」（自动复制），切回 PowerShell 右键粘贴回车。首次同步成功后自动注册每 5 分钟静默计划任务 `AIWorkbenchPiUsageSync`（wscript 包装，无黑框）。

已配对的电脑重跑同一命令即可免密钥原地升级。内网测试可用页面「高级选项」生成 SSH 隧道命令（本机 `13100` → 服务器 `3100`）。

## 同步语义

- **全窗口幂等覆盖**：每次扫描最近 31 天窗口内的全部会话，按「日期 × provider × 模型」聚合后上报；服务端按 `(用户, 设备, 日期, provider, 模型)` 覆盖写入。重复上报、跨天长会话、补跑都不会重算。
- **按文件增量缓存**：本地缓存每个会话文件的 mtime / 大小与聚合结果，未变化的文件直接复用；缓存损坏或白名单变化时自动重建。
- **无变动跳过**：后台同步比对快照指纹，30 分钟内无变化不重复上传。
- **多设备聚合**：多台电脑各自配对同一账号，服务端按设备分别存储、按用户汇总。
- **防重算白名单**：默认采集全部 provider。若 pi 走的渠道已作为中转站账户接入工作台，可在页面高级选项填写「仅统计这些 provider」，或在命令行追加 `-AllowProviders anthropic,openai`（最多 20 个）。

## 命令行参数

```powershell
.\ai-workbench-pi-sync.ps1 -Action setup -WorkbenchUrl https://ai.example.com   # 首次配对 / 免密钥升级
.\ai-workbench-pi-sync.ps1 -Action sync                                          # 手动同步一次
.\ai-workbench-pi-sync.ps1 -Action sync -DryRun                                  # 只扫描预览，不上传
.\ai-workbench-pi-sync.ps1 -Action status                                        # 查看配对与扫描摘要
.\ai-workbench-pi-sync.ps1 -Action install-task                                  # 重新注册计划任务并同步
.\ai-workbench-pi-sync.ps1 -Action uninstall-task                                # 移除计划任务
```

可选参数：`-PiHome <目录>`（覆盖 `PI_CODING_AGENT_DIR` / `~/.pi/agent`，也可直接传 `~/.pi`）、`-AllowProviders <列表>`、`-IntervalMinutes <5-120>`、`-SkipTask`、`-Quiet`。

## 安全与存储

- 上传密钥形如 `aiw_pi_…`，30 天有效，服务端只存哈希；页面可随时撤销，改密 / 停用账号自动失效。
- 本机密钥用 Windows DPAPI 加密保存在 `%LOCALAPPDATA%\AI Workbench\Pi Agent Usage\`，目录权限收紧为仅当前用户。
- 上报仅接受 HTTPS 站点或本机测试地址；快照限 256 KB、400 行，采样时间须在 24 小时窗口内。
- 服务端按用户隔离存储（`pi_usage_daily`），团队榜只展示汇总；「隐藏我的花费」开关同样生效。

## 常见问题

- **提示找不到 Pi Agent 数据目录**：确认本机运行过 pi 且存在 `~/.pi/agent/sessions`；自定义目录用 `-PiHome` 或 `PI_CODING_AGENT_DIR` 指定。
- **花费显示未知**：pi 对缺少定价的自定义渠道模型记 0 成本，工作台按未知处理；Tokens 与请求数不受影响。
- **404 找不到上报接口**：服务器未设置 `AIW_PI_CONNECTOR_ENABLED=true` 或未重启 Web。
- **与中转站重复统计**：用 provider 白名单排除已接入的渠道。