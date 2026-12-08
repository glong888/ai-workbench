import ipaddr from "ipaddr.js";

export type AiCatalogCategory =
  | "cn_chat"
  | "global_chat"
  | "coding"
  | "research"
  | "creative"
  | "client_local";

export type AiToolAccess = "cn_direct" | "proxy" | "local";
export type AiToolPayment = "free" | "cn_pay" | "global_card";

export interface AiCatalogTool {
  id: string;
  name: string;
  aliases: readonly string[];
  category: AiCatalogCategory;
  tagline: string;
  access: AiToolAccess;
  payment: AiToolPayment;
  priceHint: string;
  strengths: string;
  url: string;
  primaryLabel: string;
  secondaryUrl?: string;
  secondaryLabel?: string;
  workbenchHref?: string;
  workbenchLabel?: string;
  featured: boolean;
  /** Keywords used to match against live leaderboard / team hot models for pulse badges */
  modelMatchers?: readonly string[];
}

export const AI_CATALOG_CATEGORIES: ReadonlyArray<{ id: AiCatalogCategory; label: string }> = [
  { id: "cn_chat", label: "国内直连" },
  { id: "global_chat", label: "海外旗舰" },
  { id: "coding", label: "AI 编程" },
  { id: "research", label: "长文与科研" },
  { id: "creative", label: "生图与视频" },
  { id: "client_local", label: "客户端与本地" },
];

export const ACCESS_LABEL: Record<AiToolAccess, string> = {
  cn_direct: "国内直连",
  proxy: "需海外网络",
  local: "本地离线",
};

const SENSITIVE_URL_QUERY_KEY_RE =
  /^(?:access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|client[-_]?secret|token|secret|password|passwd|pwd|auth|key)$/i;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!clean) return true;
  if (clean === "localhost" || clean.endsWith(".localhost") || clean.endsWith(".local")) {
    return true;
  }
  if (ipaddr.isValid(clean)) {
    try {
      return ipaddr.process(clean).range() !== "unicast";
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Validates and cleans external links before rendering in discovery cards or share pages.
 * Rejects non-HTTP(S) schemes, embedded credentials, localhost/private hosts, and strips
 * sensitive token query/hash keys if any slip in from legacy records.
 */
export function sanitizeExternalHref(
  rawUrl: unknown,
  options?: { httpsOnly?: boolean },
): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const allowedProtocols = options?.httpsOnly ? ["https:"] : ["https:", "http:"];
  if (!allowedProtocols.includes(parsed.protocol)) return null;
  if (parsed.username || parsed.password) return null;
  if (isPrivateOrLocalHostname(parsed.hostname)) return null;

  for (const key of [...parsed.searchParams.keys()]) {
    if (SENSITIVE_URL_QUERY_KEY_RE.test(key)) {
      parsed.searchParams.delete(key);
    }
  }
  if (parsed.hash && parsed.hash.includes("=")) {
    const hashParams = new URLSearchParams(parsed.hash.slice(1));
    let removed = false;
    for (const key of [...hashParams.keys()]) {
      if (SENSITIVE_URL_QUERY_KEY_RE.test(key)) {
        hashParams.delete(key);
        removed = true;
      }
    }
    if (removed) {
      const nextHash = hashParams.toString();
      parsed.hash = nextHash ? `#${nextHash}` : "";
    }
  }
  return parsed.href;
}

export const AI_CATALOG: readonly AiCatalogTool[] = [
  // ── 国内直连对话与办公 ──
  {
    id: "deepseek",
    name: "DeepSeek",
    aliases: ["deepseek", "深度求索", "deepseek-r1", "deepseek-v3", "ds"],
    category: "cn_chat",
    tagline: "国产强推理与代码写作主力，官方网页与 App 免费直连",
    access: "cn_direct",
    payment: "free",
    priceHint: "网页免费 / API 按量极低",
    strengths: "中文表达克制、复杂逻辑推导、代码排错、API 缓存命中性价比极高",
    url: "https://chat.deepseek.com/",
    primaryLabel: "打开 DeepSeek",
    secondaryUrl: "https://platform.deepseek.com/",
    secondaryLabel: "API 开放平台",
    workbenchHref: "/ai?guide=1",
    workbenchLabel: "工作台查余额",
    featured: true,
    modelMatchers: ["deepseek"],
  },
  {
    id: "kimi",
    name: "Kimi",
    aliases: ["kimi", "moonshot", "月之暗面", "kimi长文档"],
    category: "cn_chat",
    tagline: "几十页 PDF、财报与合同长文档检索利器，国内直连",
    access: "cn_direct",
    payment: "free",
    priceHint: "免费够用 / 会员按需",
    strengths: "整本 PDF/Word/网页汇总、长文档溯源、国内直连稳定",
    url: "https://kimi.moonshot.cn/",
    primaryLabel: "打开 Kimi",
    secondaryUrl: "https://platform.moonshot.cn/",
    secondaryLabel: "开放平台",
    featured: true,
    modelMatchers: ["kimi", "moonshot"],
  },
  {
    id: "doubao",
    name: "豆包",
    aliases: ["doubao", "豆包", "字节豆包"],
    category: "cn_chat",
    tagline: "手机语音对话、拍照答疑、口语陪练与日常轻量配图",
    access: "cn_direct",
    payment: "free",
    priceHint: "免费使用",
    strengths: "移动端语音延迟低、日常问答与英语陪练顺手、支持基础中文配图",
    url: "https://www.doubao.com/chat/",
    primaryLabel: "打开豆包",
    featured: true,
    modelMatchers: ["doubao"],
  },
  {
    id: "qwen",
    name: "通义千问 / 阿里云百炼",
    aliases: ["qwen", "通义", "通义千问", "阿里云百炼", "dashscope", "qwen3"],
    category: "cn_chat",
    tagline: "开源与商用双强，涵盖 Qwen-Coder 与高并发官方 API",
    access: "cn_direct",
    payment: "free",
    priceHint: "网页免费 / API 赠送体验额度",
    strengths: "长代码补全、结构化表格/JSON 输出稳定、企业级低延迟",
    url: "https://chat.qwen.ai/",
    primaryLabel: "打开 Qwen Chat",
    secondaryUrl: "https://bailian.console.aliyun.com/",
    secondaryLabel: "百炼 API 控制台",
    featured: false,
    modelMatchers: ["qwen"],
  },
  {
    id: "tingwu",
    name: "通义听悟",
    aliases: ["tingwu", "通义听悟", "听悟"],
    category: "cn_chat",
    tagline: "会议/网课录音转逐字稿，自动区分发言人与待办纪要",
    access: "cn_direct",
    payment: "free",
    priceHint: "每月自带大量免费转写时长",
    strengths: "音视频实时转写、自动划分章节、输出决策与行动清单",
    url: "https://tingwu.aliyun.com/",
    primaryLabel: "打开通义听悟",
    featured: false,
  },
  {
    id: "feishu_minutes",
    name: "飞书妙记",
    aliases: ["feishu", "飞书妙记", "妙记"],
    category: "cn_chat",
    tagline: "飞书生态团队会议录制、智能纪要与关键词定位",
    access: "cn_direct",
    payment: "free",
    priceHint: "基础免费 / 企业版增强",
    strengths: "团队协作共享纪要、回听定位精准、无缝衔接飞书文档",
    url: "https://meetings.feishu.cn/minutes/home",
    primaryLabel: "打开飞书妙记",
    featured: false,
  },

  // ── 海外旗舰对话与检索 ──
  {
    id: "chatgpt",
    name: "ChatGPT",
    aliases: ["chatgpt", "openai", "gpt", "gpt-5", "gpt-4o", "o3", "chatgpt plus"],
    category: "global_chat",
    tagline: "全能综合对话、深度推理、语音与原生图像生成主力",
    access: "proxy",
    payment: "global_card",
    priceHint: "免费体验 / Plus $20/月",
    strengths: "综合能力最均衡、语音交互与生图强、联网检索与推理完善",
    url: "https://chatgpt.com/",
    primaryLabel: "打开 ChatGPT",
    secondaryUrl: "https://chatgpt.com/pricing",
    secondaryLabel: "查看价格",
    workbenchHref: "/ai/codex-connector",
    workbenchLabel: "同步 Codex 额度",
    featured: true,
    modelMatchers: ["gpt-", "chatgpt", "o3", "o4"],
  },
  {
    id: "claude",
    name: "Claude",
    aliases: ["claude", "anthropic", "claude sonnet", "claude opus", "claude pro"],
    category: "global_chat",
    tagline: "工程编码与去 AI 味高质量写作公认天花板",
    access: "proxy",
    payment: "global_card",
    priceHint: "免费限额 / Pro $20/月",
    strengths: "代码架构与长程重构稳、中文/英文写作质感自然不套八股文",
    url: "https://claude.ai/",
    primaryLabel: "打开 Claude",
    secondaryUrl: "https://claude.ai/pricing",
    secondaryLabel: "查看价格",
    workbenchHref: "/discover/rankings?tab=pricing",
    workbenchLabel: "看订阅比价",
    featured: true,
    modelMatchers: ["claude"],
  },
  {
    id: "gemini",
    name: "Gemini",
    aliases: ["gemini", "google ai", "google ai pro", "gemini pro"],
    category: "global_chat",
    tagline: "百万超长上下文与原生视频/音频/图片多模态理解",
    access: "proxy",
    payment: "global_card",
    priceHint: "免费可用 / AI Pro $20/月",
    strengths: "1M+ 超长上下文、直接看懂视频与大型代码库、生态联动强",
    url: "https://gemini.google.com/",
    primaryLabel: "打开 Gemini",
    secondaryUrl: "https://one.google.com/about/google-ai-plans/",
    secondaryLabel: "订阅方案",
    workbenchHref: "/ai/quota",
    workbenchLabel: "查看共享额度",
    featured: true,
    modelMatchers: ["gemini"],
  },
  {
    id: "perplexity",
    name: "Perplexity",
    aliases: ["perplexity", "pplx"],
    category: "global_chat",
    tagline: "带逐句来源引用的实时联网 AI 搜索引擎",
    access: "proxy",
    payment: "global_card",
    priceHint: "免费可用 / Pro $20/月",
    strengths: "替代传统搜索查外文技术资料与行业调研，附带可核验原文出处",
    url: "https://www.perplexity.ai/",
    primaryLabel: "打开 Perplexity",
    secondaryUrl: "https://www.perplexity.ai/pro",
    secondaryLabel: "Pro 方案",
    featured: false,
  },
  {
    id: "grok",
    name: "Grok",
    aliases: ["grok", "xai", "supergrok"],
    category: "global_chat",
    tagline: "直连 X 平台实时动态与强推理对话",
    access: "proxy",
    payment: "global_card",
    priceHint: "免费限额 / SuperGrok $30/月",
    strengths: "追踪海外科技/开源圈实时讨论最快，推理响应速度快",
    url: "https://grok.com/",
    primaryLabel: "打开 Grok",
    featured: false,
    modelMatchers: ["grok"],
  },

  // ── AI 编程 IDE / CLI / 套餐 ──
  {
    id: "glm_coding",
    name: "智谱 GLM Coding Plan",
    aliases: ["glm", "智谱", "zhipu", "glm coding", "glm coding plan", "bigmodel"],
    category: "coding",
    tagline: "国内直连编程包月主力，微信/支付宝直开、兼容 Claude Code/Cline",
    access: "cn_direct",
    payment: "cn_pay",
    priceHint: "¥20–¥80/月（官方包月）",
    strengths: "国内低延迟零封号焦虑，支持 Anthropic/OpenAI 协议接入主流 Agent/IDE",
    url: "https://open.bigmodel.cn/",
    primaryLabel: "打开智谱开放平台",
    secondaryUrl: "https://chatglm.cn/",
    secondaryLabel: "智谱清言网页",
    workbenchHref: "/ai?guide=1",
    workbenchLabel: "接入工作台盯额度",
    featured: true,
    modelMatchers: ["glm"],
  },
  {
    id: "trae",
    name: "TRAE（AI IDE）",
    aliases: ["trae", "trae中国版", "字节ide", "通义灵码"],
    category: "coding",
    tagline: "国内直连免费起步的 AI IDE，自带 Tab 补全与多文件编辑",
    access: "cn_direct",
    payment: "free",
    priceHint: "中国版免费 / 国际版 $10/月",
    strengths: "学生与轻量开发零月费起步，中文界面友好、开箱即用",
    url: "https://www.trae.cn/",
    primaryLabel: "下载 TRAE 中国版",
    secondaryUrl: "https://www.trae.ai/",
    secondaryLabel: "国际版官网",
    featured: true,
  },
  {
    id: "cursor",
    name: "Cursor",
    aliases: ["cursor", "cursor ide", "cursor pro"],
    category: "coding",
    tagline: "行业标杆 AI IDE，丝滑 Tab 预测补全与可视化 Diff 审阅",
    access: "proxy",
    payment: "global_card",
    priceHint: "免费试用 / Pro $20/月",
    strengths: "行内补全手感极佳、多文件 Composer 改代码直觉顺手",
    url: "https://cursor.com/",
    primaryLabel: "打开 Cursor",
    secondaryUrl: "https://cursor.com/pricing",
    secondaryLabel: "查看套餐",
    featured: true,
  },
  {
    id: "windsurf",
    name: "Windsurf",
    aliases: ["windsurf", "codeium"],
    category: "coding",
    tagline: "高性价比海外 AI IDE，内置 Cascade 多步工程流",
    access: "proxy",
    payment: "global_card",
    priceHint: "免费试用 / Pro $15/月",
    strengths: "定价低于 Cursor，支持全仓上下文检索与局部 Diff 审查",
    url: "https://windsurf.com/",
    primaryLabel: "打开 Windsurf",
    secondaryUrl: "https://windsurf.com/pricing",
    secondaryLabel: "查看价格",
    featured: false,
  },
  {
    id: "github_copilot",
    name: "GitHub Copilot",
    aliases: ["copilot", "github copilot"],
    category: "coding",
    tagline: "老牌官方多模型编程订阅，VS Code / JetBrains 原生集成（学生免费）",
    access: "cn_direct",
    payment: "global_card",
    priceHint: "免费层 / Pro $10/月（学生免费）",
    strengths: "国内基本可用、$10 档支持切换多家主流模型、合规稳定",
    url: "https://github.com/features/copilot",
    primaryLabel: "打开 Copilot",
    secondaryUrl: "https://github.com/features/copilot/plans",
    secondaryLabel: "查看计划",
    featured: false,
  },
  {
    id: "claude_code",
    name: "Claude Code",
    aliases: ["claude code", "claude-code", "cc"],
    category: "coding",
    tagline: "Anthropic 官方终端工程 Agent，全仓改代码、跑测试、做审查",
    access: "proxy",
    payment: "global_card",
    priceHint: "随 Claude Pro/Max 或兼容 API 按量",
    strengths: "复杂重构与长程工程交付能力最强，完美支持 Skill / MCP 生态",
    url: "https://docs.anthropic.com/en/docs/claude-code/overview",
    primaryLabel: "安装与文档",
    workbenchHref: "/discover/skills",
    workbenchLabel: "装团队 Skill",
    featured: true,
    modelMatchers: ["claude"],
  },
  {
    id: "codex_cli",
    name: "OpenAI Codex CLI",
    aliases: ["codex", "codex cli", "openai codex"],
    category: "coding",
    tagline: "OpenAI 官方终端编程 Agent，支持沙箱跑测与 ChatGPT 订阅额度直连",
    access: "proxy",
    payment: "global_card",
    priceHint: "含于 ChatGPT Plus/Pro 或 API 按量",
    strengths: "算法/后端重构与代码评审精准，可直接在工作台 5 分钟静默同步额度",
    url: "https://github.com/openai/codex",
    primaryLabel: "打开 Codex 仓库",
    workbenchHref: "/ai/codex-connector",
    workbenchLabel: "同步 Codex 额度",
    featured: false,
    modelMatchers: ["codex", "gpt-5"],
  },
  {
    id: "antigravity",
    name: "Antigravity (AGY)",
    aliases: ["antigravity", "agy", "agy-cli"],
    category: "coding",
    tagline: "支持 Gemini / 多模型与 Skill 工作流的 Agentic 开发环境",
    access: "proxy",
    payment: "global_card",
    priceHint: "支持 Google AI 订阅 / 熟人共享额度",
    strengths: "支持多代理协作与长上下文大仓分析，可接本站共享额度自动分摊",
    url: "https://antigravity.google/",
    primaryLabel: "打开 Antigravity",
    workbenchHref: "/ai/quota",
    workbenchLabel: "查看共享额度",
    featured: false,
    modelMatchers: ["gemini"],
  },
  {
    id: "opencode",
    name: "OpenCode",
    aliases: ["opencode", "opencode go"],
    category: "coding",
    tagline: "开源多模型终端编程 Agent，自由接入中转站、GLM、DeepSeek 与本地模型",
    access: "cn_direct",
    payment: "free",
    priceHint: "软件开源免费（自备 API）",
    strengths: "不绑定单一厂商，国内直连配国产包月或中转子 Key 极灵活",
    url: "https://opencode.ai/",
    primaryLabel: "打开 OpenCode",
    secondaryUrl: "https://github.com/anomalyco/opencode",
    secondaryLabel: "GitHub 源码",
    featured: false,
  },
  {
    id: "dsh",
    name: "DeepSeek Harness (dsh)",
    aliases: ["dsh", "deepseek harness", "deepseek cli"],
    category: "coding",
    tagline: "DeepSeek 终端开发流，搭配官方峰谷按量计费极省钱",
    access: "cn_direct",
    payment: "cn_pay",
    priceHint: "按官方 API 实耗（夜间谷价更低）",
    strengths: "国内直连免代理，支持接入工作台每 5 分钟静默统计每日官号开销",
    url: "https://platform.deepseek.com/",
    primaryLabel: "DeepSeek 控制台",
    workbenchHref: "/ai/dsh-connector",
    workbenchLabel: "配置本机同步",
    featured: false,
    modelMatchers: ["deepseek"],
  },
  {
    id: "workbuddy",
    name: "WorkBuddy",
    aliases: ["workbuddy", "wb"],
    category: "coding",
    tagline: "桌面 AI 工程协作工具，可同步本机每日模型用量与积分到工作台",
    access: "cn_direct",
    payment: "cn_pay",
    priceHint: "按积分/套餐计费",
    strengths: "适合团队日常多模型编码与办公任务，支持 Windows 一键静默统计用量",
    url: "https://www.codebuddy.cn/",
    primaryLabel: "了解 WorkBuddy",
    workbenchHref: "/ai/workbuddy-connector",
    workbenchLabel: "配置本机同步",
    featured: false,
  },

  // ── 长文档与科研 ──
  {
    id: "notebooklm",
    name: "NotebookLM",
    aliases: ["notebooklm", "notebook lm", "google notebooklm"],
    category: "research",
    tagline: "上传整批 PDF 论文/芯片手册做带出处引用的零幻觉问答与播客摘要",
    access: "proxy",
    payment: "free",
    priceHint: "免费层极慷慨",
    strengths: "严格基于上传文献回答并标出原文段落位置，科研读论文与读手册神器",
    url: "https://notebooklm.google.com/",
    primaryLabel: "打开 NotebookLM",
    featured: true,
  },
  {
    id: "google_ai_studio",
    name: "Google AI Studio",
    aliases: ["ai studio", "google ai studio", "aistudio"],
    category: "research",
    tagline: "直接调用百万上下文 Gemini 模型处理超长代码、PDF 与视频素材",
    access: "proxy",
    payment: "free",
    priceHint: "开发者免费试用额度高",
    strengths: "自由控温、传大体积 PDF/音视频零压缩，科研与开发原型测试利器",
    url: "https://aistudio.google.com/",
    primaryLabel: "打开 AI Studio",
    featured: false,
    modelMatchers: ["gemini"],
  },

  // ── 生图与视频 ──
  {
    id: "jimeng",
    name: "即梦 AI",
    aliases: ["jimeng", "即梦", "即梦ai", "dreamina"],
    category: "creative",
    tagline: "中文海报、公众号配图、PPT 插画与短视频生成，汉字排版准确率高",
    access: "cn_direct",
    payment: "free",
    priceHint: "每日免费积分 / 会员 ¥69/月起",
    strengths: "国内直连、中文提示词理解好、海报文字极少乱码",
    url: "https://jimeng.jianying.com/",
    primaryLabel: "打开即梦 AI",
    featured: true,
  },
  {
    id: "keling",
    name: "可灵 AI",
    aliases: ["keling", "可灵", "可灵ai", "kling"],
    category: "creative",
    tagline: "国产第一梯队图生视频与文生视频创作平台",
    access: "cn_direct",
    payment: "cn_pay",
    priceHint: "免费体验积分 / 会员 ¥66/月起",
    strengths: "动态镜头连贯度高、国内直连微信支付宝方便",
    url: "https://app.klingai.com/cn/",
    primaryLabel: "打开可灵 AI",
    featured: false,
  },
  {
    id: "midjourney",
    name: "Midjourney",
    aliases: ["midjourney", "mj"],
    category: "creative",
    tagline: "商业级视觉审美、角色一致性与艺术画风参考标杆",
    access: "proxy",
    payment: "global_card",
    priceHint: "$10–$30/月",
    strengths: "顶级构图与光影质感，支持 `--sref` 锁定系列统一画风",
    url: "https://www.midjourney.com/",
    primaryLabel: "打开 Midjourney",
    featured: false,
  },

  // ── 客户端、聚合与本地离线 ──
  {
    id: "cherry_studio",
    name: "Cherry Studio",
    aliases: ["cherry", "cherry studio", "cherrystudio", "chatbox"],
    category: "client_local",
    tagline: "开源全平台桌面客户端，一站接入中转站、DeepSeek、GLM 与本地 Ollama",
    access: "cn_direct",
    payment: "free",
    priceHint: "开源免费（配 API 使用）",
    strengths: "一个界面同时切多家模型、支持知识库与自定义助手模板，按量最省钱",
    url: "https://www.cherry-ai.com/",
    primaryLabel: "下载 Cherry Studio",
    secondaryUrl: "https://github.com/CherryHQ/cherry-studio",
    secondaryLabel: "GitHub",
    featured: true,
  },
  {
    id: "cline",
    name: "Cline / Roo Code",
    aliases: ["cline", "roo code", "roocode", "continue"],
    category: "client_local",
    tagline: "VS Code 开源 AI 编程插件，可自由绑定国产 API、中转站或本地 Ollama",
    access: "cn_direct",
    payment: "free",
    priceHint: "插件免费（自备 API 或本地模型）",
    strengths: "不锁死 IDE 订阅，用多少算多少，涉密场景可直接指向本机 Ollama",
    url: "https://cline.bot/",
    primaryLabel: "打开 Cline",
    secondaryUrl: "https://github.com/cline/cline",
    secondaryLabel: "GitHub",
    featured: false,
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    aliases: ["openrouter", "open router"],
    category: "client_local",
    tagline: "全球主流闭源/开源模型统一 API 聚合与公开价格基准（含 :free 免费模型）",
    access: "proxy",
    payment: "global_card",
    priceHint: "按量无月费（含免费模型）",
    strengths: "一个 Key 调遍全球最新上线模型，本站新模型动态即同步自此",
    url: "https://openrouter.ai/",
    primaryLabel: "打开 OpenRouter",
    secondaryUrl: "https://openrouter.ai/models",
    secondaryLabel: "模型与定价",
    workbenchHref: "/discover/rankings?tab=releases",
    workbenchLabel: "站内新模型榜",
    featured: false,
  },
  {
    id: "ollama",
    name: "Ollama",
    aliases: ["ollama", "lm studio", "lmstudio", "open webui", "本地部署", "本地模型"],
    category: "client_local",
    tagline: "一键本机/内网运行 Qwen-Coder、DeepSeek 蒸馏版与 Gemma，数据零出网",
    access: "local",
    payment: "free",
    priceHint: "完全免费（依赖本机显存/内存）",
    strengths: "涉密代码与内部文档零外发，兼容 OpenAI API 可直连 Cline / Cherry Studio",
    url: "https://ollama.com/",
    primaryLabel: "下载 Ollama",
    secondaryUrl: "https://ollama.com/library",
    secondaryLabel: "模型库",
    featured: true,
  },
  {
    id: "comfyui",
    name: "ComfyUI",
    aliases: ["comfyui", "comfy", "flux", "sdxl"],
    category: "client_local",
    tagline: "本地可控节点式生图工作流，支持 FLUX / ControlNet 涉密素材零上传",
    access: "local",
    payment: "free",
    priceHint: "完全免费（建议 12GB+ 显存）",
    strengths: "批量统一画风、局部精修与构图锁定，素材全程停留在本地设备",
    url: "https://www.comfy.org/",
    primaryLabel: "下载 ComfyUI",
    secondaryUrl: "https://github.com/comfyanonymous/ComfyUI",
    secondaryLabel: "GitHub",
    featured: false,
  },
];

const CATALOG_BY_ID = new Map<string, AiCatalogTool>(
  AI_CATALOG.map((tool) => [tool.id, tool]),
);

const ALIAS_TO_ID = new Map<string, string>();
for (const tool of AI_CATALOG) {
  ALIAS_TO_ID.set(tool.id.toLowerCase(), tool.id);
  ALIAS_TO_ID.set(tool.name.toLowerCase(), tool.id);
  for (const alias of tool.aliases) {
    ALIAS_TO_ID.set(alias.toLowerCase(), tool.id);
  }
}

export function getCatalogTool(id: string): AiCatalogTool | null {
  return CATALOG_BY_ID.get(id) ?? null;
}

/**
 * Strictly resolves an LLM-supplied toolId or common name/alias to an audited catalog tool ID.
 * Returns null for unknown/hallucinated entries or raw URLs.
 */
export function resolveCatalogToolId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 80 || /^https?:\/\//i.test(cleaned)) return null;

  const exact = ALIAS_TO_ID.get(cleaned);
  if (exact) return exact;

  // Normalize punctuation/whitespace (e.g. "claude-code" -> "claude code")
  const norm = cleaned.replace(/[_\-./]+/g, " ").replace(/\s+/g, " ").trim();
  const normExact = ALIAS_TO_ID.get(norm) ?? ALIAS_TO_ID.get(norm.replace(/\s+/g, "_"));
  if (normExact) return normExact;

  // Substring match against aliases >= 3 chars (longest match first to prefer "claude code" over "claude").
  let bestId: string | null = null;
  let bestLen = 0;
  for (const [alias, id] of ALIAS_TO_ID) {
    if (alias.length < 3) continue;
    if (norm.includes(alias) && alias.length > bestLen) {
      bestId = id;
      bestLen = alias.length;
    }
  }
  return bestId;
}

export function formatCatalogForPrompt(environment: "any" | "cn_direct" | "proxy_cn_pay" | "global_card" | "strict_local"): string {
  let filtered: AiCatalogTool[];
  if (environment === "strict_local") {
    filtered = AI_CATALOG.filter((t) => t.access === "local");
  } else if (environment === "cn_direct") {
    const cnAndLocal = AI_CATALOG.filter((t) => t.access === "cn_direct" || t.access === "local");
    const globalCompare = AI_CATALOG.filter((t) => ["claude", "chatgpt", "gemini"].includes(t.id));
    filtered = [...cnAndLocal, ...globalCompare];
  } else {
    // Keep top 22 highest-utility tools so prompt stays focused and token-lean
    const priorityOrder = (t: AiCatalogTool) => (t.featured ? 0 : 1);
    filtered = [...AI_CATALOG].sort((a, b) => priorityOrder(a) - priorityOrder(b)).slice(0, 22);
  }

  return filtered
    .map((t) => {
      const accessNote =
        environment === "cn_direct" && t.access === "proxy"
          ? "需外网(仅作对比不可作主力)"
          : ACCESS_LABEL[t.access];
      return `- ${t.id} | ${t.name} | ${accessNote} | ${t.priceHint} | ${t.strengths}`;
    })
    .join("\n");
}
