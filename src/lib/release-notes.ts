export interface ReleaseNote {
  id: number;
  version: string;
  publishedAt: string;
  title: string;
  changes: readonly { title: string; description: string }[];
}

export const releaseNotes: readonly ReleaseNote[] = [
  {
    id: 29,
    version: "0.1.29",
    publishedAt: "2026-12-12T18:35:14+08:00",
    title: "AI 发现新增近两个月的模型时间轴，排行榜可切换评测来源",
    changes: [
      { title: "在发现首页看最近上线的模型", description: "打开「AI 发现」就能看到最近收录的三款模型和各榜第一名。搜索框可以查找新模型、工具、Skill 和使用场景。" },
      { title: "沿时间轴查看近两个月的上新记录", description: "「新模型上线」按 OpenRouter 收录的北京时间分月、分日展示。可切换近 7 天、近 30 天或近两个月，点击每日收录图跳到对应日期。手机上点「每日收录」即可展开图表。" },
      { title: "对比同一模型的不同版本", description: "标准版、批量版和免费版合并展示，展开可查看各版本的模型编号、收录时间和价格。点击模型旁的名次可直达对应榜单。" },
      { title: "查看 AI 排行榜的来源与变化", description: "综合能力、编程能力和视觉理解分别展示排名。可查看来源日期、本站最近检查和记录变化的时间，有多个来源时可切换对照。名次变化只与同一来源的上一版比较，来源异常时会提示。" },
    ],
  },
  {
    id: 28,
    version: "0.1.28",
    publishedAt: "2026-12-12T17:32:27+08:00",
    title: "首页集中显示用量和提醒，手机新增底部导航",
    changes: [
      { title: "对照查看用量和趋势", description: "电脑上可以并排查看用量总览和趋势。切换今日、本周或本月，账户和模型排行会一起更新。手机上查看较长的月度趋势时，还可以直接选择日期。" },
      { title: "从「待关注」直达相关页面", description: "首页优先显示同步失败、余额用尽、额度偏低和快照过期等提醒，也会提示预算进度和未来 3 天内的续费或到期事项。点击提醒即可查看对应账户、额度池或账单。" },
      { title: "自定义账户排序", description: "在首页或账户页打开「账户排序」，可以置顶、上移或下移常用账户和额度池。保存后两页共用同一顺序，也可以恢复默认排列。" },
      { title: "一键隐藏首页金额", description: "点击「隐藏首页金额」，即可遮住余额、实扣、预算、订阅价格和估算费用，同时隐藏实扣趋势和排行。当前浏览器会按账号记住选择，其他页面的金额仍可见。" },
      { title: "用手机底部导航切换栏目", description: "在手机上可从屏幕底部直接进入总览、账户、账单、发现和团队。浏览长页面时，无需滚回顶部。" },
    ],
  },
  {
    id: 27,
    version: "0.1.27",
    publishedAt: "2026-12-12T13:23:39+08:00",
    title: "清除预算保留历史，Gemini 用量和额度分开显示",
    changes: [
      { title: "按月份和币种管理预算", description: "在「订阅与账单」中，可以仅清除所选月的预算，也可以从该月起停止沿用。两种操作都保留之前月份的设置。AI 账单体检也会计入沿用的预算。" },
      { title: "区分未同步和零花费", description: "首页会提示实扣金额未知或仅部分同步。用量、账单和资讯分开加载，账单读取失败时可单独重试。" },
      { title: "看清 Gemini 同步进度", description: "首页分别展示设备上报状态、5 小时和周额度。快照超过 2 小时未更新时标记为过期。点击详情可直达对应额度池，手动校准请填写北京时间。" },
      { title: "统一用量统计和模型榜环比", description: "同一设备跨池重复上报的 Gemini 用量按统一规则去重。模型榜只列本期活跃模型，周榜和月榜默认对比上期同期，也可选择完整上期。" },
      { title: "减少刷新对操作的打扰", description: "团队榜减少重复加载用量和头像。关闭更新公告后可先保存正在编辑的内容，再自行刷新页面。手机上的操作提示也会在屏幕内显示。" },
    ],
  },
  {
    id: 26,
    version: "0.1.25",
    publishedAt: "2026-12-09T23:20:00+08:00",
    title: "修复 AI 之王连冠发信、名言沿用与模型榜前五成员排序",
    changes: [
      { title: "连冠次日正常发送 AI 之王邮件并保留历史名言", description: "连续多日获得 AI 之王时每天都会正常发送提醒邮件，不再因与昨日冠军相同而跳过；每日冠军与名言按日期完整保留，连冠当天未重填名言时次日「昨日冠军」会自动沿用上一句名言。" },
      { title: "加固 23:50 评选窗口与团队页状态刷新", description: "评选触发放宽至 23:50–23:59 并支持临时发信失败重试与并发防重；团队页恢复冠军状态定时刷新，停留页面跨过评选时间也会及时弹出名言入口。" },
      { title: "修复全站模型榜前五排序与部署刷新提示", description: "模型榜对请求数、Tokens 与各币种花费分别补齐可见前五并统一并列排序规则；未读公告加载失败关闭后仍正常保留新版本刷新提示。" },
    ],
  },
  {
    id: 25,
    version: "0.1.24",
    publishedAt: "2026-12-09T18:47:20+08:00",
    title: "Gemini 接入 agy-cost 1.3.0 插件",
    changes: [
      { title: "在 Antigravity 的「费用对账」中配对", description: "打开「账户与用量 → Gemini 额度」下载插件。安装后在「同步到爱之家」核对站点地址、粘贴个人上传密钥，可每 5 分钟上报本机用量和等效花费。" },
      { title: "有额度快照时自动同步剩余比例", description: "插件读取近期的 Powertools 或 CLI 状态栏快照后，会随用量一起上传 5 小时和周额度及重置时间。没有快照时仍可同步用量，额度可在网页手动校准。" },
      { title: "保留命令行同步和已配对设备", description: "接入页提供原命令行同步包。迁移沿用同站旧设备标识，在爱之家确认收到 Gemini 两项额度后才会自动清理同站旧任务。" },
    ],
  },
  {
    id: 24,
    version: "0.1.23",
    publishedAt: "2026-12-09T18:33:08+08:00",
    title: "修复模型榜花费隐私、账单与 Gemini 同步",
    changes: [
      { title: "模型榜遵守花费隐私设置", description: "隐藏的花费会从其他成员看到的明细、趋势、总额和环比中排除。请求数与 Tokens 继续参与统计，API 实扣和估算费用可分别查看。" },
      { title: "账单显示同步状态", description: "花费未同步或部分同步时，账单会提示缺失范围。首页按账户展示钱包余额。" },
      { title: "修复 Gemini 历史用量补传", description: "同步客户端按完整的 15 分钟时间段回溯，服务端保护已保存的完整记录，避免旧客户端补传时少计用量。" },
      { title: "改进账户页和移动端操作", description: "账户页展示 WorkBuddy 用量，读取失败可重试。手机端可用下拉菜单进入本机同步，冠军名言可稍后填写，管理后台与公告按需加载。" },
    ],
  },
  {
    id: 22,
    version: "0.1.21",
    publishedAt: "2026-12-09T11:23:00+08:00",
    title: "Windows 全套本机同步升级真无窗后台引擎，新增「一键全机免密钥静音修复」",
    changes: [
      { title: "彻底根治 Windows 定时同步弹黑框与抢焦点", description: "全面修复 Antigravity 同步脚本子进程弹窗与每 5 分钟重复调用 DPAPI/icacls 写盘问题，并同步升级 Antigravity、Codex、WorkBuddy、DeepSeek Harness 与 Pi Agent 全部 5 套 Windows 客户端为三层真实计划任务无窗引擎（conhost --headless → 独立 wscript JScript → wscript VBScript），绕开 Win11 Windows Terminal 弹窗与 VBScript 弃用回退，实现零黑框、不抢焦点后台自动同步。" },
      { title: "新增「一键全机免密钥静音升级」工具与全页入口", description: "5 个本机同步页面顶部均新增一键静音升级横幅：登录后动态下载带 SHA-256 强校验与私有目录隔离的单文件修复脚本，一次自动扫描本机已配对的全部 5 套客户端，免重输密钥原地切换为无窗引擎，完整保留原有启停状态、自定义触发周期与额外任务动作；自检失败时自动回滚原配置，后台同步异常写入本地脱敏错误日志方便排查。" },
    ],
  },
  {
    id: 21,
    version: "0.1.20",
    publishedAt: "2026-12-08T18:46:00+08:00",
    title: "升级「Skill 仓库」场景分类、有/无 Skill 效果对比，并首批精选 15 款实用插件",
    changes: [
      { title: "按高频场景重构 Skill 分类与多维筛选", description: "「AI 发现 → Skill 仓库」（/discover/skills）现按前端 UI、PPT 演示、视频制作、文档报告、研发工作流与专业领域 6 大场景分类，附实时数量统计、适配工具、分发形态与「支持实时对比」筛选；按单文件 ZIP、CLI 套件命令与官方直达三类形态自动匹配主操作按钮。" },
      { title: "新增「没用 Skill vs 用了 Skill」双栏效果对比与实时实测", description: "每条精选 Skill 均配备预生成的有/无 Skill 双栏对比视图（文本与 16:9 沙箱 HTML 预览，iframe 严格零脚本 CSP 隔离）；对纯提示词类单文件 Skill 额外开放「现场实时对比」，调用站点 AI 并发实测用户自定义需求（独立 5 次/日配额、24 小时缓存、不占用常规 20 次站点 AI 配额）。" },
      { title: "首批上架 15 款实测精选插件（覆盖 PPT / 视频 / 文档 / 前端 UI）", description: "精选并验证 Web UI 反模板化设计、impeccable、UI UX Pro Max、Anthropic frontend-design、frontend-slides、Anthropic pptx、baoyu-slide-deck、ffmpeg-skill、Remotion Skills、Humanizer-zh、huashu-report、Anthropic doc-coauthoring 等 12 款主流开源插件，同步升级原有 Handoff、Learn OpenSource 与电赛协作包并补全对比示例与开源许可。" },
    ],
  },
  {
    id: 20,
    version: "0.1.19",
    publishedAt: "2026-12-08T17:06:00+08:00",
    title: "重构「AI 发现」一站式选型与直达工作台，新增 Pi Agent 本机用量同步",
    changes: [
      { title: "「AI 发现」重构为一站式选型与高频工具直达台（/discover）", description: "取消繁琐 5 步弹窗问卷与双份重复报告，改为顶部一句话自然语言直问 + 8 组高频场景一键提问，直接输出「为什么选 + 一键直达按钮 + 匹配团队低价渠道 + Skill ZIP 下载 + 落地步骤」单一决策卡；首页常驻 30 款人工核验官方直达工具库（自动点亮「你已有」与「团队热用」标签）及团队省钱渠道墙，底部直通榜单、早报与 Skill 仓库。" },
      { title: "AI 选型提示词深度接入全站实时数据与涉密零外发红线", description: "AI 选型现实时注入本站最新模型榜单、官价与低价渠道价、近 30 天团队真实热用模型、已发布团队渠道/Skill 索引及脱敏后的个人已配工具栈，杜绝过时与幻觉链接；命中涉密/离线需求时后端硬短路不外发任何云端 AI，所有外部链接统一强校验防注入。" },
      { title: "新增 Pi Agent（pi / PI-Desktop）本机用量同步（感谢 MeltLilityh 贡献）", description: "在「账户与用量 → Pi Agent 本机同步」（/ai/pi-connector）提供零依赖单文件 Windows 脚本，只读扫描 ~/.pi/agent/sessions 会话日志，每 5 分钟 wscript 无黑框增量同步并打通首页总览、用量分析、团队排行、每日冠军与全站模型榜；支持全窗口原子替换防重算白名单、多设备跨机聚合与本地定价 USD 估算，对话正文与凭据不出本机。" },
    ],
  },
  {
    id: 19,
    version: "0.1.18",
    publishedAt: "2026-12-08T11:20:00+08:00",
    title: "新增 DeepSeek 官方余额与 Harness 本机同步，全客户端升级 5 分钟无黑框增量同步",
    changes: [
      { title: "DeepSeek 官方余额接入与 DeepSeek Harness（dsh）Windows 本机同步", description: "支持添加 DeepSeek 官方 API Key 查询账户余额，并在「账户与用量 → DeepSeek 本机同步」（/ai/dsh-connector）提供零依赖单文件 Windows 脚本；默认仅采集 deepseek-official 官方渠道防止与中转站重算，结合官号峰谷定价按天增量估算 CNY 花费并打通全站统计与模型榜。" },
      { title: "四大本机客户端统一升级为每 5 分钟错峰无黑框增量同步", description: "Antigravity、Codex、WorkBuddy 与 DeepSeek Harness 客户端默认同步间隔统一缩短至 5 分钟并错开分钟槽位；Windows 计划任务改用 wscript 静默包装彻底消除黑框闪烁，配合本地文件增量缓存与后台指纹去重显著降低电脑占用（Codex 空闲自动降频，共享额度同步宽限放宽至 8 分钟）。老成员重跑一次对应页面的一键命令即可免密钥原地升级。" },
      { title: "Windows 本机同步引导页重构为 1-2-3 步清晰流程", description: "重构 Codex、WorkBuddy 与 DeepSeek 本机同步页的配对说明为顺序化 1-2-3 步骤卡片，区分首次配对与免密钥原地升级，降低配置与升级误操作。" },
    ],
  },
  {
    id: 18,
    version: "0.1.17",
    publishedAt: "2026-12-07T22:18:00+08:00",
    title: "全站数据安全与加密全面加固，新增团队花费隐藏与个人设置邮箱验证",
    changes: [
      { title: "数据库备份全量 AES-256-GCM 加密与客户端密钥加固", description: "手动备份与服务器每日定时备份全面升级为随机盐 HKDF + AES-256-GCM 加密归档（.db.enc），数据与备份文件收紧为 0600/0700 仅属主权限并支持主密钥平滑轮换；Windows 版 Antigravity 同步脚本同步升级为系统 DPAPI 加密存密钥。" },
      { title: "邮箱验证码登录强校验与个人设置原地验证", description: "登录页邮箱验证码免密登录现仅对已完成验证绑定的邮箱生效，并在「个人设置 → 邮件通知」新增验证状态与原地 6 位验证码验证入口；登录限流同步升级为按 IP 隔离，防止异常流量锁死正常成员。" },
      { title: "团队花费隐私开关与全链路安全边界收紧", description: "在「个人设置 → 团队资料」新增「在团队榜中隐藏我的花费金额」开关（仍正常参与请求数与 Token 排行）；同步落实工作区 Fail-Closed 强隔离、公网中转站与站点 AI 强制 HTTPS、外发 AI 前本地密钥脱敏、代理抓取防 SSRF 以及停用/删号历史备份彻底清理。" },
    ],
  },
  {
    id: 17,
    version: "0.1.16",
    publishedAt: "2026-12-07T19:05:00+08:00",
    title: "新增「WorkBuddy 本机用量同步」（Windows 一键单文件脚本 + 全站榜单打通）",
    changes: [
      { title: "WorkBuddy 本机一键同步（感谢 Qigai111 初始方案贡献）", description: "在「账户与用量 → WorkBuddy 本机同步」（/ai/workbuddy-connector）提供零 Git / 零 Node 依赖的单文件 Windows PowerShell 同步程序一键下载，支持 DPAPI 加密存密钥、免密钥原地升级与原生 COM 注册每 30 分钟后台静默计划任务；只读聚合本地用量事件，对话正文与凭据不出本机。" },
      { title: "打通全站 5 处统计口径", description: "WorkBuddy 本机同步数据现已全面汇入首页总览与个人模型排行、用量分析独立账户、团队排行、每日昨日冠军评选以及全站模型调用榜（/team/models），支持多台电脑跨设备自动聚合。" },
    ],
  },
  {
    id: 16,
    version: "0.1.15",
    publishedAt: "2026-12-07T16:48:00+08:00",
    title: "全站模型调用榜升级独立入口并重做平滑走势对比图",
    changes: [
      { title: "独立一级入口，多处一步直达", description: "在「团队空间」新增「模型调用榜」独立栏目（/team/models），并在首页「模型排行」卡片与快捷区新增直达入口，无需再层层翻找；原「AI 榜单与比价 → 本站调用」入口继续兼容保留。" },
      { title: "同坐标系平滑多模型走势图与统一比例迷你日柱", description: "新增顶部核心 KPI 速览条与同 Y 轴 Top 5 平滑单调曲线对比图（支持一键切换全站总趋势、点击图例单独聚焦、任意模型加入对比及悬停全模型详情浮卡）；单日视角自动切换为直观横向对比柱图；榜单行内改用统一比例的圆角迷你日柱，并补齐 Top 3 徽章与调用来源标签。" },
    ],
  },
  {
    id: 15,
    version: "0.1.14",
    publishedAt: "2026-12-07T15:52:00+08:00",
    title: "登录页新增邮箱验证码登录与头像更改、反重力光标全面升级",
    changes: [
      { title: "登录页支持邮箱验证码登录与顺手换头像（Reagan17-hub · PR #8）", description: "支持已绑定邮箱的 6 位验证码登录与登录后原地完成邮箱验证绑定（防枚举、60 秒冷却、单次消费）；同时支持在登录页直接预览并更换头像，认证通过后原子写入。" },
      { title: "反重力光标 120fps 手感与全宽双栏光学设置台（Reagan17-hub · PR #9）", description: "重构个人设置页「光标交互」为全宽双栏光学工作台，新增 3 套场景方案、6 套双色光谱与实时光学试玩台；卡片离场与激光游标物理平滑升级，并新增 1px 局部跟随扫光边框（默认关闭零侵入）。" },
    ],
  },
  {
    id: 14,
    version: "0.1.13",
    publishedAt: "2026-12-06T18:06:00+08:00",
    title: "新增「本站模型调用榜」、反重力光标移入个人设置并修复弹窗体验",
    changes: [
      { title: "AI 榜单新增「本站调用」标签（Floatw007 · PR #5）", description: "在「AI 发现 → 榜单与比价」新增本站模型调用榜，汇总全体成员在 Sub2API、Codex 与 Gemini 的真实调用，支持今日/本周/本月周期与请求数/Tokens/API 实扣切换，附近 7 天趋势悬停查看与点击展开 Top 5 成员明细。" },
      { title: "反重力光标迁入个人设置并修复弹窗与闪烁问题（Reagan17-hub · PR #4 / #7）", description: "将光标交互开关迁入右上角「个人设置」，新增 3 套光标外观、尺寸与动效强度滑块、全页 4° 卡片微重力悬浮开关及即时手感试玩；修复切回页面、打开原生弹窗及 Edge/Chromium 下指针时隐时现问题（默认关闭零侵入）。" },
    ],
  },
  {
    id: 13,
    version: "0.1.12",
    publishedAt: "2026-12-06T17:04:00+08:00",
    title: "工作台新增可选「反重力光标交互」彩蛋（感谢 Reagan17-hub 贡献）",
    changes: [
      { title: "可选 Antigravity 反重力鼠标交互", description: "默认关闭、按需懒加载，不影响日常使用与手机端。桌面端可在页面底部点击「光标交互」或按 Alt + G 开启体验，支持 4 种物理场、3 套二阶弹簧手感、多种光环配色与明暗模式自适应（由成员 Reagan17-hub 通过 PR #3 贡献）。" },
    ],
  },
  {
    id: 12,
    version: "0.1.11",
    publishedAt: "2026-12-06T13:07:00+08:00",
    title: "修复深色模式下 AI 选型卡片与多处组件对比度问题",
    changes: [
      { title: "全面适配系统深色模式", description: "修复「AI 发现」选型点评卡片、选型页横幅、每日冠军宣言弹窗、操作提示条与图表网格线在深色系统主题下出现浅底浅字或过亮的问题，统一改用自适应深浅色主题变量，并补充 color-scheme: dark 适配系统滚动条与原生表单控件。" },
    ],
  },
  {
    id: 11,
    version: "0.1.10",
    publishedAt: "2026-12-06T13:02:00+08:00",
    title: "升级站点更新推送机制、Codex 定时任务改用原生 COM 接口",
    changes: [
      { title: "自动感知线上新版本与热修并支持一键刷新", description: "浏览器切回窗口即时检查线上最新版本：有新版本公告时点「知道了并刷新页面」自动加载最新前端代码；线上发布热修时右下角自动弹出轻量刷新提示，不再需要手动按 Ctrl+F5。" },
      { title: "Codex Windows 后台定时任务改用原生 COM 接口", description: "彻底绕开 PowerShell 5.1 的 ScheduledTasks 参数集冲突，无需管理员权限即可稳定注册每 15 分钟后台同步任务，支持笔记本电池运行。" },
    ],
  },
  {
    id: 10,
    version: "0.1.9",
    publishedAt: "2026-12-06T12:41:00+08:00",
    title: "Codex 本机同步体验修复与账户额度页补全",
    changes: [
      { title: "账户额度页直接展示 Codex 5 小时与周额度", description: "「账户与用量 → 账户额度」页现已直接显示本机同步的个人 Codex 5 小时与周剩余额度进度条，并隐藏无意义的 0/未知积分显示。" },
      { title: "Codex Windows 同步流程合二为一并修复兼容性", description: "合并「首次配置」与「本机升级」为唯一一键命令，自动识别本机是否已配对（已配对免输密钥自动升级并注册 15 分钟计划任务）；自动识别系统下载目录与 D/E 盘 Download(s)，修复 PowerShell 5.1 定时任务注册及续聊会话 Tokens 重复累加问题。" },
    ],
  },
  {
    id: 9,
    version: "0.1.8",
    publishedAt: "2026-12-06T11:25:00+08:00",
    title: "首页总览与排行口径统一、GLM 额度置顶展示",
    changes: [
      { title: "首页总览、趋势与排行口径全面统一", description: "个人总览、每日趋势、账户排行与模型排行统一默认按全来源 Tokens 汇总（涵盖中转站、Gemini、Codex 与 GLM），排行扩展至前 5 名并支持一键切换 Tokens / 请求数 / API 实扣。" },
      { title: "额度与余额清晰分组，GLM 额度一眼可见", description: "右侧卡片分为「套餐额度」与「中转站余额」两组：GLM Coding Plan、Gemini 与 Codex 统一进度条样式并置顶展示，同站点共享同一钱包余额的多个 Sub2API Key 自动合并去重。" },
      { title: "支持同步智谱 GLM 日用量", description: "同步 GLM Coding Plan 额度时自动尝试拉取日请求数与 Tokens，入库后并入个人总览、趋势图、用量明细与团队榜。" },
    ],
  },
  {
    id: 8,
    version: "0.1.7",
    publishedAt: "2026-12-06T11:00:00+08:00",
    title: "统一团队 AI 用量榜、修正每日冠军口径并升级 Codex 自动同步",
    changes: [
      { title: "每日冠军与团队用量榜口径统一", description: "每日 23:50 按所有渠道合计总 Tokens（中转、Gemini、Codex）评选昨日冠军，同分按请求数决出；团队用量榜简化为统一总榜，不再拆分子渠道。" },
      { title: "Codex 支持 Windows 定时同步与本地用量上报", description: "Windows 配置程序新增每 15 分钟后台计划任务，自动刷新 5 小时与 7 天额度，并汇总最近 8 天本地会话的请求数与 Tokens，并入个人用量明细、团队总榜与每日冠军。已配对电脑可在「Codex 本机同步」页一键升级，免重配密钥。" },
    ],
  },
  {
    id: 7,
    version: "0.1.6",
    publishedAt: "2026-12-06T10:22:00+08:00",
    title: "修复 Gemini 额度刷新后网页不显示的问题",
    changes: [
      { title: "同步客户端自动识别本机额度快照", description: "同步包新增支持读取 agy-cost-check 与桌面端 agy-powertools 的实时额度快照，重新下载或更新 sync.mjs 后即可自动上报 5 小时与周剩余额度。" },
      { title: "修复满额刷新后的周期显示", description: "额度主动刷新或重置回 100% 时，服务端会保留最新重置时间，避免当前周期被误判过期而不显示。" },
    ],
  },
  {
    id: 6,
    version: "0.1.5",
    publishedAt: "2026-12-05T20:36:48+08:00",
    title: "头像上传上限提高到 10 MB",
    changes: [
      { title: "支持上传更大的头像", description: "个人设置可上传最大 10 MB 的 PNG、JPEG、GIF 或 WebP 图片。较大的图片会自动缩小后保存。" },
    ],
  },
  {
    id: 5,
    version: "0.1.4",
    publishedAt: "2026-12-05T20:25:13+08:00",
    title: "团队领奖台深色模式可读性修复",
    changes: [
      { title: "前三名姓名和用量更清楚", description: "领奖台的底色与文字随系统配色切换，长代号会换行显示。" },
    ],
  },
  {
    id: 4,
    version: "0.1.3",
    publishedAt: "2026-12-05T20:02:50+08:00",
    title: "冠军通知支持 QQ 邮箱发信",
    changes: [
      { title: "冠军邮件支持 QQ 发件", description: "站点启用 QQ 邮箱发信后，冠军通知会发送到成员在个人设置里填写的收件邮箱。" },
    ],
  },
  {
    id: 3,
    version: "0.1.2",
    publishedAt: "2026-12-05T19:50:24+08:00",
    title: "个人头像与收件邮箱",
    changes: [
      { title: "自定义团队头像", description: "在「个人设置 → 团队资料」上传或恢复默认头像，团队排行会显示你的头像。" },
      { title: "设置通知收件邮箱", description: "在「个人设置 → 邮件通知」填写收件邮箱，供每日冠军邮件使用。邮箱仅本人可见，留空即可停止接收。" },
    ],
  },
  {
    id: 2,
    version: "0.1.1",
    publishedAt: "2026-12-05T19:39:48+08:00",
    title: "账单操作反馈与工作台界面更新",
    changes: [
      { title: "付款和预算操作有即时反馈", description: "登记或删除付款、保存或清除预算后，账单页会显示操作结果。" },
      { title: "首页和个人设置更易使用", description: "首页加载时显示内容占位，修改密码时显示新密码的强度。" },
      { title: "适配深色显示和打印", description: "页面配色会跟随系统的深色设置，打印时会隐藏导航和操作按钮。" },
    ],
  },
  {
    id: 1,
    version: "0.1.0",
    publishedAt: "2026-12-05T17:13:14+08:00",
    title: "订阅账单、团队排行与周额度提醒",
    changes: [
      { title: "订阅和账单放到一起", description: "每项订阅可展开查看所选月份的分摊和已登记实付。点「记付款」即可把一笔已经发生的扣款关联到该订阅。" },
      { title: "团队花费按实际口径统计", description: "中转站的 USD 计量按 1:1 记为人民币，月付和年付订阅按日分摊，有效账期内的费用计入排行。" },
      { title: "首页提醒周额度即将重置", description: "周额度旁显示北京时间和倒计时。距离重置不超过 24 小时且剩余至少 50% 时，会提示「需要开蹬」。" },
    ],
  },
];

export const latestReleaseId = releaseNotes[0]?.id ?? 0;
