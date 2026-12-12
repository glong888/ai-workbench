import {
  normalizeModelMatchKey,
  OFFICIAL_SUBSCRIPTION_BASELINE,
  PRICEAI_HOME_URL,
  type LeaderboardCategory,
  type PricingCategory,
} from "@/lib/ai-radar";

export interface ParsedLeaderboardRow {
  modelKey: string;
  modelName: string;
  vendor: string;
  license: string;
  rank: number;
  score: number | null;
  ci: number | null;
  votes: number | null;
  sourceName: string;
  fetchedAt: string;
}

export interface ParsedModelRelease {
  modelId: string;
  canonicalSlug: string;
  intelligence: number | null;
  name: string;
  vendor: string;
  releasedAt: string;
  contextLength: number | null;
  promptPricePerM: number | null;
  completionPricePerM: number | null;
  modalities: string;
  description: string;
  sourceUrl: string;
}

export interface ParsedPriceAiOffer {
  slug: string;
  service: string;
  planName: string;
  category: PricingCategory;
  officialPriceUsd?: number | null;
  officialPriceCny?: number | null;
  channelLowCny: number | null;
  channelNote: string;
  stockStatus: string;
  sourceName: string;
  sourceUrl: string;
}

const VENDOR_MAP: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  deepseek: "DeepSeek",
  "z-ai": "Zhipu GLM",
  zhipu: "Zhipu GLM",
  qwen: "Qwen",
  alibaba: "Alibaba",
  moonshotai: "Moonshot",
  moonshot: "Moonshot",
  "x-ai": "xAI",
  xai: "xAI",
  "meta-llama": "Meta",
  meta: "Meta",
  mistralai: "Mistral",
  mistral: "Mistral",
  minimax: "MiniMax",
  tencent: "Tencent",
  baidu: "Baidu",
  stepfun: "StepFun",
  bytedance: "ByteDance",
  "bytedance-seed": "ByteDance",
  xiaomi: "Xiaomi",
  nvidia: "NVIDIA",
  cohere: "Cohere",
  perplexity: "Perplexity",
  amazon: "Amazon",
  microsoft: "Microsoft",
  "01-ai": "01.AI",
};

export function inferVendorName(rawVendor: string | null | undefined, modelIdentifier: string): string {
  const clean = String(rawVendor ?? "").trim();
  if (clean) {
    const mapped = VENDOR_MAP[clean.toLowerCase()];
    return mapped ?? clean;
  }
  const lower = modelIdentifier.toLowerCase();
  const slashPrefix = lower.includes("/") ? lower.split("/", 1)[0] : "";
  if (slashPrefix && VENDOR_MAP[slashPrefix]) return VENDOR_MAP[slashPrefix];
  if (/(^|[-_/])(gpt|o1|o3|o4|chatgpt)/.test(lower)) return "OpenAI";
  if (/claude/.test(lower)) return "Anthropic";
  if (/gemini|gemma|veo|imagen/.test(lower)) return "Google";
  if (/deepseek/.test(lower)) return "DeepSeek";
  if (/glm/.test(lower)) return "Zhipu GLM";
  if (/qwen|qwq/.test(lower)) return "Qwen";
  if (/grok/.test(lower)) return "xAI";
  if (/kimi/.test(lower)) return "Moonshot";
  if (/llama/.test(lower)) return "Meta";
  if (/mistral|codestral|pixtral|devstral/.test(lower)) return "Mistral";
  if (/minimax/.test(lower)) return "MiniMax";
  if (/hunyuan|hy\d/.test(lower)) return "Tencent";
  if (/doubao|seed/.test(lower)) return "ByteDance";
  if (/ernie/.test(lower)) return "Baidu";
  if (/step-/.test(lower)) return "StepFun";
  return "";
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const num = Number(value.trim());
    if (Number.isFinite(num)) return num;
  }
  return null;
}

function parseCiValue(raw: unknown): number | null {
  const direct = toFiniteNumber(raw);
  if (direct !== null) return Math.round(Math.abs(direct) * 10) / 10;
  if (typeof raw === "string") {
    const nums = raw.match(/\d+(?:\.\d+)?/g);
    if (nums && nums.length > 0) {
      const val = Number(nums[nums.length - 1]);
      if (Number.isFinite(val)) return Math.round(Math.abs(val) * 10) / 10;
    }
  }
  return null;
}

export function parseArenaLeaderboardJson(
  raw: unknown,
  _category: LeaderboardCategory,
  sourceName: string,
  fallbackFetchedAt = new Date().toISOString(),
): ParsedLeaderboardRow[] {
  let list: unknown[] = [];
  let fetchedAt = fallbackFetchedAt;
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.models)) list = obj.models;
    else if (Array.isArray(obj.data)) list = obj.data;
    else if (Array.isArray(obj.entries)) list = obj.entries;
    const meta = obj.meta && typeof obj.meta === "object" ? (obj.meta as Record<string, unknown>) : null;
    const rawTs = typeof meta?.fetched_at === "string"
      ? meta.fetched_at
      : typeof obj.generated_at === "string"
        ? obj.generated_at
        : typeof obj.fetched_at === "string"
          ? obj.fetched_at
          : typeof obj.updated_at === "string"
            ? obj.updated_at
            : "";
    if (rawTs && Number.isFinite(Date.parse(rawTs))) {
      fetchedAt = new Date(Date.parse(rawTs)).toISOString();
    }
  }

  const seen = new Set<string>();
  const rows: ParsedLeaderboardRow[] = [];

  for (let i = 0; i < list.length && rows.length < 60; i += 1) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const modelName = String(rec.model ?? rec.name ?? rec.model_name ?? "").trim();
    if (!modelName) continue;
    const modelKey = normalizeModelMatchKey(modelName) || modelName.toLowerCase();
    if (seen.has(modelKey)) continue;
    seen.add(modelKey);

    const scoreVal = toFiniteNumber(rec.score ?? rec.elo_rating ?? rec.elo ?? rec.rating);
    const normalizedScore =
      scoreVal === null
        ? null
        : scoreVal > 0 && scoreVal <= 1
          ? Math.round(scoreVal * 1000) / 10
          : Math.round(scoreVal * 10) / 10;
    const ciVal = parseCiValue(rec.ci ?? rec.ci_95 ?? rec.ci95 ?? rec.confidence_interval);
    const votesVal = toFiniteNumber(rec.votes);
    const rawLicense = String(rec.license ?? "").trim().toLowerCase();
    const license = rawLicense.includes("open") || rawLicense.includes("apache") || rawLicense.includes("mit")
      ? "open"
      : rawLicense
        ? "proprietary"
        : "";

    rows.push({
      modelKey,
      modelName: modelName.slice(0, 120),
      vendor: inferVendorName(String(rec.vendor ?? rec.creator ?? rec.organization ?? rec.provider ?? ""), modelName),
      license,
      rank: rows.length + 1,
      score: normalizedScore,
      ci: ciVal,
      votes: votesVal !== null && votesVal >= 0 ? Math.round(votesVal) : null,
      sourceName,
      fetchedAt,
    });
  }

  return rows;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtmlTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, " "));
}

function normalizeLicenseLabel(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return "";
  if (/open|apache|\bmit\b|bsd|gpl|llama|cc-by|qwen|deepseek|kimi/i.test(lower) && !/proprietary|closed/i.test(lower)) {
    return "open";
  }
  return /proprietary|closed/i.test(lower) ? "proprietary" : "";
}

export function openLmSourceDate(html: string): string | null {
  const tag = html.match(/<meta\b[^>]*\bproperty=["']article:modified_time["'][^>]*>/i)?.[0];
  const value = tag?.match(/\bcontent=["']([^"']+)["']/i)?.[1];
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

/**
 * Parses the live Chatbot Arena unified leaderboard HTML table from https://openlm.ai/chatbot-arena/
 * into all 3 categories (text, code, vision) from a single HTTP fetch.
 */
export function parseOpenLmArenaHtml(
  html: string,
  fallbackFetchedAt = new Date().toISOString(),
): Record<LeaderboardCategory, ParsedLeaderboardRow[]> {
  const result: Record<LeaderboardCategory, ParsedLeaderboardRow[]> = {
    text: [],
    code: [],
    vision: [],
  };

  const tables = html.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  const targetTable = tables.find((tbl) => /arena|elo/i.test(tbl) && /model/i.test(tbl));
  if (!targetTable) return result;

  const rowMatches = [...targetTable.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  if (rowMatches.length < 2) return result;

  const headerCells = [...rowMatches[0][1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) =>
    stripHtmlTags(m[1]).toLowerCase(),
  );
  // Missing columns must not silently use a neighbouring metric.
  const findCol = (pattern: RegExp) => headerCells.findIndex((h) => pattern.test(h));
  const modelCol = findCol(/\bmodel\b/);
  const textCol = findCol(/^(arena|overall|text|elo)/);
  const codeCol = findCol(/coding|code/);
  const visionCol = findCol(/vision|multimodal/);
  const orgCol = findCol(/organization|creator|vendor|org/);
  const licenseCol = findCol(/license/);
  if (modelCol < 0) return result;

  interface RawOpenLmItem {
    modelName: string;
    modelKey: string;
    vendor: string;
    license: string;
    textScore: number | null;
    codeScore: number | null;
    visionScore: number | null;
  }

  const parsedItems: RawOpenLmItem[] = [];
  for (let i = 1; i < rowMatches.length; i += 1) {
    const cells = [...rowMatches[i][1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripHtmlTags(m[1]));
    if (cells.length <= Math.max(modelCol, textCol)) continue;
    const modelName = (cells[modelCol] ?? "").replace(/\s*✅$/, "").trim();
    if (!modelName) continue;
    const modelKey = normalizeModelMatchKey(modelName) || modelName.toLowerCase();
    const textScore = toFiniteNumber(cells[textCol]);
    const codeScore = codeCol < cells.length ? toFiniteNumber(cells[codeCol]) : null;
    const visionScore = visionCol < cells.length ? toFiniteNumber(cells[visionCol]) : null;
    const rawOrg = cells[orgCol] ?? "";
    const rawLic = cells[licenseCol] ?? "";

    parsedItems.push({
      modelName: modelName.slice(0, 120),
      modelKey,
      vendor: inferVendorName(rawOrg, modelName),
      license: normalizeLicenseLabel(rawLic),
      textScore: textScore !== null && textScore >= 500 ? Math.round(textScore * 10) / 10 : null,
      codeScore: codeScore !== null && codeScore >= 500 ? Math.round(codeScore * 10) / 10 : null,
      visionScore: visionScore !== null && visionScore >= 500 ? Math.round(visionScore * 10) / 10 : null,
    });
  }

  const buildCategory = (
    pickScore: (item: RawOpenLmItem) => number | null,
  ): ParsedLeaderboardRow[] => {
    const scored = parsedItems
      .map((item) => ({ item, score: pickScore(item) }))
      .filter((entry): entry is { item: RawOpenLmItem; score: number } => entry.score !== null)
      .sort((a, b) => b.score - a.score);

    const seen = new Set<string>();
    const rows: ParsedLeaderboardRow[] = [];
    for (const { item, score } of scored) {
      if (seen.has(item.modelKey)) continue;
      seen.add(item.modelKey);
      rows.push({
        modelKey: item.modelKey,
        modelName: item.modelName,
        vendor: item.vendor,
        license: item.license,
        rank: rows.length + 1,
        score,
        ci: null,
        votes: null,
        sourceName: "Chatbot Arena (OpenLM)",
        fetchedAt: fallbackFetchedAt,
      });
      if (rows.length >= 60) break;
    }
    return rows;
  };

  result.text = buildCategory((item) => item.textScore);
  result.code = buildCategory((item) => item.codeScore);
  result.vision = buildCategory((item) => item.visionScore);
  return result;
}

/**
 * Parses Artificial Analysis live SSR RSC payload from https://artificialanalysis.ai/leaderboards/models
 * into Intelligence Index (text) and FrontierCode-AA 2.0 (code) leaderboards.
 */
export function parseArtificialAnalysisHtml(
  html: string,
  fallbackFetchedAt = new Date().toISOString(),
): { text: ParsedLeaderboardRow[]; code: ParsedLeaderboardRow[] } {
  const decoded = decodeNextRscPayload(html);
  if (!decoded) return { text: [], code: [] };

  interface RawAaModel {
    name: string;
    dedupKey: string;
    vendor: string;
    license: string;
    intel: number | null;
    codeScore: number | null;
  }

  const items: RawAaModel[] = [];
  const itemRe = /"release":\{"slug":"([^"]+)","name":"([^"]+)"\}[\s\S]{0,1800}?"intelligenceIndex":(null|[\d.]+)[\s\S]{0,1200}?\}/g;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(decoded)) !== null) {
    const chunk = match[0];
    const releaseName = match[2].trim();
    const shortName = (chunk.match(/"shortName":"([^"]+)"/) ?? [])[1]?.trim() || releaseName;
    const creator = (chunk.match(/"modelCreatorName":"([^"]+)"/) ?? [])[1]?.trim() || "";
    const openWeights = (chunk.match(/"isOpenWeights":(true|false)/) ?? [])[1];
    const intel = match[3] === "null" ? null : toFiniteNumber(match[3]);
    const rawCode = toFiniteNumber((chunk.match(/"frontiercode-2-0":([\d.]+)/) ?? [])[1]);
    const codeScore =
      rawCode === null
        ? null
        : rawCode > 0 && rawCode <= 1
          ? Math.round(rawCode * 1000) / 10
          : Math.round(rawCode * 10) / 10;

    const dedupKey = normalizeModelMatchKey(releaseName) || normalizeModelMatchKey(shortName) || shortName.toLowerCase();
    items.push({
      name: shortName.slice(0, 120),
      dedupKey,
      vendor: inferVendorName(creator, shortName),
      license: openWeights === "true" ? "open" : openWeights === "false" ? "proprietary" : "",
      intel: intel !== null && intel > 0 ? Math.round(intel * 10) / 10 : null,
      codeScore,
    });
    if (items.length >= 400) break;
  }

  const rankBy = (pick: (m: RawAaModel) => number | null, sourceName: string): ParsedLeaderboardRow[] => {
    const sorted = items
      .map((item) => ({ item, score: pick(item) }))
      .filter((entry): entry is { item: RawAaModel; score: number } => entry.score !== null)
      .sort((a, b) => b.score - a.score);

    const seen = new Set<string>();
    const rows: ParsedLeaderboardRow[] = [];
    for (const { item, score } of sorted) {
      if (seen.has(item.dedupKey)) continue;
      seen.add(item.dedupKey);
      rows.push({
        modelKey: item.dedupKey,
        modelName: item.name,
        vendor: item.vendor,
        license: item.license,
        rank: rows.length + 1,
        score,
        ci: null,
        votes: null,
        sourceName,
        fetchedAt: fallbackFetchedAt,
      });
      if (rows.length >= 60) break;
    }
    return rows;
  };

  return {
    text: rankBy((m) => m.intel, "Artificial Analysis (官方)"),
    code: rankBy((m) => m.codeScore, "FrontierCode-AA 2.0"),
  };
}

function parsePerMillionPrice(raw: unknown): number | null {
  const perToken = toFiniteNumber(raw);
  if (perToken === null || perToken < 0) return null;
  const perM = perToken * 1_000_000;
  if (!Number.isFinite(perM) || perM > 10_000) return null;
  return Number(perM.toPrecision(8));
}

function formatModalities(arch: Record<string, unknown> | null): string {
  const tags = new Set<string>();
  const inputs = Array.isArray(arch?.input_modalities) ? arch.input_modalities : [];
  for (const mod of inputs) {
    const s = String(mod).toLowerCase();
    if (s === "text") tags.add("文本");
    else if (s === "image") tags.add("识图");
    else if (s === "audio") tags.add("音频");
    else if (s === "video") tags.add("视频");
    else if (s === "file") tags.add("文档");
  }
  if (!tags.size && typeof arch?.modality === "string") {
    const m = arch.modality.toLowerCase();
    if (m.includes("text")) tags.add("文本");
    if (m.includes("image")) tags.add("识图");
    if (m.includes("audio")) tags.add("音频");
  }
  return [...tags].join(" / ") || "文本";
}

export function parseOpenRouterModelsJson(raw: unknown): ParsedModelRelease[] {
  if (!raw || typeof raw !== "object") return [];
  const data = (raw as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  const out: ParsedModelRelease[] = [];
  const seen = new Set<string>();

  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const modelId = String(rec.id ?? "").trim();
    if (!modelId || !modelId.includes("/") || seen.has(modelId)) continue;
    if (modelId.startsWith("openrouter/") || /:(nitro|floor|extended|online)$/i.test(modelId)) continue;

    const createdSec = toFiniteNumber(rec.created);
    if (!createdSec || createdSec < 1_600_000_000) continue;
    const releasedMs = createdSec > 1e12 ? createdSec : createdSec * 1000;
    if (releasedMs < 1_600_000_000_000 || releasedMs > 8.64e15) continue;
    const releasedAt = new Date(releasedMs).toISOString();

    const rawName = String(rec.name ?? modelId).trim();
    const cleanedName = rawName.includes(": ") ? rawName.split(": ").slice(1).join(": ").trim() : rawName;
    const pricing = rec.pricing && typeof rec.pricing === "object" ? (rec.pricing as Record<string, unknown>) : null;
    const arch = rec.architecture && typeof rec.architecture === "object" ? (rec.architecture as Record<string, unknown>) : null;
    const ctx = toFiniteNumber(rec.context_length);
    const benchmarks = rec.benchmarks as { artificial_analysis?: { intelligence_index?: unknown } } | null;
    const intelligence = toFiniteNumber(benchmarks?.artificial_analysis?.intelligence_index);

    seen.add(modelId);
    out.push({
      modelId: modelId.slice(0, 140),
      canonicalSlug: typeof rec.canonical_slug === "string" ? rec.canonical_slug.trim().slice(0, 200) : "",
      intelligence: intelligence !== null && intelligence > 0 && intelligence <= 100 ? intelligence : null,
      name: (cleanedName || modelId).slice(0, 120),
      vendor: inferVendorName(rawName.includes(": ") ? rawName.split(": ")[0] : "", modelId),
      releasedAt,
      contextLength: ctx && ctx > 0 ? Math.round(ctx) : null,
      promptPricePerM: parsePerMillionPrice(pricing?.prompt),
      completionPricePerM: parsePerMillionPrice(pricing?.completion),
      modalities: formatModalities(arch),
      description: String(rec.description ?? "").replace(/\s+/g, " ").trim().slice(0, 220),
      sourceUrl: `https://openrouter.ai/${modelId}`,
    });
  }

  return out.sort((a, b) => Date.parse(b.releasedAt) - Date.parse(a.releasedAt) || a.modelId.localeCompare(b.modelId));
}

export function routerIntelligenceBoard(models: ParsedModelRelease[], fetchedAt: string): ParsedLeaderboardRow[] {
  const rows: ParsedLeaderboardRow[] = [];
  const seen = new Set<string>();
  const sorted = models.filter((model) => model.intelligence !== null).sort((a, b) =>
    Number(b.intelligence) - Number(a.intelligence) || a.modelId.localeCompare(b.modelId));
  for (const model of sorted) {
    const modelKey = normalizeModelMatchKey(model.modelId);
    if (!modelKey || seen.has(modelKey)) continue;
    seen.add(modelKey);
    rows.push({ modelKey, modelName: model.name.replace(/\s*\((batch|tee|free)\)$/i, ""), vendor: model.vendor,
      license: "", rank: rows.length + 1, score: model.intelligence, ci: null, votes: null,
      sourceName: "Artificial Analysis (OpenRouter)", fetchedAt });
    if (rows.length === 60) break;
  }
  return rows;
}

interface PlanMatcher {
  slug: string;
  service: string;
  planName: string;
  category: PricingCategory;
  pattern: RegExp;
}

const PLAN_MATCHERS: readonly PlanMatcher[] = [
  { slug: "chatgpt_pro", service: "ChatGPT", planName: "Pro 旗舰版", category: "chat", pattern: /chatgpt\s*pro|gpt[\s-]*pro/i },
  { slug: "chatgpt_team", service: "ChatGPT", planName: "Team / Business 席位", category: "chat", pattern: /chatgpt\s*(team|business)|gpt[\s-]*team/i },
  { slug: "chatgpt_plus", service: "ChatGPT", planName: "Plus 个人版", category: "chat", pattern: /chatgpt\s*(plus|会员|成品|代充|独享|共享)|openai\s*plus/i },
  { slug: "claude_max", service: "Claude", planName: "Max 5x / 20x 档", category: "coding", pattern: /claude\s*max/i },
  { slug: "claude_pro", service: "Claude", planName: "Pro 个人版", category: "coding", pattern: /claude\s*(pro|code|会员|成品|代充)/i },
  { slug: "gemini_ultra", service: "Gemini", planName: "Google AI Ultra", category: "multimodal", pattern: /gemini\s*ultra|google\s*ai\s*ultra/i },
  { slug: "gemini_pro", service: "Gemini", planName: "Google AI Pro（含 2TB 云盘）", category: "multimodal", pattern: /gemini\s*(pro|advanced|one|会员|代充|车位|成品)|google\s*(one|ai\s*pro)/i },
  { slug: "cursor_pro", service: "Cursor", planName: "Pro 个人版", category: "coding", pattern: /cursor\s*(pro|会员|账号|代充|独享)/i },
  { slug: "windsurf_pro", service: "Windsurf", planName: "Pro 个人版", category: "coding", pattern: /windsurf/i },
  { slug: "github_copilot_pro", service: "GitHub Copilot", planName: "Pro 个人版", category: "coding", pattern: /copilot/i },
  { slug: "grok_super", service: "Grok", planName: "SuperGrok / X Premium+", category: "chat", pattern: /super\s*grok|grok/i },
  { slug: "perplexity_pro", service: "Perplexity", planName: "Pro 会员", category: "search", pattern: /perplexity/i },
  { slug: "glm_coding_plan", service: "智谱 GLM", planName: "GLM Coding Plan（包月套餐）", category: "coding", pattern: /glm\s*coding|智谱/i },
  { slug: "trae_pro", service: "TRAE", planName: "个人版 / Pro", category: "coding", pattern: /\btrae\b/i },
];

const baselineBySlug = new Map(OFFICIAL_SUBSCRIPTION_BASELINE.map((item) => [item.slug, item]));

function matchPlan(text: string): PlanMatcher | null {
  for (const matcher of PLAN_MATCHERS) {
    if (matcher.pattern.test(text)) return matcher;
  }
  return null;
}

function safeHttpLink(raw: unknown, fallback: string): string {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    const u = new URL(raw.trim(), PRICEAI_HOME_URL);
    if (u.protocol === "http:" || u.protocol === "https:") return u.toString();
  } catch {
    // Ignore invalid links.
  }
  return fallback;
}

function extractCnyPrice(rec: Record<string, unknown>): number | null {
  const directKeys = ["price_cny", "priceCny", "lowest_price_cny", "min_price_cny", "cny_price", "cnyPrice"];
  for (const key of directKeys) {
    const num = toFiniteNumber(rec[key]);
    if (num !== null && num >= 1 && num <= 20_000) return Math.round(num * 100) / 100;
  }
  const currency = String(rec.currency ?? "").toUpperCase();
  const genericKeys = ["min_price", "minPrice", "lowest_price", "lowestPrice", "price", "sale_price"];
  for (const key of genericKeys) {
    const num = toFiniteNumber(rec[key]);
    if (num !== null && num >= 1 && num <= 20_000) {
      if (!currency || currency === "CNY" || currency === "RMB" || currency === "¥") {
        return Math.round(num * 100) / 100;
      }
      if (currency === "USD") {
        return Math.round(num * 7.2 * 100) / 100;
      }
    }
  }
  return null;
}

function collectOfferObjects(node: unknown, out: Map<string, ParsedPriceAiOffer>, fallbackUrl: string, depth = 0): void {
  if (!node || depth > 8) return;
  if (Array.isArray(node)) {
    for (const child of node.slice(0, 500)) {
      collectOfferObjects(child, out, fallbackUrl, depth + 1);
    }
    return;
  }
  if (typeof node !== "object") return;
  const rec = node as Record<string, unknown>;

  const titleCandidate = [rec.title, rec.name, rec.product_name, rec.productName, rec.service, rec.plan, rec.plan_name, rec.normalized_model]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ");

  if (titleCandidate) {
    const matched = matchPlan(titleCandidate);
    const cny = extractCnyPrice(rec);
    const stockRaw = String(rec.stock_status ?? rec.stockStatus ?? rec.status ?? "").toLowerCase();
    const outOfStock = stockRaw === "out_of_stock" || stockRaw === "sold_out" || rec.in_stock === false || rec.stock === 0;
    if (matched && cny !== null && !outOfStock) {
      const existing = out.get(matched.slug);
      if (!existing || existing.channelLowCny === null || cny < existing.channelLowCny) {
        const shop = String(rec.shop_name ?? rec.shopName ?? rec.channel ?? rec.vendor ?? "").trim();
        const delivery = String(rec.delivery_type ?? rec.deliveryType ?? rec.type ?? "").trim();
        const noteParts = [
          `PriceAI 有货参考底价 ¥${cny}`,
          delivery ? `形态：${delivery.slice(0, 24)}` : "",
          shop ? `来源：${shop.slice(0, 28)}` : "",
        ].filter(Boolean);
        const baseline = baselineBySlug.get(matched.slug);
        out.set(matched.slug, {
          slug: matched.slug,
          service: baseline?.service ?? matched.service,
          planName: baseline?.planName ?? matched.planName,
          category: baseline?.category ?? matched.category,
          officialPriceUsd: baseline?.officialPriceUsd ?? null,
          officialPriceCny: baseline?.officialPriceCny ?? null,
          channelLowCny: cny,
          channelNote: noteParts.join(" · "),
          stockStatus: "有货",
          sourceName: "PriceAI 实时同步",
          sourceUrl: safeHttpLink(rec.source_url ?? rec.sourceUrl ?? rec.url ?? rec.buy_url, fallbackUrl),
        });
      }
    }
  }

  for (const value of Object.values(rec)) {
    if (value && typeof value === "object") {
      collectOfferObjects(value, out, fallbackUrl, depth + 1);
    }
  }
}

const PRICEAI_SLUG_PRIORITY_MAP: Record<string, { targetSlug: string; priority: number }> = {
  "chatgpt-plus-recharge": { targetSlug: "chatgpt_plus", priority: 10 },
  "chatgpt-plus": { targetSlug: "chatgpt_plus", priority: 5 },
  "chatgpt-team-business": { targetSlug: "chatgpt_team", priority: 10 },
  "chatgpt-pro-20x": { targetSlug: "chatgpt_pro", priority: 10 },
  "chatgpt-pro-5x": { targetSlug: "chatgpt_pro", priority: 6 },
  "claude-pro-month": { targetSlug: "claude_pro", priority: 10 },
  "claude-pro-month-account": { targetSlug: "claude_pro", priority: 6 },
  "claude-max-5x": { targetSlug: "claude_max", priority: 10 },
  "claude-max-20x": { targetSlug: "claude_max", priority: 8 },
  "gemini-pro-year": { targetSlug: "gemini_pro", priority: 8 },
  "gemini-pro": { targetSlug: "gemini_pro", priority: 10 },
  "gemini-plus": { targetSlug: "gemini_pro", priority: 5 },
  "gemini-ultra": { targetSlug: "gemini_ultra", priority: 10 },
  "cursor-pro": { targetSlug: "cursor_pro", priority: 10 },
  "windsurf-pro": { targetSlug: "windsurf_pro", priority: 10 },
  "github-copilot": { targetSlug: "github_copilot_pro", priority: 10 },
  "supergrok": { targetSlug: "grok_super", priority: 10 },
  "grok-super": { targetSlug: "grok_super", priority: 10 },
  "perplexity-pro": { targetSlug: "perplexity_pro", priority: 10 },
};

function decodeNextRscPayload(html: string): string {
  const rscRegex = /self\.__next_f\.push\(\[\d+\s*,\s*"((?:\\.|[^"\\])*)"\]\)/g;
  let match: RegExpExecArray | null;
  let combinedRsc = "";
  while ((match = rscRegex.exec(html)) !== null) {
    try {
      const decoded = JSON.parse(`"${match[1]}"`) as string;
      combinedRsc += `${decoded}\n`;
    } catch {
      // Ignore malformed chunk.
    }
    if (combinedRsc.length > 2_000_000) break;
  }
  return combinedRsc;
}

function parsePriceAiChannelsRsc(decodedRsc: string, offers: Map<string, ParsedPriceAiOffer>): void {
  // PriceAI `/channels` embeds catalog items as compact JSON objects with id, slug, displayName, lowestPrice, warrantyLowestPrice, inStockCount.
  const bestPriority = new Map<string, number>();
  const itemRe = /\{"id":"[^"]+","slug":"([^"]+)"[\s\S]{0,1600}?"inStockCount":(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(decodedRsc)) !== null) {
    const chunk = m[0];
    const rawSlug = m[1].replace(/\s+/g, "").toLowerCase();
    const inStockCount = Number(m[2]);
    if (!Number.isFinite(inStockCount) || inStockCount <= 0) continue;

    const displayName = (chunk.match(/"displayName":"([^"]+)"/) ?? [])[1] ?? "";
    const platform = (chunk.match(/"platform":"([^"]+)"/) ?? [])[1] ?? "";
    const spec = (chunk.match(/"spec":"([^"]+)"/) ?? [])[1] ?? "";
    const lowestRaw = (chunk.match(/"lowestPrice":([\d.]+)/) ?? [])[1];
    const warrantyRaw = (chunk.match(/"warrantyLowestPrice":([\d.]+)/) ?? [])[1];
    const lowestPrice = lowestRaw ? Number(lowestRaw) : null;
    const warrantyPrice = warrantyRaw ? Number(warrantyRaw) : null;

    // Prefer warranty price when available and sensible, else lowestPrice; skip zero-cost free-account listings.
    const chosenPrice =
      warrantyPrice && Number.isFinite(warrantyPrice) && warrantyPrice >= 1 && warrantyPrice <= 20_000
        ? Math.round(warrantyPrice * 100) / 100
        : lowestPrice && Number.isFinite(lowestPrice) && lowestPrice >= 1 && lowestPrice <= 20_000
          ? Math.round(lowestPrice * 100) / 100
          : null;
    if (chosenPrice === null) continue;

    let targetSlug = "";
    let priority = 0;
    const mapped = PRICEAI_SLUG_PRIORITY_MAP[rawSlug];
    if (mapped) {
      targetSlug = mapped.targetSlug;
      priority = mapped.priority;
    } else {
      const matched = matchPlan(`${platform} ${displayName} ${rawSlug}`);
      if (!matched) continue;
      // Avoid mapping KYC / accessories / free accounts onto core paid subscriptions.
      if (/kyc|普号|周边|服务|接码|邮箱/i.test(`${displayName} ${rawSlug}`)) continue;
      targetSlug = matched.slug;
      priority = /代充|正价|官方/.test(`${displayName} ${spec}`) ? 9 : 4;
    }

    const prevPri = bestPriority.get(targetSlug) ?? -1;
    const existing = offers.get(targetSlug);
    if (priority < prevPri) continue;
    if (priority === prevPri && existing?.channelLowCny != null && chosenPrice >= existing.channelLowCny) continue;

    bestPriority.set(targetSlug, priority);
    const baseline = baselineBySlug.get(targetSlug);
    const matcher = PLAN_MATCHERS.find((p) => p.slug === targetSlug);
    const noteParts = [
      displayName ? `PriceAI「${displayName}」` : "PriceAI 实时渠道",
      warrantyPrice && lowestPrice && warrantyPrice > lowestPrice
        ? `质保底价 ¥${warrantyPrice}（全网最低 ¥${lowestPrice}）`
        : `有货底价 ¥${chosenPrice}`,
      `现货 ${inStockCount} 个报价`,
    ];
    offers.set(targetSlug, {
      slug: targetSlug,
      service: baseline?.service ?? matcher?.service ?? platform,
      planName: baseline?.planName ?? matcher?.planName ?? displayName,
      category: baseline?.category ?? matcher?.category ?? "chat",
      officialPriceUsd: baseline?.officialPriceUsd ?? null,
      officialPriceCny: baseline?.officialPriceCny ?? null,
      channelLowCny: chosenPrice,
      channelNote: noteParts.join(" · "),
      stockStatus: `有货 (${inStockCount})`,
      sourceName: "PriceAI 实时同步",
      sourceUrl: `${PRICEAI_HOME_URL}/channels`,
    });
  }
}

function tryExtractEmbeddedJsonFromHtml(html: string): { blobs: unknown[]; decodedRsc: string } {
  const blobs: unknown[] = [];

  // 1. Standard Next.js __NEXT_DATA__ script tag
  const nextDataMatch = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextDataMatch?.[1]) {
    try {
      blobs.push(JSON.parse(nextDataMatch[1]));
    } catch {
      // Ignore invalid JSON.
    }
  }

  // 2. Next.js App Router RSC payload chunks: self.__next_f.push([1,"..."])
  const combinedRsc = decodeNextRscPayload(html);

  // Extract JSON objects/arrays that look like product/price records inside decoded RSC text.
  if (combinedRsc) {
    const jsonCandidateRe = /\{[^{}]{10,800}?"(?:price_cny|priceCny|min_price|lowest_price|lowestPrice|price)"\s*:\s*[\d."]+[^}]{0,600}?\}/g;
    let jm: RegExpExecArray | null;
    while ((jm = jsonCandidateRe.exec(combinedRsc)) !== null) {
      try {
        blobs.push(JSON.parse(jm[0]));
      } catch {
        // Ignore partial chunk.
      }
      if (blobs.length >= 250) break;
    }
  }

  return { blobs, decodedRsc: combinedRsc };
}

export function parsePriceAiPayload(
  rawBody: string,
  contentType: string,
  sourceUrl = PRICEAI_HOME_URL,
): ParsedPriceAiOffer[] {
  const offers = new Map<string, ParsedPriceAiOffer>();
  const trimmed = rawBody.trim();
  if (!trimmed) return [];

  if (contentType.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      collectOfferObjects(parsed, offers, sourceUrl);
    } catch {
      // Fall through to HTML parsing if not pure JSON.
    }
  }

  if (offers.size === 0 && /<html|<script|<body|<div/i.test(trimmed)) {
    const { blobs, decodedRsc } = tryExtractEmbeddedJsonFromHtml(trimmed);
    if (decodedRsc) {
      parsePriceAiChannelsRsc(decodedRsc, offers);
    }
    if (offers.size === 0) {
      for (const blob of blobs) {
        collectOfferObjects(blob, offers, sourceUrl);
      }
    }
  }

  // Gentle text fallback if HTML rendered plain cards like "ChatGPT Plus ... ¥39.9"
  if (offers.size === 0 && /¥|￥/.test(trimmed)) {
    const stripped = trimmed
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
    for (const matcher of PLAN_MATCHERS) {
      const idx = stripped.search(matcher.pattern);
      if (idx === -1) continue;
      const snippet = stripped.slice(idx, idx + 180);
      const priceMatch = snippet.match(/[¥￥]\s*(\d+(?:\.\d{1,2})?)/);
      if (!priceMatch) continue;
      const cny = Number(priceMatch[1]);
      if (!Number.isFinite(cny) || cny < 1 || cny > 20_000) continue;
      const baseline = baselineBySlug.get(matcher.slug);
      offers.set(matcher.slug, {
        slug: matcher.slug,
        service: baseline?.service ?? matcher.service,
        planName: baseline?.planName ?? matcher.planName,
        category: baseline?.category ?? matcher.category,
        officialPriceUsd: baseline?.officialPriceUsd ?? null,
        officialPriceCny: baseline?.officialPriceCny ?? null,
        channelLowCny: cny,
        channelNote: `PriceAI 页面抓取参考价 ¥${cny}`,
        stockStatus: "有货",
        sourceName: "PriceAI 实时同步",
        sourceUrl,
      });
    }
  }

  return [...offers.values()];
}
