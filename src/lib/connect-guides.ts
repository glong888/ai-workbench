import type { Account } from "@/lib/types";

export interface SubscriptionPreset {
  id: string;
  label: string;
  name: string;
  price: string;
  currency: "CNY" | "USD" | "HKD" | "EUR" | "JPY";
  billingCycle: "monthly" | "yearly" | "custom";
  noteHint: string;
}

export const SUBSCRIPTION_PRESETS: readonly SubscriptionPreset[] = [
  { id: "gemini-shared", label: "Gemini 合租", name: "Gemini 共享合租", price: "35", currency: "CNY", billingCycle: "monthly", noteHint: "Antigravity / Gemini 熟人合租分摊" },
  { id: "gemini-pro", label: "Gemini 个人", name: "Google AI Pro (Gemini)", price: "145", currency: "CNY", billingCycle: "monthly", noteHint: "约 $19.99/月，含 2TB Google One" },
  { id: "glm-coding", label: "智谱 GLM", name: "智谱 GLM Coding Plan", price: "40", currency: "CNY", billingCycle: "monthly", noteHint: "国产官方编程包月" },
  { id: "relay-topup", label: "中转站预算", name: "AI 中转站月预算", price: "100", currency: "CNY", billingCycle: "monthly", noteHint: "API 中转站按量充值 / 包月" },
  { id: "chatgpt-plus", label: "ChatGPT Plus", name: "ChatGPT Plus", price: "145", currency: "CNY", billingCycle: "monthly", noteHint: "约 $20/月，可按实际人民币扣款改价" },
  { id: "claude-pro", label: "Claude Pro", name: "Claude Pro", price: "145", currency: "CNY", billingCycle: "monthly", noteHint: "约 $20/月，可按实际人民币扣款改价" },
  { id: "cursor-pro", label: "Cursor Pro", name: "Cursor Pro", price: "145", currency: "CNY", billingCycle: "monthly", noteHint: "AI IDE 编程订阅，约 $20/月" },
  { id: "claude-max", label: "Claude Max", name: "Claude Max (5x)", price: "720", currency: "CNY", billingCycle: "monthly", noteHint: "约 $100/月，Claude Code 高额度档" },
];

export const CURRENCY_OPTIONS = [
  { code: "CNY", label: "CNY（人民币 ¥）" },
  { code: "USD", label: "USD（美元 $）" },
  { code: "HKD", label: "HKD（港币 HK$）" },
  { code: "EUR", label: "EUR（欧元 €）" },
  { code: "JPY", label: "JPY（日元 ¥）" },
] as const;

export interface AdapterGuideInfo {
  adapter: Account["adapter"];
  title: string;
  badge: string;
  shortDesc: string;
  needsBaseUrl: boolean;
  urlPlaceholder: string;
  keyLabel: string;
  keyPlaceholder: string;
  steps: readonly string[];
  pitfall: string;
  defaultCurrency: "USD" | "CNY";
  defaultNamePlaceholder: string;
}

export const ADAPTER_CONNECT_GUIDES: Record<Exclude<Account["adapter"], "codex" | "manual">, AdapterGuideInfo> = {
  sub2api: {
    adapter: "sub2api",
    title: "Sub2API 中转站",
    badge: "自动同步余额 + 按模型花销",
    shortDesc: "填入站点地址与 sk- 模型 Key，自动统计余额、每日消耗和每个模型的 Token 成本。",
    needsBaseUrl: true,
    urlPlaceholder: "https://your-sub2api.example/v1",
    keyLabel: "模型 API Key（sk- 开头）",
    keyPlaceholder: "sk-xxxxxxxxxxxxxxxx",
    steps: [
      "登录你的 Sub2API 中转站后台，复制你在客户端里使用的模型 API Key（通常以 sk- 开头）。",
      "站点地址填写中转站 HTTPS 根地址或带 /v1 的地址（如 https://relay.example.com/v1）。",
      "点击下方「先测试连接」，通过后再保存，即可在「用量分析」看到每天按模型的精准开销。",
    ],
    pitfall: "注意：站点地址必须为 HTTPS 根地址或以 /v1 结尾，不能包含 /chat/completions 等子路径。",
    defaultCurrency: "USD",
    defaultNamePlaceholder: "例如：主力 Sub2API 中转",
  },
  newapi: {
    adapter: "newapi",
    title: "New API / One API 中转站",
    badge: "自动同步余额 + 今日消费",
    shortDesc: "最常见的开源中转站面板，支持自动拉取剩余额度、今日消耗与站点套餐。",
    needsBaseUrl: true,
    urlPlaceholder: "https://your-relay.example",
    keyLabel: "系统访问令牌（Access Token）",
    keyPlaceholder: "粘贴个人设置里的系统访问令牌",
    steps: [
      "登录中转站网页 → 点击「个人设置」→ 找到「安全设置 / 系统访问令牌」。",
      "点击生成并复制「系统访问令牌（Access Token）」——不是令牌列表里的 sk- 模型 Key。",
      "站点地址填写中转站首页根域名（如 https://api.example.com，不需要加 /v1）。",
    ],
    pitfall: "最常见报错原因：把 sk- 模型调用 Key 填到这里会返回 401，请务必使用「系统访问令牌」。",
    defaultCurrency: "USD",
    defaultNamePlaceholder: "例如：主力 New API 中转",
  },
  oneapi: {
    adapter: "oneapi",
    title: "One API 经典中转站",
    badge: "自动同步余额 + 今日消费",
    shortDesc: "兼容经典 One API 面板，使用系统访问令牌查询余额与消费日志。",
    needsBaseUrl: true,
    urlPlaceholder: "https://your-oneapi.example",
    keyLabel: "系统访问令牌（Access Token）",
    keyPlaceholder: "粘贴个人设置里的系统访问令牌",
    steps: [
      "登录 One API 网页 → 进入「个人设置」→ 点击「生成系统访问令牌」。",
      "站点地址填首页根域名（如 https://api.example.com，不要带 /v1）。",
      "如不确定站点是 New API 还是 One API，两者接口兼容，点「先测试连接」即可验证。",
    ],
    pitfall: "同样需要「系统访问令牌」，不要填写 sk- 模型 Key。",
    defaultCurrency: "USD",
    defaultNamePlaceholder: "例如：One API 中转站",
  },
  glmcoding: {
    adapter: "glmcoding",
    title: "智谱 GLM Coding Plan",
    badge: "5h / 周 / MCP 实时窗口",
    shortDesc: "国内直连编程包月，只需填入智谱开放平台 API Key 即可实时查看剩余比例。",
    needsBaseUrl: false,
    urlPlaceholder: "",
    keyLabel: "智谱 API Key",
    keyPlaceholder: "粘贴 open.bigmodel.cn 的 API Key",
    steps: [
      "打开智谱开放平台（open.bigmodel.cn）并登录已开通 Coding Plan 的账号。",
      "进入右上角「API Keys」页面，复制你的 API Key 粘贴到下方（无需填写站点地址）。",
      "点「先测试连接」，成功后自动同步 5 小时额度、周额度与 MCP 调用次数。",
    ],
    pitfall: "仅开通了 GLM Coding Plan 订阅的账号可拉取窗口额度，普通按量账号会返回无订阅提示。",
    defaultCurrency: "CNY",
    defaultNamePlaceholder: "例如：智谱 GLM Coding",
  },
  opencodego: {
    adapter: "opencodego",
    title: "OpenCode Go 套餐",
    badge: "5h / 周 / 月实时窗口",
    shortDesc: "填入 OpenCode Go API Key，自动追踪滚动窗口、周额度与月度剩余额度。",
    needsBaseUrl: false,
    urlPlaceholder: "",
    keyLabel: "OpenCode Go API Key",
    keyPlaceholder: "粘贴 OpenCode Go API Key",
    steps: [
      "登录 opencode.ai 账号并确认已订阅 OpenCode Go 套餐。",
      "复制控制台中的 API Key 粘贴到下方，无需填写站点地址。",
      "点「先测试连接」验证通过后保存，系统会自动刷新窗口重置时间。",
    ],
    pitfall: "若提示 401/403，请确认 Key 对应账号的 OpenCode Go 订阅仍在有效期内。",
    defaultCurrency: "USD",
    defaultNamePlaceholder: "例如：OpenCode Go",
  },
  deepseek: {
    adapter: "deepseek",
    title: "DeepSeek 官方余额",
    badge: "实时总余额（充值 + 赠金）",
    shortDesc: "填入任意一个有效的 DeepSeek 官方 sk- Key，即可同步整户实时余额（赠金 + 充值余额），不会与 DeepSeek Harness 用量重复计费。",
    needsBaseUrl: false,
    urlPlaceholder: "",
    keyLabel: "DeepSeek 官方 API Key（sk- 开头）",
    keyPlaceholder: "sk-xxxxxxxxxxxxxxxx",
    steps: [
      "登录 platform.deepseek.com →「API keys」页面，复制该账号下任意一个有效 API Key（无需填写站点地址）。",
      "任意一个 Key 读取的都是整个 DeepSeek 账号的总余额（包含赠金与充值余额），不需要填多个 Key。",
      "点「先测试连接」验证通过后保存；如需同时看按天 / 按模型 Token 与峰谷花费明细，可搭配「DeepSeek 本机同步」。",
    ],
    pitfall: "DeepSeek 官方接口仅开放账户余额查询（/user/balance），未开放历史账单与 Token 明细；每日模型与 Token 统计请配合 DeepSeek Harness 本机同步使用。",
    defaultCurrency: "CNY",
    defaultNamePlaceholder: "例如：DeepSeek 官方账户",
  },
};

export function capabilityDisplayLabel(key: string, adapter: Account["adapter"]): string {
  if (adapter === "sub2api" && key === "account") return "Key 用量接口";
  if (adapter === "deepseek" && key === "account") return "官方余额接口";
  if (adapter === "glmcoding") {
    return ({ account: "账户认证", plan: "套餐用量", fiveHour: "5 小时额度", weekly: "周额度", mcp: "MCP 额度" } as Record<string, string>)[key] || key;
  }
  return ({ status: "站点状态", account: "账户余额", todayUsage: "今日消费", plan: "套餐计划" } as Record<string, string>)[key] || key;
}
