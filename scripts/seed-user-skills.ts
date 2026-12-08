/**
 * Idempotent seed script that publishes the team's curated Skill catalog
 * (scenario categories, ZIP/CLI/link distributions, before/after text & HTML comparisons,
 * and compliant MIT license notices) keyed by stable `seed_key`.
 *
 * Safety invariants:
 * - Only updates rows owned by matching `seed_key` (or legacy first-3 exact titles).
 * - Never overwrites unrelated user-authored entries that happen to share a title.
 * - Never re-publishes an entry that the owner manually withdrew (`published_at IS NULL`).
 *
 * Usage:
 *   node --env-file-if-exists=.env.local --import=tsx scripts/seed-user-skills.ts
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../src/db/client";
import { indexPublishedShare, listWorkspaceUsers } from "../src/db/identity";
import type { DemoRenderMode, SkillCategory, SkillDistribution } from "../src/lib/library";
import { nowIso } from "../src/lib/time";
import { inWorkspace } from "../src/lib/workspace";
import {
  HTML_DEMO_ANTHROPIC_FD_AFTER,
  HTML_DEMO_ANTHROPIC_FD_BEFORE,
  HTML_DEMO_DESIGN_SYSTEM_AFTER,
  HTML_DEMO_DESIGN_SYSTEM_BEFORE,
  HTML_DEMO_FRONTEND_CRAFT,
  HTML_DEMO_FRONTEND_SLOP,
  HTML_DEMO_IMPECCABLE_AFTER,
  HTML_DEMO_IMPECCABLE_BEFORE,
  HTML_DEMO_SLIDE_AFTER,
  HTML_DEMO_SLIDE_BEFORE,
} from "./curated-skills/html-demos";
import {
  AIW_MIT_LICENSE_TEXT,
  HUMANIZER_ZH_LICENSE_TEXT,
  HUMANIZER_ZH_REVISION,
  HUMANIZER_ZH_SKILL_MD,
  HUMANIZER_ZH_SOURCE_URL,
  WEB_UI_ANTI_SLOP_SKILL_MD,
} from "./curated-skills/humanizer-zh";

interface SeedSkillSpec {
  seedKey: string;
  legacyTitle?: string;
  legacyBodyMarker?: string;
  title: string;
  category: SkillCategory;
  distribution: SkillDistribution;
  installCmd?: string;
  prerequisites?: string;
  url?: string;
  sourceCommit?: string;
  licenseText?: string;
  task: string;
  tool: string;
  version: string;
  license: string;
  tags: string;
  promptExample: string;
  demoBaseline: string;
  demoOutcome: string;
  demoRenderMode: DemoRenderMode;
  demoLive: boolean;
  body: string;
}

const CURATED_USER_SKILLS: readonly SeedSkillSpec[] = [
  // ===================== 前端 UI =====================
  {
    seedKey: "curated:web-ui-anti-slop",
    title: "Web UI 反模板化设计 · 轻量版",
    category: "frontend",
    distribution: "inline",
    prerequisites: "零依赖（单文件即插即用）",
    licenseText: AIW_MIT_LICENSE_TEXT,
    task: "快速消除网页、仪表盘与产品卡片的“紫蓝渐变 + 均匀圆角卡片”AI 模板味，强制克制配色、等宽数字与清晰层级，适合日常前端开发与网页现场 HTML 对比实测。",
    tool: "Antigravity, Claude Code, Codex, OpenCode, Cursor",
    version: "1.0.0",
    license: "MIT",
    tags: "前端UI, 反AI味, HTML, CSS, 视觉设计",
    promptExample: "帮我设计一个 AI 账单工作台的产品首屏卡片，突出多中转站管理、本月预算进度和接入通道数据。",
    demoBaseline: HTML_DEMO_FRONTEND_SLOP,
    demoOutcome: HTML_DEMO_FRONTEND_CRAFT,
    demoRenderMode: "html",
    demoLive: true,
    body: WEB_UI_ANTI_SLOP_SKILL_MD,
  },
  {
    seedKey: "curated:pbakaus-impeccable",
    title: "Impeccable · 工业级前端设计总监",
    category: "frontend",
    distribution: "cli",
    installCmd: "npx impeccable install",
    prerequisites: "Node.js（安装后自带二进制规则检测器，覆盖 20+ 主流 Agent）",
    url: "https://github.com/pbakaus/impeccable",
    task: "GitHub 12 万星爆款前端设计套件：提供 shape / critique / audit / polish / bolder / quieter / typeset / live 共 24 条设计指令与 62+ 静态检查规则，系统性消除 AI Slop。",
    tool: "Antigravity, Claude Code, Codex, OpenCode, Cursor, Pi",
    version: "4.13.1",
    license: "Apache-2.0",
    tags: "前端UI, 设计审计, 反AI味, UI组件, 网页设计",
    promptExample: "/impeccable critique 并重构我们的系统部署与监控中心，去掉高饱和彩虹渐变卡与杂乱按钮，建立清晰的运维信息层级。",
    demoBaseline: HTML_DEMO_IMPECCABLE_BEFORE,
    demoOutcome: HTML_DEMO_IMPECCABLE_AFTER,
    demoRenderMode: "html",
    demoLive: false,
    body: "",
  },
  {
    seedKey: "curated:ui-ux-pro-max",
    title: "UI/UX Pro Max · 离线设计系统知识库",
    category: "frontend",
    distribution: "cli",
    installCmd: "npx ui-ux-pro-max-cli init --ai antigravity --global",
    prerequisites: "Python 3（仅标准库，检索本地 80 套风格/194 组行业配色/141 条 UX 规范）",
    url: "https://github.com/nextlevelbuilder/ui-ux-pro-max-skill",
    task: "GitHub 16 万星离线 UI/UX 设计数据库：起新项目前自动检索行业配色、字体搭配、图表模式与无障碍规范，生成可持久化 DESIGN.md 设计令牌。",
    tool: "Antigravity, Claude Code, Codex, Cursor, OpenCode",
    version: "2.0",
    license: "MIT",
    tags: "前端UI, 设计系统, 配色字体, UX规范, 仪表盘",
    promptExample: "用 ui-ux-pro-max 为我们的团队 AI 费用与用量看板生成配色 Token 与数据密度布局方案。",
    demoBaseline: HTML_DEMO_DESIGN_SYSTEM_BEFORE,
    demoOutcome: HTML_DEMO_DESIGN_SYSTEM_AFTER,
    demoRenderMode: "html",
    demoLive: false,
    body: "",
  },
  {
    seedKey: "curated:anthropic-frontend-design",
    title: "Frontend Design · Anthropic 官方前端美学规范",
    category: "frontend",
    distribution: "link",
    prerequisites: "零脚本依赖（请通过 Anthropic 官方插件市场或源码仓库安装）",
    url: "https://github.com/anthropics/skills/tree/main/skills/frontend-design",
    task: "Anthropic 官方代表作（20 万星仓库）：精准封杀 2026 年最新 AI 默认视觉套路，强制两轮工作流（先定 4–6 色 hex、字体与 ASCII 线框并自审去俗，再写前端代码）。",
    tool: "Claude Code, Antigravity, Codex, OpenCode",
    version: "official",
    license: "Source-available",
    tags: "前端UI, Anthropic官方, 视觉设计, React, Tailwind",
    promptExample: "在 Claude Code 安装官方 example-skills 后：帮我设计一个内部 AI 工程平台的首屏落地页，拒绝紫蓝居中 SaaS 模板感，采用高反差杂志编辑级网格布局。",
    demoBaseline: HTML_DEMO_ANTHROPIC_FD_BEFORE,
    demoOutcome: HTML_DEMO_ANTHROPIC_FD_AFTER,
    demoRenderMode: "html",
    demoLive: false,
    body: "",
  },

  // ===================== PPT 演示 =====================
  {
    seedKey: "curated:frontend-slides",
    title: "Frontend Slides · 16:9 零依赖 HTML 演示文稿",
    category: "ppt",
    distribution: "cli",
    installCmd: "git clone https://github.com/zarazhangrui/frontend-slides ~/.agents/skills/frontend-slides",
    prerequisites: "零运行时依赖（导出 PDF / 转换旧 PPTX 需 Python）",
    url: "https://github.com/zarazhangrui/frontend-slides",
    task: "GitHub 3.4 万星爆款网页 PPT 技能：强锁 1920×1080 16:9 舞台不重排、区分演讲型/阅读型信息密度、内置 136 份预设视觉风格并支持将现有 .pptx 转为动效网页演示。",
    tool: "Claude Code, Antigravity, Codex, OpenCode, Cursor",
    version: "1.0",
    license: "MIT",
    tags: "PPT, 幻灯片, 演示文稿, HTML, 汇报",
    promptExample: "把我们 Q4 AI 工程化提效复盘整理成 16:9 演讲型演示文稿，突出成本下降 38% 与每周省时数据。",
    demoBaseline: HTML_DEMO_SLIDE_BEFORE,
    demoOutcome: HTML_DEMO_SLIDE_AFTER,
    demoRenderMode: "html",
    demoLive: false,
    body: "",
  },
  {
    seedKey: "curated:anthropic-pptx",
    title: "PPTX · Anthropic 官方原生可编辑 PPT 工具链",
    category: "ppt",
    distribution: "link",
    prerequisites: "Node.js (pptxgenjs) + Python 3 + LibreOffice（视觉缩略图 QA）",
    url: "https://github.com/anthropics/skills/tree/main/skills/pptx",
    task: "企业/汇报交付可编辑 .pptx 首选：通过 pptxgenjs 构建结构化母版、主题色与原生图表，附 validate.py OOXML 校验与 LibreOffice 缩略图视觉验收，规避 20+ 损坏文件深坑。",
    tool: "Claude Code, Codex, Antigravity",
    version: "official",
    license: "Source-available",
    tags: "PPT, PPTX, 办公汇报, 图表, Anthropic官方",
    promptExample: "基于我们 Q4 团队账单 CSV，用原生可编辑 .pptx 生成 10 页汇报方案，要求图表为 PowerPoint 原生对象并跑完 validate 校验。",
    demoBaseline: `# 无 Skill 常见问题
1. 用 python-pptx 硬塞绝对坐标文本框，全部套同一个“标题+6条项目符号”版式；
2. 颜色写成 "#FF0000" 或负数 shadow offset，PowerPoint 打开直接提示“文件损坏需要修复”；
3. 把柱状图截成模糊静态图片贴进去，老板无法在 PPT 里直接改数据；
4. 生成完不转图核对，文字严重重叠、超出画布边缘却浑然不知。`,
    demoOutcome: `# 启用 Anthropic PPTX Skill 后的标准交付链路
[Step 1 · 结构化主题与母版]
- 定义 THEME 调色板与 4 套复用 Layout（封面 / 章节分隔 / 图表+结论 / 数据表格）
- 使用 pres.SchemeColor 绑定主题色，后期在 PowerPoint 一键换肤全局同步

[Step 2 · 原生图表与防损坏约束]
- 使用 addChart() 输出 PowerPoint 原生可编辑柱状/折线图（非静态截图）
- 严守无 "#" 6 位 hex、堆叠图 dataLabelPosition 禁用 outEnd、XML 实体转义

[Step 3 · 自动化验证闭环]
$ node build-q4-deck.js
$ python scripts/office/validate.py q4-review.pptx   # XSD/关系/图表全绿 PASS
$ python scripts/office/soffice.py --headless --convert-to pdf q4-review.pptx
$ python scripts/thumbnail.py q4-review.pptx q4-qa   # 逐页核查无文字溢出后交付`,
    demoRenderMode: "text",
    demoLive: false,
    body: "",
  },
  {
    seedKey: "curated:baoyu-slide-deck",
    title: "Baoyu Slide Deck · 宝玉视觉图文幻灯片",
    category: "ppt",
    distribution: "cli",
    installCmd: "npx skills add jimliu/baoyu-skills",
    prerequisites: "需 Bun/npx + 生图后端（Codex imagegen / Cursor GenerateImage / 生图 API）",
    url: "https://github.com/JimLiu/baoyu-skills/tree/main/skills/baoyu-slide-deck",
    task: "GitHub 2.8 万星中文内容创作套件：先拆大纲并落盘每页生图 Prompt，再批量调用生图模型出高颜值视觉单页并合并为 PPTX/PDF（注：纯生图路线，文字不可在 PPT 内直接二次编辑）。",
    tool: "Codex, Cursor, Claude Code, Antigravity",
    version: "1.117.4",
    license: "MIT",
    tags: "PPT, 幻灯片, 视觉配图, 图文分享, 宝玉",
    promptExample: "把这篇长文整理成 8 页手绘信息图风格的分享幻灯片，先给我看大纲和风格确认后再批量生图并合成为 PDF/PPTX。",
    demoBaseline: `# 无 Skill 常见问题
- 直接让模型生成整篇大纲后自己去一页页找图、调排版，风格前后割裂；
- 用生图模型出图时忘记固定画幅比例、字体风格和色板，第 1 页赛博朋克、第 5 页变扁平矢量；
- 某页文字画歪后想用 Pillow 贴白块盖字，画面留下丑陋补丁痕迹。`,
    demoOutcome: `# 启用 Baoyu Slide Deck 后的标准流水线
1. 先输出结构化大纲 + 视觉维度确认表（密度 / 风格 / 16:9 画幅），人工确认后再开工；
2. 强制为每页写入独立可复现提示词文件 prompts/01-cover.md ~ 08-summary.md；
3. 按 4 张/批并发调用可用生图后端（自动检测 Codex imagegen → Cursor GenerateImage → baoyu-image-gen）；
4. 严禁贴图补丁改字（发现文字错漏直接修正 Prompt 重生成单页）；
5. 全部验收后运行 scripts/merge-to-pptx.ts & merge-to-pdf.ts 一键打包交付。`,
    demoRenderMode: "text",
    demoLive: false,
    body: "",
  },

  // ===================== 视频制作 =====================
  {
    seedKey: "curated:ffmpeg-skill",
    title: "FFmpeg Skill · 本地 41 工具视频剪辑与验收",
    category: "video",
    distribution: "cli",
    installCmd: "npx ffmpeg-skill --all",
    prerequisites: "FFmpeg 6.1+、Python 3.10+（仅标准库，零云端、零 API Key）",
    url: "https://github.com/kajisho5/ffmpeg-skill",
    task: "GitHub 1.5 万星本地视频剪辑引擎：封装 41 个 FFmpeg 工具 + MCP Server，强制 probe → dry-run → 无损优先 → 响度/规格校验 → look.py 抽帧拼图视觉验收，支持去静音、竖屏重构图与字幕烧录。",
    tool: "Claude Code, Cursor, Codex, OpenCode",
    version: "latest",
    license: "MIT",
    tags: "视频, 剪辑, FFmpeg, 短视频, 字幕, 响度",
    promptExample: "把 demo-16x9.mp4 裁成 9:16 抖音/Reels 竖屏，去掉超过 0.6 秒的静音停顿，音频响度对齐 -14 LUFS 并导出验收。",
    demoBaseline: `# 无 Skill 常见问题（裸写一条超长 FFmpeg 命令）
ffmpeg -i demo-16x9.mp4 -vf "crop=ih*9/16:ih,scale=1080:1920" -af "silenceremove=..." -c:v libx264 out.mp4

典型翻车点：
- 没先 probe 原视频是否为可变帧率 (VFR) 或单声道，导出后音画逐渐不同步；
- silenceremove 参数猜错直接把人声开头吞掉，或者整段变成 0 秒空文件；
- 没做抽帧视觉检查，主讲人半张脸被裁在 9:16 画面外。`,
    demoOutcome: `# 启用 FFmpeg Skill 后的可验证本地管线
Done: final_reels.mp4 — 58.40 s, 1080x1920, 30 fps (CFR), H.264, AAC stereo, -14.1 LUFS
Steps:
  1. probe.py --json -> 识别原片为 VFR 59.94fps + 单声道
  2. silence.py --dry-run --json -> 精准定位 7 段 >0.6s 气口（无损切点）
  3. fit.py --aspect 9:16 -> 按主体安全区重构图并统一 30fps
  4. loudness.py --target -14 -> 响度规范化并转立体声
  5. check.py final_reels.mp4 --platform reels -> 12/12 平台交付项 PASS (verified: true)
  6. look.py final_reels.mp4 --tiles 3x2 -> 生成 final_sheet.png 确认主体居中且字幕在安全区内`,
    demoRenderMode: "text",
    demoLive: false,
    body: "",
  },
  {
    seedKey: "curated:remotion-skills",
    title: "Remotion Skills · React 代码生成动效与数据视频",
    category: "video",
    distribution: "cli",
    installCmd: "npx skills add remotion-dev/skills",
    prerequisites: "Node.js 18+、Remotion（本地浏览器渲染 MP4）",
    url: "https://github.com/remotion-dev/skills",
    task: "Remotion 官方 14 模块 Agent 技能集（含创建、动效排版、动态字幕、3D 地图飞越、Studio 实时预览与渲染），让 AI 用可确定、可版本控制的 React 代码生成产品宣传片与数据可视化视频。",
    tool: "Claude Code, Cursor, Codex, Antigravity, OpenCode",
    version: "4.0",
    license: "Official",
    tags: "视频, Remotion, 动效, React, 宣传片, 字幕",
    promptExample: "用 Remotion 做一个 15 秒 1080p 产品发布动效短片：展示 3 个核心指标卡片依次弹入，并在 Remotion Studio 打开预览。",
    demoBaseline: `# 无 Skill 常见问题
// 模型习惯直接写 CSS transition / setTimeout 动画（在 Remotion 逐帧渲染时完全失效或掉帧！）
export const BadCard = () => {
  const [show, setShow] = useState(false);
  useEffect(() => { setTimeout(() => setShow(true), 500); }, []);
  return <div style={{ transition: "all 0.5s", opacity: show ? 1 : 0 }}>...</div>;
};
// 结果：渲染出的 MP4 全程静止不动或闪烁，无法按帧复现。`,
    demoOutcome: `# 启用 Remotion Skills 后的确定性逐帧动画代码
import { spring, interpolate, useCurrentFrame, useVideoConfig, Sequence } from "remotion";

export const MetricReveal: React.FC<{ value: string; label: string; delay: number }> = ({ value, label, delay }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const progress = spring({ frame: frame - delay, fps, config: { damping: 16, stiffness: 140 } });
  const translateY = interpolate(progress, [0, 1], [36, 0]);
  return (
    <div style={{ opacity: progress, transform: \`translateY(\${translateY}px)\` }}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
};
// 随后自动按规范启动预览：npx remotion studio --no-open，确认构图后再执行 npx remotion render 导出 MP4。`,
    demoRenderMode: "text",
    demoLive: false,
    body: "",
  },

  // ===================== 文档报告 =====================
  {
    seedKey: "curated:humanizer-zh",
    title: "Humanizer-zh · 中文写作去 AI 味（31 条规则）",
    category: "docs",
    distribution: "inline",
    prerequisites: "零依赖（单文件即插即用，含 MIT 许可声明）",
    url: HUMANIZER_ZH_SOURCE_URL,
    sourceCommit: HUMANIZER_ZH_REVISION,
    licenseText: HUMANIZER_ZH_LICENSE_TEXT,
    task: "GitHub 2.4 万星中文润色神技：按 31 条中文 AI 味诊改规则消除“赋能/至关重要/不是X而是Y/四字词排比/套话收尾”，同时严格死守事实边界、不编造数据、保护代码与表格。",
    tool: "Antigravity, Claude Code, Codex, OpenCode, Cursor",
    version: "3.0.0",
    license: "MIT",
    tags: "文档报告, 去AI味, 中文润色, 写作, 博客",
    promptExample: "帮我润色这段版本发布说明，去掉 AI 味空话和浮夸修辞，完整保留所有事实数字、限制条件与未完成项：\n「随着团队对工程效能的持续追求，本次 v0.1.20 更新重磅来袭！这不仅是一次常规迭代，更是研发协同的全面跃迁。它不仅新增了 CSV 导出、全文检索和批量重命名，还实现了稳定可靠、极速响应、易于维护的无缝体验，充分彰显了团队对创新的不懈追求。需要注意的是，新架构在 10 万行以上超大表格导出时仍会触发 2 秒卡顿，离线编辑计划在 v0.1.21 推出，目前尚未完成回归测试。总而言之，未来可期，让我们拭目以待！」",
    demoBaseline: `🚀 v0.1.20 重磅发布！赋能高效研发新体验！
本次版本更新不仅是一次功能升级，更是团队生产力的一次全面跃迁：
✨ 核心功能矩阵全面升级：全新支持 CSV 导出、全文检索以及批量重命名，一站式打通您的日常工作流；
✨ 极致性能与稳定体验：底层架构全面焕新，运行稳定可靠、响应极速且易于维护，为高效协同保驾护航；
✨ 持续演进，未来可期：团队正在紧锣密鼓推进离线编辑等重磅特性，并将持续优化大数据量下的导出体验。
感谢大家一直以来的支持，让我们共同开启智能办公新篇章！`,
    demoOutcome: `v0.1.20 本次新增三项功能：CSV 导出、全文检索和批量重命名；日常运行稳定、响应快，也更方便后续维护。

当前已知边界与排期：
- 导出超过 10 万行的超大表格时，仍会出现约 2 秒卡顿；
- 离线编辑计划在 v0.1.21 发布，目前尚未完成回归测试。

（已删去“重磅来袭/赋能/不仅更是/拭目以待”等空泛宣传与 emoji 装饰；完整保留了 3 项新增功能、10 万行 2 秒卡顿限制与 v0.1.21 未测完的边界条件，未虚构任何额外指标。）`,
    demoRenderMode: "text",
    demoLive: true,
    body: HUMANIZER_ZH_SKILL_MD,
  },
  {
    seedKey: "curated:huashu-report",
    title: "花叔研报 · 机构级深度研究报告与白皮书",
    category: "docs",
    distribution: "cli",
    installCmd: "git clone https://github.com/alchaincyf/huashu-report ~/.agents/skills/huashu-report",
    prerequisites: "Python 3（使用内置 assets/chart.py 与 render.py 渲染图表与 PDF 时需要）",
    url: "https://github.com/alchaincyf/huashu-report",
    task: "提炼自 42 份 2026 年 Stanford / McKinsey / BCG / OpenAI 顶刊与机构报告：划分 6 种报告原型，严守“每个数字带分母 N、图题写结论、预先反驳自己、附录≤10%、禁写过程流水账”五条铁律。",
    tool: "Antigravity, Claude Code, Codex, OpenCode",
    version: "1.1.0",
    license: "MIT",
    tags: "文档报告, 研报, 白皮书, 数据洞察, 写作",
    promptExample: "帮我起草一份《2026 团队 AI 研发投入与效率复盘报告》的核心发现章节和图表清单，要求按机构研报标准写，不要资料堆砌。",
    demoBaseline: `# 2026 团队 AI 研发效率复盘
## 1. 背景介绍
随着大语言模型技术的飞速发展，越来越多的企业开始部署 AI 编程工具。我们调研了团队的使用情况，在此过程中我们整理了 CSV 账单并排查了脚本导入的几个 bug。

## 2. 主要发现
- 大多数成员都在使用 AI 辅助写代码，效率提升非常明显。
- 接入中转站后成本降低了不少，性价比很高。
- 图 1：各模型使用量统计图（展示各个模型的调用柱状图）。`,
    demoOutcome: `# 核心结论（一句话）
统一接管 14 个模型通道并引入复用 Skill 后，团队（N=19，2026-10 至 2026-12）月均实付 API 成本下降 38%，但收益高度集中于前 32% 的高频工程任务。

## 发现 1：成本降幅来自“中转路由切换”而非“调用量缩减”
- **量化口径**：统计周期内总请求量反升 27%（18,420 → 23,390 次/月，排除测试账号），实付总额由 ¥2,310 降至 ¥1,428。
- **作用机制**：缓存命中率从 24% 升至 61%，且长上下文审查任务由高价直连分流至包月 Codex/中转池。
- **图表 1（结论型图题）**：*总请求增长 27% 的同时，缓存复用与包月分流拉低了 38% 的月度实付*（标注 N=19、口径：含税实付人民币）。

## 局限性与替代解释（预先反驳自己）
1. 本复盘为前后期描述性对比，**非随机对照因果估计**；Q4 需求结构偏维护重构，可能放大了上下文缓存命中红利。
2. 本地开源模型电费与折旧未计入实付口径。`,
    demoRenderMode: "text",
    demoLive: false,
    body: "",
  },
  {
    seedKey: "curated:anthropic-doc-coauthoring",
    title: "Doc Co-Authoring · Anthropic 官方文档共创与 Word/PDF 套件",
    category: "docs",
    distribution: "link",
    prerequisites: "doc-coauthoring 零依赖；配套 docx/pdf 读写脚本需 Python 3",
    url: "https://github.com/anthropics/skills/tree/main/skills/doc-coauthoring",
    task: "Anthropic 官方结构化协作写作框架：用「收集背景 → 分段精炼 → 无上下文读者盲测」三阶段共创 PRD、技术设计文档与决策提案；同仓配套 docx / pdf 官方处理技能。",
    tool: "Claude Code, Antigravity, Codex, OpenCode",
    version: "official",
    license: "Source-available",
    tags: "文档报告, PRD, 技术方案, Word, PDF, Anthropic官方",
    promptExample: "我要写一份《多中转站配额同步改造 RFC》给团队评审，按 doc-coauthoring 三阶段带我一起完成。",
    demoBaseline: `# 无 Skill 常见情况
直接一口气吐出 2000 字“万能 RFC 模板”：
- 没问读者是谁、决策边界在哪，通篇充斥假设出来的虚构 SLA 与无关微服务架构；
- 作者不得不从头删改 80%，还漏掉了团队真正关心的兼容迁移与回滚风险。`,
    demoOutcome: `# 启用 Doc Co-Authoring 后的三阶段协作节奏
【阶段 1 · 上下文对齐（先问 5 个高杠杆问题再动笔）】
1. 文档类型与目标读者（给开发看接口还是给负责人批预算？）
2. 读完期望触发什么决策？
3. 哪些备选方案已明确排除及原因？
4. 现有系统有哪些不可打破的约束（如 SQLite 单机、不引入外部队列）？

【阶段 2 · 逐节骨架与精炼】
- 先确认章节目录，再逐节给出 2~3 个可选切入点，由作者删选定稿，不越俎代庖。

【阶段 3 · 空白读者盲测（核心杀手锏）】
- 起一个“零上下文新读者视角”带着 5 个尖锐问题通读成稿，精准揪出“只有作者自己懂的内部黑话、缺失前置条件与逻辑跳步”，补齐后再交付。`,
    demoRenderMode: "text",
    demoLive: false,
    body: "",
  },

  // ===================== 研发提效 & 硬件专业（保留并升级原有 3 个） =====================
  {
    seedKey: "curated:handoff",
    legacyTitle: "Handoff · 跨会话/跨工具任务交接",
    legacyBodyMarker: "用项目根目录的 `HANDOFF.md` 作为任务状态的唯一落盘点",
    title: "Handoff · 跨会话/跨工具任务交接",
    category: "engineering",
    distribution: "inline",
    prerequisites: "零依赖（单文件即插即用）",
    licenseText: AIW_MIT_LICENSE_TEXT,
    task: "收工、暂停、明天继续或换 Agent 工具（Antigravity / Codex / OpenCode / Claude Code）时，把当前目标、已验证证据、踩坑决策与可执行下一步落盘到项目根目录 HANDOFF.md，实现零上下文无缝接力。",
    tool: "Antigravity, Claude Code, Codex, OpenCode",
    version: "1.0.0",
    license: "MIT",
    tags: "任务交接, 跨工具, 工作流, 工程效率",
    promptExample: "今天先收工了，帮我做个 handoff，把今天改动（完成了 site-ai JSON 容错和 OpenLM 榜单切换，放弃了滞后的 EvanZhouDev 镜像）、踩过的坑和明天第一件事写清楚，明天可能换 Codex 继续。",
    demoBaseline: `今天的工作总结：
1. 优化了站点 AI 的 JSON 解析逻辑，增强了稳定性。
2. 更新了 AI 排行榜的数据源，切换成了新的榜单。
3. 解决了一些小 bug，目前整体进展顺利。

明天计划：
- 继续完善相关功能并做一下全面测试；
- 看看页面效果有没有需要打磨的地方，没问题就准备上线。`,
    demoOutcome: `# HANDOFF — ai-workbench
> 更新: 2026-12-08 17:30 · 工具: Antigravity · 分支: main · 未提交改动: 无

## 1. 当前目标
完成 AI 推荐默认开启深度点评 + 实时榜单切换为 OpenLM Chatbot Arena，验收标准：vitest 全绿、next build 通过、线上同步展示最新 Top 1 模型。

## 2. 已完成（证据制）
- [x] 加固站点 AI JSON 容错与自动重试 — 证据: src/lib/site-ai.ts:248 / site-ai.test.ts
- [x] AI 榜单切换至 OpenLM 主源 + AA 备源 — 证据: src/lib/ai-radar-parsers.ts:210 / ai-radar.test.ts

## 3. 关键决策与坑（勿推翻）
- 配额必须在 AI 校验成功后再扣减 — why: 避免上游首次抖动白扣用户当日次数
- 弃用 EvanZhouDev 镜像作为主源 — why: 该镜像更新滞后漏掉了最新旗舰模型

## 4. 下一步（按序，第 1 条可直接执行）
1. 在项目根目录执行 \`npm run type-check && npm run lint && npm run test\` 确认全量单测通过
2. 本地起服务抽查 /discover、/discover/rankings、/discover/skills 桌面与手机端布局`,
    demoRenderMode: "text",
    demoLive: true,
    body: `---
name: handoff
description: 跨会话/跨工具任务交接。收工、暂停、保存进度、明天继续、换工具（ZCode↔OpenCode↔Codex↔Antigravity）、迁移任务、或接续之前的任务时使用——用户说"收工/交接/保存进度/换工具/接上/继续昨天的/handoff"任一意图都应触发。写模式更新项目根目录 HANDOFF.md；读模式读取并恢复任务，让任何 agent 零上下文接手。
---

# Handoff — 跨工具任务交接

用项目根目录的 \`HANDOFF.md\` 作为任务状态的唯一落盘点，让任务可以在 Antigravity、Claude Code、Codex、OpenCode、ZCode 等任何 agent 工具之间无损接力。

核心原则：**交接的不是会话，是任务状态。** 会话历史搬不动（各工具数据库独立），但"目标/进度/决策/下一步"五段状态文件任何 agent 都能读。

## 第一步：判定模式

- 用户想**结束/暂停/换工具**（"收工""保存进度""明天继续""转到 opencode"）→ **写模式**
- 用户想**继续/接上**（"继续昨天的""接上""接着做"）→ **读模式**
- 判定不了（如"处理一下 handoff"）→ 先问一句再动手。

## 写模式

1. 检查项目根目录是否已有 \`HANDOFF.md\`：有则**增量更新**——"已完成"清单累积、不删旧条目；无则按下方模板新建。
2. 按模板填写。信息来源：本会话实际做过的事、\`git log\`/\`git status\`、用户口述的目标与边界。
3. 更新元信息行（时间 / 工具 / 分支 / 未提交改动有无）。
4. 收尾告知用户一句：建议将 \`HANDOFF.md\` 加入全局 gitignore（\`~/.config/git/ignore\`），避免误提交；若需共享给协作者则可保留在仓库中。

### 质量标准（四条硬性）

1. **证据制**：每个"已完成"条目必须附可验证证据——commit sha、\`file:line\`、测试名三者之一。拿不出证据的条目降级写进"下一步"。
2. **第一动作可执行**："下一步"第 1 条必须具体到"改哪个文件、跑哪条命令"，新 agent 不需要追问就能动手。
3. **决策带 why**：关键决策和踩过的坑必须写原因，防止新 agent 出于好心推翻既定方向、或重踩同一个坑。
4. **禁空话**："继续完善""优化一下""收尾""打磨"都是空话。写不具体就追问用户，或自己拆解成具体动作再落笔。

### HANDOFF.md 模板

\`\`\`markdown
# HANDOFF — <项目名>
> 跨会话/跨工具交接区。收工更新，接活先读。
> 更新: <YYYY-MM-DD HH:mm> · 工具: <工具名> · 分支: <branch> · 未提交改动: <有/无>

## 1. 当前目标
<一段话说清做什么 + 验收标准（怎样算完成）>

## 2. 已完成
- [x] <条目> — 证据: <commit sha / file:line / 测试名>

## 3. 关键决策与坑（勿推翻）
- <决策/坑> — why: <原因>

## 4. 下一步（按序，第 1 条必须可直接执行）
1. <具体动作：文件 + 命令/操作>

## 5. 涉及文件
- <path> — <改过/新建/待删/只读参考>
\`\`\`

## 读模式

1. 读取项目根目录 \`HANDOFF.md\`。不存在则告知用户没有交接记录。
2. **现实对照（必做）**——交接记录可能落后于代码：运行 \`git status\` + \`git log --oneline -5\`，核对"已完成"证据与涉及文件是否与现实一致；有出入以代码现实为准。
3. 向用户**一句话复述**："目标是 X，接下来第一动作是 Y"，确认后再继续任务；不要凭记录直接大改。`,
  },
  {
    seedKey: "curated:learn-opensource",
    legacyTitle: "Learn OpenSource · 系统带读开源项目",
    legacyBodyMarker: "分阶段带读一个开源项目，从\"完全陌生\"到\"能讲清楚它怎么工作",
    title: "Learn OpenSource · 系统带读开源项目",
    category: "engineering",
    distribution: "inline",
    prerequisites: "零依赖（单文件即插即用）",
    licenseText: AIW_MIT_LICENSE_TEXT,
    task: "刚 clone 一个陌生开源仓库时，按「5 分钟项目画像 → 追踪执行入口 → 剖析架构依赖 → 精读核心代码 → Feynman 复述收束」五阶段带你真正读懂它，并产出可查阅的 LEARNING_NOTES.md。",
    tool: "Codex, Antigravity, Claude Code, OpenCode",
    version: "1.0.0",
    license: "MIT",
    tags: "源码阅读, 学习开源, 架构剖析, 费曼学习",
    promptExample: "我刚把某个开源项目 clone 到当前目录了，带我系统读懂它的架构和核心实现，从第 0 阶段项目侦察开始。",
    demoBaseline: `# 无 Skill 常见输出
这是一个基于 Next.js 和 TypeScript 的开源项目，包含了前端组件、API 接口和数据库代码。
- src/app 里放了页面和路由
- src/components 里放了 UI 组件
- src/lib 里放了工具函数
如果你想深入了解，建议先看 README.md，然后逐个打开 src 下的文件阅读。`,
    demoOutcome: `## 阶段 0：项目画像卡（耗时 2 分钟）
- 一句话定位：轻量级自托管 AI 订阅账单与多中转站用量工作台
- 技术栈：Next.js 16 (App Router) + TypeScript + node:sqlite + 独立 Worker 进程
- 规模：124 个源文件，约 1.8 万行代码（中型单体全栈应用）
- 目录骨架：
  - src/app/      → 页面路由与 REST API 入口
  - src/db/       → SQLite 迁移与用户/工作区数据访问层
  - src/lib/      → 中转站适配器、AI 引擎与榜单同步核心逻辑
  - worker/       → 独立后台轮询进程（定时刷新余额/资讯/榜单）
- 入口线索：下一步建议从 src/lib/adapters/registry.ts 和 worker/index.ts 追踪主调用链

画像对吗？想继续进入「阶段 1：追踪执行入口」，还是先在某块深入？`,
    demoRenderMode: "text",
    demoLive: false,
    body: `---
name: learn-opensource
description: 克隆/下载一个开源项目后，系统地带用户读懂它——分阶段侦察全景、追踪入口、剖析架构、精读核心代码、理解设计意图，目标是让用户能向别人讲清楚这个项目怎么工作。当用户说"帮我学习/看懂/研究这个开源项目""分析这个仓库""带我读源码""讲讲这个项目怎么实现的"，或刚 clone 完一个项目想搞懂它时使用。
---

# 学习开源项目

分阶段带读一个开源项目，从"完全陌生"到"能讲清楚它怎么工作、为什么这么设计"。这是**理解为主**的学习流——不含构建运行/改代码/提 PR 的动手实践，收束于"认知建模"。

## 目标与完成判据

唯一成功的标志：用户能用自己的话向别人讲清楚以下四点——

1. **定位**：这项目解决什么问题、属于什么领域
2. **架构**：分几个模块、各自职责、怎么协作
3. **核心机制**：关键流程从头到尾怎么跑通
4. **设计权衡**：为什么这么设计、有哪些有意思的取舍

学到这一步就算完成，**主动宣告"学习完成"并停下**，不要无限深挖。

## 三条铁律

1. **大项目不逐文件读**。先用目录树、文件统计、入口信号建全景，再选择性深读。一个上万文件的项目，核心代码往往不超过 10 个文件。
2. **先广度后深度，每阶段收束成一句话**。每个阶段结束时，必须能用一两句话概括"我现在知道了什么"，否则不算完成该阶段。
3. **分阶段推进，每阶段结束主动确认**。问用户"要继续下一阶段吗？还是想在当前这块深入？"——节奏由用户掌控，不要一口气把所有阶段跑完。

## 工作流

### 阶段 0：项目侦察（5 分钟建全景）
1. 读入口信号文件：\`README.md\`、\`AGENTS.md\`/\`CLAUDE.md\`、\`package.json\`/\`go.mod\`/\`Cargo.toml\`/\`CMakeLists.txt\`。
2. 统计顶层目录骨架、文件数与近期 git 提交节奏。
3. 产出「项目画像卡」（一句话定位 / 技术栈 / 规模 / 目录骨架 / 入口线索），确认后再进入下一阶段。

### 阶段 1：追踪执行入口
从 \`main()\` / 路由注册 / 脚本入口追 3–5 层主调用链，每步附 \`file:line\` 与职责，产出「主调用链」。

### 阶段 2：理解架构
从三个视角回答：**模块职责**（3–8 个核心模块）、**依赖关系**（谁依赖谁）、**数据流主线**（\`输入 → [模块A] → [模块B] → 输出\`），产出 ASCII 模块依赖图。

### 阶段 3：核心代码精读（只挑 3–5 个核心文件）
每个文件回答三问：**做什么**、**怎么做的**（附 \`file:line\`）、**为什么这么设计**（识别 trade-off）。

### 阶段 4：学习收束
做 Feynman 复述检查（定位 / 架构 / 机制 / 权衡四问），整理输出 \`LEARNING_NOTES.md\`，随后明确宣告完成并停下。

## 贯穿规则
- 中文输出；所有代码结论必须带 \`file:line\` 证据；没读过的模块明说"未精读"，绝不编造。`,
  },
  {
    seedKey: "curated:nuedc-signal-team",
    legacyTitle: "电赛信号三人协作包 · NUEDC Signal Team",
    legacyBodyMarker: "创建“审题后先审核、批准后再实施”的信号类赛题方案包",
    title: "电赛信号三人协作包 · NUEDC Signal Team",
    category: "domain",
    distribution: "inline",
    prerequisites: "零依赖（单文件即插即用）",
    licenseText: AIW_MIT_LICENSE_TEXT,
    task: "面向全国大学生电子设计竞赛（信号处理/测量类赛题），按硬件/软件/算法三人分工自动生成可审计的「先审核后实施」赛题方案包，含需求追溯、STM32F407 最小闭环、带 ID 任务卡与共享接口冻结。",
    tool: "Codex, Antigravity, Claude Code",
    version: "1.0.0",
    license: "MIT",
    tags: "电赛, 嵌入式, STM32F407, 信号处理, 三人协作",
    promptExample: "这是今年电赛信号类赛题 PDF（双路正弦/三角波频率与相位差测量），按硬件/软件/算法三人分工先出一套审核包，主控 STM32F407。",
    demoBaseline: `# 无 Skill 常见翻车输出
直接开始写 main.c 和推荐一堆库存里根本没有的高速 ADC 芯片：
- 没核对题面每一条基础/发挥评分细则，也没检查实验室库存；
- 软件和算法干等硬件焊完板子才开始写代码，联调前夜发现帧格式和量纲完全对不上；
- 用单个 global flag 管 DMA 采样与 FFT 计算，数据踩踏导致相位差随机跳变。`,
    demoOutcome: `已生成「首轮审核包」（未提前生成源码/原理图，等待审核门放行）：

├── 00_审题需求追溯.md     # 逐条摘录题面要求（标注页码/基础项/发挥项/保守假设）
├── 01_总体方案.md         # STM32F407 + 已准入 ADC/AFE 模块最小闭环与供电预算
├── 02_硬件任务包.md       # [H-01] 模拟前端调理与示波器实测准入（含替代路径）
├── 03_软件任务包.md       # [S-01] DMA 双缓冲帧状态机 (FREE→FILLING→READY→PROCESSING)
├── 04_算法任务包.md       # [A-01] 纯 C FFT+插值测频/相位差（附 PC 理想/噪声测试向量）
├── 05_接口_联调_验收.md   # 冻结帧格式 v1.0、采样率、缩放量纲与串口屏只读字段
├── 06_模块验收记录.md     # 实测电平/纹波/通道偏置签收表
└── 07_三人交接与阻塞看板.md
    | 任务卡 | 负责人 | 状态       | 阻塞解除条件 / 补位策略 |
    | H-01   | 硬件   | READY      | 示波器输出 1Vpp 无削波波形后签收 |
    | S-01   | 软件   | READY      | 等待硬件期间先用假帧跑通 UART 与状态机 |
    | A-01   | 算法   | READY      | 先交付 PC 端纯 C 向量与误差验证报告 |

请审阅上述 8 份文档；确认无误后回复「审核通过：基础功能」，再展开 F407 工程骨架与联调实施。`,
    demoRenderMode: "text",
    demoLive: false,
    body: `---
name: nuedc-signal-team
description: Create an auditable three-person execution package for Chinese NUEDC signal-processing or measurement problems. Use when a user provides a contest problem as PDF, image, text, or link and needs requirement tracing, F407-first module selection, detailed hardware/software/algorithm task cards, display/report ownership, handoff and blocker management, shared data-interface rules, module acceptance records, or approval-gated implementation.
---

# 电赛信号三人协作

创建“审题后先审核、批准后再实施”的信号类赛题方案包。默认团队为硬件、软件、算法各一人，默认主控为 STM32F407，默认用开发板与已验收模块拼接最小闭环。

## 找到工作区

1. 从当前工作区查找赛题模块库基线文档（若当前目录没有，要求用户提供库存清单；不要猜测库存）。
2. 对 F407 实施任务保持 \`Core / APP / ALGO / BSP\` 分层；仅当用户明确改选或 F407 不可用时再切换其他主控。
3. 为每道赛题创建独立目录，避免覆盖已有赛题方案。

## 审题与审核包

1. 从题面逐条摘录要求，在 \`00_审题需求追溯.md\` 标注页码、图号或截图位置。区分题面事实、待澄清问题和保守假设。
2. 按评分关系拆成基础与扩展；先证明基础闭环可在时间、数量、供电和计算预算内完成。扩展不得阻塞基础。
3. 以 F407 为主控设计最小闭环。优先使用已准入库存模块；现成模块、开发板、洞洞板和必要的小转接/滤波板优先于新主板设计。
4. 只将“已准入”的模块放入关键路径。商家标称、模糊型号、未知电平或数量冲突必须写入风险，并由硬件负责人完成 \`06_模块验收记录.md\`。
5. 生成并填写八份 Markdown：需求追溯、总体方案、硬件任务包、软件任务包、算法任务包、接口联调验收、模块验收记录、三人交接与阻塞看板。

## 详细任务包

1. 把每个角色任务拆为有唯一 ID 的任务卡（如 \`H-01\`、\`S-01\`、\`A-01\`）。不要只写“完成硬件”“实现算法”。
2. 每张任务卡必须写清：开始条件、3 至 6 个具体操作、交付证据、通过判据、接收人、BLOCKED 时的条件补位。
3. 让软件与算法在等待硬件时先完成假帧、接口、PC 测试和故障路径；不要让任何角色纯等待。
4. 固定主责：硬件签收模块/示波器结论，软件签收固件集成/状态机，算法签收向量/算法正确性。补位者只能提交辅助证据，不能替代主责签字。
5. 在 \`07_三人交接与阻塞看板.md\` 为每张任务卡列出 \`NOT_READY\` / \`READY\` / \`BLOCKED\` / \`ACCEPTED\` 状态、交付物、接收人和解除阻塞条件。

## 共享接口

1. 在 \`05_接口_联调_验收.md\` 冻结版本号、通道数、采样率、帧长、样本类型、量纲/缩放、结果字段、状态码和运行时间预算。
2. 明确帧生命周期为 \`FREE -> FILLING -> READY -> PROCESSING -> FREE\`，禁止用单个 ready 标志管理 DMA 与算法并发所有权。
3. 算法先提供 PC 可运行的理想、边界和噪声测试向量；软件先用假帧跑通接口；硬件再提供已知物理信号。结果不一致时按该顺序定位。
4. 保持 \`ALGO\` 为纯 C：不包含 HAL、BSP、生成配置头，也不直接操作外设。

## 审核门与后续实施

- 首轮只交付审核包与简短总结；不要提前生成修改工程的源码、原理图或扩展实现。
- 只有用户明确输入「审核通过：基础功能」后，才生成基础闭环的详细接线、F407 工程骨架、算法实现和联调步骤。
- 只有基础验收表全部通过且用户输入「审核通过：扩展功能」后，才生成扩展部分。`,
  },
];

function seedCuratedUserSkills() {
  const users = listWorkspaceUsers();
  if (users.length === 0) {
    console.error("未找到任何工作区用户，请先初始化登录账号后再运行。");
    process.exitCode = 1;
    return;
  }

  const owner = users.find((u) => u.id === 1) ?? users[0];
  const now = nowIso();
  let inserted = 0;
  let updated = 0;
  let skippedConflicts = 0;

  const publishedIdsToIndex: string[] = [];

  inWorkspace(owner.id, () => {
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const skill of CURATED_USER_SKILLS) {
        let existing = db
          .prepare("SELECT id, published_at, seed_key FROM library_entries WHERE kind = 'skill' AND seed_key = ?")
          .get(skill.seedKey) as { id: string; published_at: string | null; seed_key: string } | undefined;

        // Migrate the original 3 seeded entries ONLY when BOTH legacy title AND exact original body match,
        // so user-edited or unrelated entries sharing a title are never overwritten.
        if (!existing && skill.legacyTitle && skill.legacyBodyMarker) {
          const legacy = db
            .prepare("SELECT id, published_at, seed_key, body FROM library_entries WHERE kind = 'skill' AND title = ? AND seed_key = ''")
            .get(skill.legacyTitle) as { id: string; published_at: string | null; seed_key: string; body: string } | undefined;
          if (legacy && legacy.body.replace(/\r\n/g, "\n").trim() === skill.body.replace(/\r\n/g, "\n").trim()) {
            existing = legacy;
          }
        }

        if (!existing) {
          const titleCollision = db
            .prepare("SELECT id, seed_key FROM library_entries WHERE kind = 'skill' AND title = ?")
            .get(skill.title) as { id: string; seed_key: string } | undefined;
          if (titleCollision) {
            console.warn(`[SKIP conflict] seed_key=${skill.seedKey} collides with unmanaged title "${skill.title}" (id=${titleCollision.id})`);
            skippedConflicts += 1;
            continue;
          }
        }

        const outcomeCompat = skill.demoRenderMode === "html" ? "" : skill.demoOutcome.slice(0, 4000);
        const demoLiveInt = skill.demoLive && skill.distribution === "inline" ? 1 : 0;

        if (existing) {
          // Respect manual withdrawal: NEVER resurrect a previously withdrawn (published_at IS NULL) entry!
          db.prepare(`
            UPDATE library_entries
            SET title = ?, body = ?, url = ?, tags = ?, tool = ?, version = ?, license = ?, task = ?,
                outcome = ?, prompt_example = ?,
                category = ?, distribution = ?, install_cmd = ?, prerequisites = ?,
                demo_baseline = ?, demo_outcome = ?, demo_render_mode = ?, demo_live = ?,
                seed_key = ?, source_commit = ?, license_text = ?, updated_at = ?
            WHERE id = ?
          `).run(
            skill.title,
            skill.body,
            skill.url ?? "",
            skill.tags,
            skill.tool,
            skill.version,
            skill.license,
            skill.task,
            outcomeCompat,
            skill.promptExample,
            skill.category,
            skill.distribution,
            skill.installCmd ?? "",
            skill.prerequisites ?? "",
            skill.demoBaseline,
            skill.demoOutcome,
            skill.demoRenderMode,
            demoLiveInt,
            skill.seedKey,
            skill.sourceCommit ?? "",
            skill.licenseText ?? "",
            now,
            existing.id,
          );
          if (existing.published_at) {
            publishedIdsToIndex.push(existing.id);
          }
          updated += 1;
        } else {
          const id = randomUUID();
          db.prepare(`
            INSERT INTO library_entries(
              id, kind, title, body, url, tags, tool, version, license,
              task, model, channel, outcome, prompt_example, pricing, region,
              category, distribution, install_cmd, prerequisites,
              demo_baseline, demo_outcome, demo_render_mode, demo_live,
              seed_key, source_commit, license_text,
              published_at, updated_at
            ) VALUES (?, 'skill', ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            id,
            skill.title,
            skill.body,
            skill.url ?? "",
            skill.tags,
            skill.tool,
            skill.version,
            skill.license,
            skill.task,
            outcomeCompat,
            skill.promptExample,
            skill.category,
            skill.distribution,
            skill.installCmd ?? "",
            skill.prerequisites ?? "",
            skill.demoBaseline,
            skill.demoOutcome,
            skill.demoRenderMode,
            demoLiveInt,
            skill.seedKey,
            skill.sourceCommit ?? "",
            skill.licenseText ?? "",
            now,
            now,
          );
          publishedIdsToIndex.push(id);
          inserted += 1;
        }
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  });

  // Sync published_shares in identity.db strictly AFTER the workspace DB transaction commits.
  for (const id of publishedIdsToIndex) {
    indexPublishedShare(id, owner.id);
  }

  console.log(
    `SEED_USER_SKILLS_OK owner=${owner.id} (${owner.teamAlias || "owner"}) inserted=${inserted} updated=${updated} skippedConflicts=${skippedConflicts} total=${CURATED_USER_SKILLS.length}`,
  );
}

seedCuratedUserSkills();
