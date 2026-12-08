AI Workbench — Antigravity 团队共享额度同步客户端
===================================================

前置要求：Node.js >= 22.13（内置 node:sqlite，无需安装依赖）

1. Windows 使用方式
   - 解压到固定目录（例如 C:\Tools\ai-workbench-agy-quota-sync，注册定时任务后请勿删移该目录）。
   - 双击 `setup-win.bat`（或在 PowerShell 运行 `.\sync-win.ps1 -Action setup`）。
   - 输入 Workbench 地址：
     * 备案前走 SSH 隧道：默认 `http://127.0.0.1:13100`
     * 备案后走公网域名：`https://你的域名`
   - 粘贴网页端「账户与用量 -> 共享额度」生成的个人上传密钥（aiw_sq_...，输入不回显）。
   - 提示注册每 5 分钟后台计划任务时输入 Y 即可自动定时同步（采用 wscript 静默直调 Node，无黑框）。

   常用命令（PowerShell）：
   - 立即手动同步：.\sync-win.ps1 -Action sync
   - 备案后切换域名：.\sync-win.ps1 -Action set-url -WorkbenchUrl https://你的域名
   - 查看状态：.\sync-win.ps1 -Action status
   - 取消定时任务：.\sync-win.ps1 -Action uninstall-task

2. Linux / macOS 使用方式
   - 赋予执行权限：chmod +x sync.sh
   - 首次配对：./sync.sh setup http://127.0.0.1:13100
   - 手动同步：./sync.sh sync
   - Linux 注册每 5 分钟 systemd 定时任务：./sync.sh install-timer
   - 备案后切换域名：./sync.sh set-url https://你的域名

隐私与离线说明：
- 本工具只读扫描 ~/.gemini/antigravity-cli 与 ~/.gemini/antigravity 对话库；
- 仅上传按 15 分钟聚合的请求数、Token、等效 USD 与可选总池剩余百分比，不上传对话内容或凭据；
- 断网或 SSH 隧道关闭时静默跳过，连通后自动补传最近 8 天记录并回算比例。
