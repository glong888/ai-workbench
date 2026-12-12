export const LEADERBOARD_CATEGORIES = ["text", "code", "vision"] as const;
export type LeaderboardCategory = (typeof LEADERBOARD_CATEGORIES)[number];

export const PRICING_CATEGORIES = ["chat", "coding", "multimodal", "search"] as const;
export type PricingCategory = (typeof PRICING_CATEGORIES)[number];

export type RadarSyncKey = "leaderboard" | "releases" | "priceai";
export type RadarScope = RadarSyncKey | LeaderboardCategory | "all";

export const BOARD_SOURCES = {
  aa: { label: "Artificial Analysis", href: "https://artificialanalysis.ai/leaderboards/models" },
  router: { label: "AA · OpenRouter 收录", href: "https://openrouter.ai/models" },
  openlm: { label: "OpenLM Arena +", href: "https://openlm.ai/chatbot-arena/" },
  legacy: { label: "历史快照", href: "" },
} as const;
export type BoardProvider = keyof typeof BOARD_SOURCES;
export const BOARD_PROVIDERS: Record<LeaderboardCategory, BoardProvider[]> = {
  text: ["aa", "router", "openlm"], code: ["aa", "openlm"], vision: ["openlm"],
};

export interface BoardSnapshot {
  category: LeaderboardCategory;
  provider: BoardProvider;
  attemptedAt: string | null;
  checkedAt: string | null;
  sourceAt: string | null;
  changedAt: string | null;
  error: string;
  rows: LeaderboardEntry[];
}

export type BoardStatus = Omit<BoardSnapshot, "rows">;

export function boardHealth(board: BoardStatus, now: number) {
  if (board.error || board.provider === "legacy") return "同步异常";
  if (!board.checkedAt) return "等待同步";
  if (now - Date.parse(board.checkedAt) > 6 * 3600_000) return "检查延迟";
  if (board.sourceAt && now - Date.parse(board.sourceAt) > 7 * 86400_000) return "来源较旧";
  if (board.changedAt && now - Date.parse(board.changedAt) > 7 * 86400_000) return "近期无变化";
  return "已检查";
}

export function boardMetric(provider: BoardProvider, category: LeaderboardCategory) {
  if (provider === "openlm") return "Elo";
  if (provider === "legacy") return "分数";
  return category === "code" ? "FrontierCode-AA 2.0" : "智能指数";
}

export interface LeaderboardEntry {
  category: LeaderboardCategory;
  modelKey: string;
  modelName: string;
  vendor: string;
  license: string;
  rank: number;
  prevRank: number | null;
  isNew?: boolean;
  modelId?: string;
  score: number | null;
  ci: number | null;
  votes: number | null;
  sourceName: string;
  fetchedAt: string;
  promptPricePerM?: number | null;
  completionPricePerM?: number | null;
  contextLength?: number | null;
}

export interface ModelReleaseEntry {
  modelId: string;
  canonicalSlug?: string;
  name: string;
  vendor: string;
  releasedAt: string;
  contextLength: number | null;
  promptPricePerM: number | null;
  completionPricePerM: number | null;
  modalities: string;
  description: string;
  sourceUrl: string;
  firstSeenAt: string;
  updatedAt: string;
}

export interface ModelReleaseGroup extends ModelReleaseEntry {
  variants: ModelReleaseEntry[];
}

export interface SubscriptionPriceEntry {
  slug: string;
  service: string;
  planName: string;
  category: PricingCategory;
  sourceType: "official" | "priceai_live" | "channel";
  officialPriceUsd: number | null;
  officialPriceCny: number | null;
  channelLowCny: number | null;
  channelNote: string;
  billingCycle: string;
  networkHint: string;
  paymentHint: string;
  stockStatus: string;
  sourceName: string;
  sourceUrl: string;
  updatedAt: string;
}

export interface RadarSyncStatus {
  sourceKey: RadarSyncKey;
  sourceLabel: string;
  lastAttemptAt: string | null;
  lastOkAt: string | null;
  lastError: string;
  itemCount: number;
}

export const LEADERBOARD_CATEGORY_META: Record<LeaderboardCategory, { label: string; desc: string }> = {
  text: { label: "综合能力", desc: "对话、推理与知识" },
  code: { label: "编程能力", desc: "代码生成、排错与重构" },
  vision: { label: "视觉理解", desc: "识图、图表推理与多模态" },
};

export const PRICING_CATEGORY_META: Record<PricingCategory, { label: string }> = {
  chat: { label: "综合对话" },
  coding: { label: "AI 编程" },
  multimodal: { label: "多模态 / 创作" },
  search: { label: "AI 搜索" },
};

export const PRICEAI_HOME_URL = "https://priceai.cc";

export const OFFICIAL_SUBSCRIPTION_BASELINE: ReadonlyArray<Omit<SubscriptionPriceEntry, "updatedAt">> = [
  {
    slug: "chatgpt_plus",
    service: "ChatGPT",
    planName: "Plus 个人版",
    category: "chat",
    sourceType: "official",
    officialPriceUsd: 20,
    officialPriceCny: 145,
    channelLowCny: null,
    channelNote: "官订约 $20/月；第三方代充/合租可对照 PriceAI 实时底价",
    billingCycle: "月付",
    networkHint: "需海外网络",
    paymentHint: "海外信用卡 / Apple 礼品卡",
    stockStatus: "",
    sourceName: "OpenAI 官方基准",
    sourceUrl: "https://chatgpt.com/pricing",
  },
  {
    slug: "chatgpt_pro",
    service: "ChatGPT",
    planName: "Pro 旗舰版",
    category: "chat",
    sourceType: "official",
    officialPriceUsd: 200,
    officialPriceCny: 1450,
    channelLowCny: null,
    channelNote: "重度研究与无限旗舰推理档位",
    billingCycle: "月付",
    networkHint: "需海外网络",
    paymentHint: "海外信用卡",
    stockStatus: "",
    sourceName: "OpenAI 官方基准",
    sourceUrl: "https://chatgpt.com/pricing",
  },
  {
    slug: "chatgpt_team",
    service: "ChatGPT",
    planName: "Team / Business 席位",
    category: "chat",
    sourceType: "official",
    officialPriceUsd: 30,
    officialPriceCny: 215,
    channelLowCny: null,
    channelNote: "年付 $25/席/月，月付 $30/席/月（至少 2 席）",
    billingCycle: "月付",
    networkHint: "需海外网络",
    paymentHint: "海外信用卡",
    stockStatus: "",
    sourceName: "OpenAI 官方基准",
    sourceUrl: "https://chatgpt.com/pricing",
  },
  {
    slug: "claude_pro",
    service: "Claude",
    planName: "Pro 个人版",
    category: "coding",
    sourceType: "official",
    officialPriceUsd: 20,
    officialPriceCny: 145,
    channelLowCny: null,
    channelNote: "含网页/桌面端及 Claude Code 轻量额度（年付约 $17/月）",
    billingCycle: "月付",
    networkHint: "需纯净海外节点",
    paymentHint: "海外信用卡 / Apple 内购",
    stockStatus: "",
    sourceName: "Anthropic 官方基准",
    sourceUrl: "https://claude.ai/pricing",
  },
  {
    slug: "claude_max",
    service: "Claude",
    planName: "Max 5x / 20x 档",
    category: "coding",
    sourceType: "official",
    officialPriceUsd: 100,
    officialPriceCny: 725,
    channelLowCny: null,
    channelNote: "$100/月（5x 额度）或 $200/月（20x 额度），适合重度 Claude Code",
    billingCycle: "月付",
    networkHint: "需纯净海外节点",
    paymentHint: "海外信用卡",
    stockStatus: "",
    sourceName: "Anthropic 官方基准",
    sourceUrl: "https://claude.ai/pricing",
  },
  {
    slug: "gemini_pro",
    service: "Gemini",
    planName: "Google AI Pro（含 2TB 云盘）",
    category: "multimodal",
    sourceType: "official",
    officialPriceUsd: 19.99,
    officialPriceCny: 145,
    channelLowCny: null,
    channelNote: "含 Gemini 旗舰模型、Antigravity / CLI 额度与 Google One 2TB",
    billingCycle: "月付",
    networkHint: "需海外网络",
    paymentHint: "海外卡 / Google Play 礼品卡",
    stockStatus: "",
    sourceName: "Google 官方基准",
    sourceUrl: "https://one.google.com/about/google-ai-plans/",
  },
  {
    slug: "gemini_ultra",
    service: "Gemini",
    planName: "Google AI Ultra",
    category: "multimodal",
    sourceType: "official",
    officialPriceUsd: 249.99,
    officialPriceCny: 1810,
    channelLowCny: null,
    channelNote: "最高视频/多模态与 Agent 额度（含 30TB 云盘）",
    billingCycle: "月付",
    networkHint: "需海外网络",
    paymentHint: "海外信用卡",
    stockStatus: "",
    sourceName: "Google 官方基准",
    sourceUrl: "https://one.google.com/about/google-ai-plans/",
  },
  {
    slug: "cursor_pro",
    service: "Cursor",
    planName: "Pro 个人版",
    category: "coding",
    sourceType: "official",
    officialPriceUsd: 20,
    officialPriceCny: 145,
    channelLowCny: null,
    channelNote: "主流 AI IDE；另提供 Pro+ ($60/月) 与 Ultra ($200/月)",
    billingCycle: "月付",
    networkHint: "国内基本可用（部分模型需代理）",
    paymentHint: "海外卡 / 支付宝部分区服",
    stockStatus: "",
    sourceName: "Cursor 官方基准",
    sourceUrl: "https://cursor.com/pricing",
  },
  {
    slug: "windsurf_pro",
    service: "Windsurf",
    planName: "Pro 个人版",
    category: "coding",
    sourceType: "official",
    officialPriceUsd: 15,
    officialPriceCny: 109,
    channelLowCny: null,
    channelNote: "入门门槛略低于 Cursor，含 Cascade Agent 额度",
    billingCycle: "月付",
    networkHint: "建议海外网络",
    paymentHint: "海外信用卡",
    stockStatus: "",
    sourceName: "Windsurf 官方基准",
    sourceUrl: "https://windsurf.com/pricing",
  },
  {
    slug: "github_copilot_pro",
    service: "GitHub Copilot",
    planName: "Pro 个人版",
    category: "coding",
    sourceType: "official",
    officialPriceUsd: 10,
    officialPriceCny: 73,
    channelLowCny: null,
    channelNote: "性价比最高的官方多模型编程订阅（学生可免费认证）",
    billingCycle: "月付",
    networkHint: "国内基本可用",
    paymentHint: "海外卡 / PayPal",
    stockStatus: "",
    sourceName: "GitHub 官方基准",
    sourceUrl: "https://github.com/features/copilot/plans",
  },
  {
    slug: "grok_super",
    service: "Grok",
    planName: "SuperGrok / X Premium+",
    category: "chat",
    sourceType: "official",
    officialPriceUsd: 30,
    officialPriceCny: 218,
    channelLowCny: null,
    channelNote: "实时 X 舆论检索与 Grok 旗舰推理，地区商店价差较大",
    billingCycle: "月付",
    networkHint: "需海外网络",
    paymentHint: "海外卡 / App Store",
    stockStatus: "",
    sourceName: "xAI 官方基准",
    sourceUrl: "https://x.ai/grok",
  },
  {
    slug: "perplexity_pro",
    service: "Perplexity",
    planName: "Pro 会员",
    category: "search",
    sourceType: "official",
    officialPriceUsd: 20,
    officialPriceCny: 145,
    channelLowCny: null,
    channelNote: "深度联网检索与多模型切换（第三方渠道常有年卡活动价）",
    billingCycle: "月付",
    networkHint: "需海外网络",
    paymentHint: "海外卡 / Apple 内购",
    stockStatus: "",
    sourceName: "Perplexity 官方基准",
    sourceUrl: "https://www.perplexity.ai/pro",
  },
  {
    slug: "glm_coding_plan",
    service: "智谱 GLM",
    planName: "GLM Coding Plan（包月套餐）",
    category: "coding",
    sourceType: "official",
    officialPriceUsd: null,
    officialPriceCny: 20,
    channelLowCny: null,
    channelNote: "国内直连编程包月（Lite ¥20 起 / Pro / Max），支持 Claude Code 与常见 IDE",
    billingCycle: "月付",
    networkHint: "国内直连",
    paymentHint: "微信 / 支付宝",
    stockStatus: "有货",
    sourceName: "智谱官方基准",
    sourceUrl: "https://open.bigmodel.cn/",
  },
  {
    slug: "trae_pro",
    service: "TRAE",
    planName: "个人版 / Pro",
    category: "coding",
    sourceType: "official",
    officialPriceUsd: 10,
    officialPriceCny: 72,
    channelLowCny: null,
    channelNote: "国内版免费体验国产旗舰，国际版 Pro 约 $10/月（首月常有 $3 活动）",
    billingCycle: "月付",
    networkHint: "国内版直连 / 国际版需代理",
    paymentHint: "支付宝 / 海外卡",
    stockStatus: "有货",
    sourceName: "TRAE 官方基准",
    sourceUrl: "https://www.trae.ai/pricing",
  },
  {
    slug: "kimi_member",
    service: "Kimi",
    planName: "免费 / 会员提速档",
    category: "chat",
    sourceType: "official",
    officialPriceUsd: null,
    officialPriceCny: 49,
    channelLowCny: null,
    channelNote: "基础免费额度充足；付费档解锁更高并发与深度研究额度",
    billingCycle: "月付",
    networkHint: "国内直连",
    paymentHint: "微信 / 支付宝",
    stockStatus: "有货",
    sourceName: "月之暗面官方基准",
    sourceUrl: "https://kimi.moonshot.cn/",
  },
  {
    slug: "deepseek_api",
    service: "DeepSeek",
    planName: "网页免费 / API 按量充值",
    category: "chat",
    sourceType: "official",
    officialPriceUsd: null,
    officialPriceCny: 0,
    channelLowCny: null,
    channelNote: "官方网页与 App 免费；API 随充随用，轻量日常每月仅数元人民币",
    billingCycle: "按量",
    networkHint: "国内直连",
    paymentHint: "微信 / 支付宝",
    stockStatus: "有货",
    sourceName: "DeepSeek 官方基准",
    sourceUrl: "https://api-docs.deepseek.com/quick_start/pricing",
  },
];

export const CHINESE_VENDORS = new Set([
  "DeepSeek",
  "Zhipu",
  "Zhipu GLM",
  "Z-ai",
  "Z.ai",
  "Alibaba",
  "Qwen",
  "Moonshot",
  "Moonshot AI",
  "MiniMax",
  "ByteDance",
  "Tencent",
  "Baidu",
  "StepFun",
  "01.AI",
  "Xiaomi",
]);

export function isChineseModel(vendor: string, name: string): boolean {
  return CHINESE_VENDORS.has(vendor) || /deepseek|qwen|glm|kimi|minimax|doubao|hunyuan|ernie|step-|baichuan/i.test(name);
}

export function normalizeModelMatchKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^[^/]+\//, "")
    .replace(/:[^/]+$/, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9]+/g, "");
}
