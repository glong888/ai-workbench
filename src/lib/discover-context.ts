import { getDb, hasWorkspaceDb } from "@/db/client";
import { readAiRadarPayload } from "@/db/ai-radar";
import { readUserCodexAnalyticsMeta } from "@/db/codex-usage";
import { readUserDshAnalyticsMeta } from "@/db/dsh-usage";
import {
  getIdentityDb,
  listWorkspaceUsers,
  readCodexConnectors,
  readDshConnectors,
  readWorkbuddyConnectors,
} from "@/db/identity";
import { listNewsItems } from "@/db/news";
import { listAccounts, listSubscriptions } from "@/db/repositories";
import { readUserWorkbuddyAnalyticsMeta } from "@/db/workbuddy-usage";
import { codexConnectorEnabled } from "@/lib/codex-connector";
import { dshConnectorEnabled } from "@/lib/dsh-connector";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";
import { workbuddyConnectorEnabled } from "@/lib/workbuddy-connector";
import { inWorkspace } from "@/lib/workspace";
import { sanitizeExternalHref } from "@/lib/ai-catalog";
import type { BoardStatus, LeaderboardCategory } from "@/lib/ai-radar";

export interface OwnedStackSummary {
  ownedToolIds: string[];
  ownedLabels: string[];
  hasRelayAccount: boolean;
}

export interface CompactLeaderboardItem {
  rank: number;
  modelName: string;
  vendor: string;
  license: string;
  score: number | null;
}

export interface TeamHotModelItem {
  model: string;
  userCount: number;
  requests: number;
}

export interface CompactPriceItem {
  service: string;
  planName: string;
  officialCny: number | null;
  officialUsd: number | null;
  channelLowCny: number | null;
  networkHint: string;
}

export interface DiscoverLatestDigest {
  issueTitle: string;
  publishedAt: string;
  entryCount: number;
  highlights: string[];
  sourceUrl: string | null;
}

export interface SharedDiscoverPulse {
  today: string;
  radarTopKey: string;
  leaderboards: Record<LeaderboardCategory, CompactLeaderboardItem[]>;
  boardStatus?: Record<LeaderboardCategory, BoardStatus>;
  recentModels?: Array<{ name: string; vendor: string; releasedAt: string; modelId: string }>;
  modelsCheckedAt?: string | null;
  modelsError?: string;
  latestRelease: { name: string; vendor: string; releasedAt: string } | null;
  prices: CompactPriceItem[];
  teamHotModels: TeamHotModelItem[];
  latestDigest: DiscoverLatestDigest | null;
}

export interface DiscoverLiveContext {
  pulse: SharedDiscoverPulse;
  ownedStack: OwnedStackSummary;
}

const SUBSCRIPTION_VENDOR_MATCHERS: ReadonlyArray<{
  pattern: RegExp;
  toolIds: readonly string[];
  label: string;
}> = [
  { pattern: /\b(?:chatgpt|openai)\b/i, toolIds: ["chatgpt"], label: "ChatGPT 订阅" },
  { pattern: /\bcodex\b/i, toolIds: ["codex_cli", "chatgpt"], label: "Codex 订阅" },
  { pattern: /\bclaude\b|anthropic/i, toolIds: ["claude"], label: "Claude 订阅" },
  { pattern: /\bgemini\b|google\s*(?:ai|one)/i, toolIds: ["gemini"], label: "Google AI / Gemini 订阅" },
  { pattern: /\bcursor\b/i, toolIds: ["cursor"], label: "Cursor 订阅" },
  { pattern: /\bwindsurf\b/i, toolIds: ["windsurf"], label: "Windsurf 订阅" },
  { pattern: /\bcopilot\b/i, toolIds: ["github_copilot"], label: "GitHub Copilot 订阅" },
  { pattern: /\bperplexity\b/i, toolIds: ["perplexity"], label: "Perplexity 订阅" },
  { pattern: /\bmidjourney\b/i, toolIds: ["midjourney"], label: "Midjourney 订阅" },
  { pattern: /\btrae\b/i, toolIds: ["trae"], label: "TRAE 订阅" },
  { pattern: /\bgrok\b/i, toolIds: ["grok"], label: "Grok 订阅" },
  { pattern: /\bglm\b|智谱/i, toolIds: ["glm_coding"], label: "智谱 GLM 订阅" },
  { pattern: /\bdeepseek\b/i, toolIds: ["deepseek"], label: "DeepSeek 账户" },
  { pattern: /\bkimi\b|月之暗面/i, toolIds: ["kimi"], label: "Kimi 订阅" },
  { pattern: /即梦|jimeng/i, toolIds: ["jimeng"], label: "即梦 AI 会员" },
  { pattern: /可灵|keling|kling/i, toolIds: ["keling"], label: "可灵 AI 会员" },
];

function hasActiveSyncedSharedGeminiPool(userId: number): boolean {
  try {
    const row = getIdentityDb()
      .prepare(
        `SELECT 1 FROM shared_quota_members m
         JOIN shared_quota_pools p ON p.id = m.pool_id
         JOIN users u ON u.id = m.user_id
         WHERE m.user_id = ?
           AND p.archived_at IS NULL
           AND u.disabled_at IS NULL
           AND (
             m.last_synced_at IS NOT NULL
             OR EXISTS (
               SELECT 1 FROM shared_quota_buckets b
               WHERE b.pool_id = m.pool_id AND b.user_id = m.user_id
               LIMIT 1
             )
           )
         LIMIT 1`,
      )
      .get(userId);
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * Extracts strictly anonymized vendor tool IDs & standard labels already connected in the
 * user's workbench. Never emits account names, relay URLs, balances, credentials, or raw
 * custom subscription titles.
 */
export function detectUserOwnedStack(userId: number): OwnedStackSummary {
  const toolIds = new Set<string>();
  const labels = new Set<string>();
  let hasRelayAccount = false;

  try {
    const accounts = listAccounts().filter((acc) => !acc.archivedAt);
    for (const acc of accounts) {
      switch (acc.adapter) {
        case "glmcoding":
          toolIds.add("glm_coding");
          labels.add("智谱 GLM Coding Plan");
          break;
        case "deepseek":
          toolIds.add("deepseek");
          labels.add("DeepSeek 官方 API");
          break;
        case "codex":
          toolIds.add("codex_cli");
          toolIds.add("chatgpt");
          labels.add("Codex / ChatGPT 账户");
          break;
        case "opencodego":
          toolIds.add("opencode");
          labels.add("OpenCode 账户");
          break;
        case "sub2api":
        case "newapi":
        case "oneapi":
          hasRelayAccount = true;
          labels.add("按量中转站 API 账户");
          break;
        default:
          break;
      }
    }
  } catch {
    // Workspace DB may not exist yet for brand-new user.
  }

  try {
    const subs = listSubscriptions(false).filter((sub) => !sub.archivedAt);
    for (const sub of subs) {
      const name = String(sub.name ?? "");
      for (const matcher of SUBSCRIPTION_VENDOR_MATCHERS) {
        if (matcher.pattern.test(name)) {
          for (const id of matcher.toolIds) toolIds.add(id);
          labels.add(matcher.label);
        }
      }
    }
  } catch {
    // Ignore missing workspace DB.
  }

  try {
    if (hasActiveSyncedSharedGeminiPool(userId)) {
      toolIds.add("gemini");
      toolIds.add("antigravity");
      labels.add("Gemini / Antigravity 共享额度");
    }
  } catch {
    // Ignore identity lookup issues.
  }

  try {
    if (codexConnectorEnabled()) {
      const hasReport = readCodexConnectors(userId).some((c) => c.mode === "local" && Boolean(c.report));
      if (hasReport || readUserCodexAnalyticsMeta(userId).hasData) {
        toolIds.add("codex_cli");
        toolIds.add("chatgpt");
        labels.add("Codex 本机额度同步");
      }
    }
  } catch {
    // Ignore connector lookup issues.
  }

  try {
    if (workbuddyConnectorEnabled()) {
      const hasReport = readWorkbuddyConnectors(userId).some((c) => c.mode === "local" && Boolean(c.report));
      if (hasReport || readUserWorkbuddyAnalyticsMeta(userId).hasData) {
        toolIds.add("workbuddy");
        labels.add("WorkBuddy 本机同步");
      }
    }
  } catch {
    // Ignore connector lookup issues.
  }

  try {
    if (dshConnectorEnabled()) {
      const hasReport = readDshConnectors(userId).some((c) => c.mode === "local" && Boolean(c.report));
      if (hasReport || readUserDshAnalyticsMeta(userId).hasData) {
        toolIds.add("dsh");
        toolIds.add("deepseek");
        labels.add("DeepSeek Harness 本机同步");
      }
    }
  } catch {
    // Ignore connector lookup issues.
  }

  return {
    ownedToolIds: [...toolIds].sort(),
    ownedLabels: [...labels],
    hasRelayAccount,
  };
}

function shiftDateDays(ymd: string, deltaDays: number): string {
  const ms = Date.parse(`${ymd}T12:00:00Z`);
  if (!Number.isFinite(ms)) return ymd;
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Lightweight 30-day team popular model aggregation without loading user avatars/profiles
 * or double-window previous-period ranges.
 */
function readLightweightTeamHotModels(today: string): TeamHotModelItem[] {
  const start = shiftDateDays(today, -29);
  const byModel = new Map<string, { display: string; users: Set<number>; requests: number }>();

  const add = (rawModel: string, userId: number, requests: number) => {
    const clean = rawModel.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    const cur = byModel.get(key) ?? { display: clean, users: new Set<number>(), requests: 0 };
    cur.users.add(userId);
    cur.requests += Math.max(0, Number(requests) || 0);
    byModel.set(key, cur);
  };

  try {
    for (const { id } of listWorkspaceUsers()) {
      inWorkspace(id, () => {
        if (!hasWorkspaceDb()) return;
        const rows = getDb()
          .prepare(
            `SELECT model, SUM(requests) AS requests
             FROM usage_daily_model
             WHERE usage_date BETWEEN ? AND ?
             GROUP BY model`,
          )
          .all(start, today) as Array<{ model: string; requests: number | null }>;
        for (const row of rows) add(String(row.model), id, Number(row.requests ?? 0));
      });
    }
  } catch {
    // Best-effort aggregation.
  }

  try {
    const db = getIdentityDb();
    const dailyTables = ["codex_usage_daily", "workbuddy_usage_daily", "dsh_usage_daily"] as const;
    for (const table of dailyTables) {
      const rows = db
        .prepare(
          `SELECT t.user_id, t.model, SUM(t.requests) AS requests
           FROM ${table} t
           JOIN users u ON u.id = t.user_id
           WHERE u.disabled_at IS NULL AND t.usage_date BETWEEN ? AND ?
           GROUP BY t.user_id, t.model`,
        )
        .all(start, today) as Array<{ user_id: number; model: string; requests: number | null }>;
      for (const row of rows) add(String(row.model), Number(row.user_id), Number(row.requests ?? 0));
    }

    const startMs = Date.parse(`${start}T00:00:00+08:00`);
    const endMs = Date.parse(`${today}T00:00:00+08:00`) + 86_400_000;
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      const geminiRows = db
        .prepare(
          `SELECT user_id, model, SUM(requests) AS requests
           FROM (
             SELECT b.user_id, b.model, MAX(b.requests) AS requests
             FROM shared_quota_buckets b
             JOIN shared_quota_pools p ON p.id = b.pool_id
             JOIN users u ON u.id = b.user_id
             WHERE p.archived_at IS NULL AND u.disabled_at IS NULL
               AND b.model_pool = 'gemini'
               AND b.bucket_start_ms >= ? AND b.bucket_start_ms < ?
             GROUP BY b.user_id, b.device_id, b.bucket_start_ms, b.model
           )
           GROUP BY user_id, model`,
        )
        .all(startMs, endMs) as Array<{ user_id: number; model: string; requests: number | null }>;
      for (const row of geminiRows) add(String(row.model), Number(row.user_id), Number(row.requests ?? 0));
    }
  } catch {
    // Best-effort aggregation.
  }

  return [...byModel.values()]
    .map((entry) => ({
      model: entry.display,
      userCount: entry.users.size,
      requests: entry.requests,
    }))
    .filter((entry) => entry.requests > 0)
    .sort((a, b) => b.userCount - a.userCount || b.requests - a.requests || a.model.localeCompare(b.model))
    .slice(0, 6);
}

const PULSE_TTL_MS = 120_000;
let pulseCache: {
  dataDir: string;
  today: string;
  at: number;
  data: SharedDiscoverPulse;
} | null = null;

export function invalidateDiscoverPulseCache(): void {
  pulseCache = null;
}

export function readSharedDiscoverPulse(nowMs = Date.now()): SharedDiscoverPulse {
  const dataDir = process.env.AIW_DATA_DIR || "";
  const today = dateInTimezone(new Date(nowMs), ANALYTICS_TIMEZONE);
  if (
    pulseCache &&
    pulseCache.dataDir === dataDir &&
    pulseCache.today === today &&
    nowMs - pulseCache.at < PULSE_TTL_MS
  ) {
    return pulseCache.data;
  }

  const radar = readAiRadarPayload(new Date(nowMs).toISOString());
  const pickBoard = (cat: LeaderboardCategory): CompactLeaderboardItem[] =>
    (radar.leaderboards[cat] ?? []).slice(0, 5).map((row) => ({
      rank: row.rank,
      modelName: row.modelName,
      vendor: row.vendor,
      license: row.license,
      score: row.score,
    }));

  const leaderboards: Record<LeaderboardCategory, CompactLeaderboardItem[]> = {
    text: pickBoard("text"),
    code: pickBoard("code"),
    vision: pickBoard("vision"),
  };

  const radarTopKey = [
    ...Object.values(radar.defaults).map(board => `${board.provider}:${board.changedAt ?? ""}`),
    ...Object.values(leaderboards).map(rows => rows[0]?.modelName ?? ""),
  ].join("|");

  const firstRelease = radar.releases[0] ?? null;
  const latestRelease = firstRelease
    ? {
        name: firstRelease.name,
        vendor: firstRelease.vendor,
        releasedAt: firstRelease.releasedAt,
      }
    : null;

  const prices: CompactPriceItem[] = radar.prices.slice(0, 12).map((p) => ({
    service: p.service,
    planName: p.planName,
    officialCny: p.officialPriceCny,
    officialUsd: p.officialPriceUsd,
    channelLowCny: p.channelLowCny,
    networkHint: p.networkHint,
  }));

  const teamHotModels = readLightweightTeamHotModels(today);

  let latestDigest: DiscoverLatestDigest | null = null;
  try {
    const newsItems = listNewsItems({ limit: 3 });
    const digestItem = newsItems.find((item) => item.digest && item.digest.entries.length > 0);
    if (digestItem?.digest) {
      latestDigest = {
        issueTitle: digestItem.digest.issueTitle || digestItem.titleZh || digestItem.title,
        publishedAt: digestItem.publishedAt,
        entryCount: digestItem.digest.entries.length,
        highlights: digestItem.digest.entries.slice(0, 2).map((e) => e.title),
        sourceUrl: sanitizeExternalHref(digestItem.url),
      };
    } else if (newsItems[0]) {
      latestDigest = {
        issueTitle: newsItems[0].titleZh || newsItems[0].title,
        publishedAt: newsItems[0].publishedAt,
        entryCount: newsItems.length,
        highlights: newsItems.slice(0, 2).map((n) => n.titleZh || n.title),
        sourceUrl: sanitizeExternalHref(newsItems[0].url),
      };
    }
  } catch {
    latestDigest = null;
  }

  const modelsStatus = radar.syncStatuses.find(s => s.sourceKey === "releases");
  const data: SharedDiscoverPulse = {
    today,
    radarTopKey,
    leaderboards,
    boardStatus: radar.defaults,
    recentModels: radar.releases.map(({ name, vendor, releasedAt, modelId }) => ({ name, vendor, releasedAt, modelId })),
    modelsCheckedAt: modelsStatus?.lastOkAt,
    modelsError: modelsStatus?.lastError,
    latestRelease,
    prices,
    teamHotModels,
    latestDigest,
  };

  pulseCache = { dataDir, today, at: nowMs, data };
  return data;
}

export function readDiscoverLiveContext(
  userId: number,
  options?: { includeMyStack?: boolean; nowMs?: number },
): DiscoverLiveContext {
  const includeMyStack = options?.includeMyStack !== false;
  return {
    pulse: readSharedDiscoverPulse(options?.nowMs),
    ownedStack: includeMyStack
      ? detectUserOwnedStack(userId)
      : { ownedToolIds: [], ownedLabels: [], hasRelayAccount: false },
  };
}
