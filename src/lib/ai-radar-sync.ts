import {
  ensureBaselineSubscriptionPrices, mergePriceAiOffers, readBoardStatuses, readRadarSyncStatuses, recordRadarSyncResult,
  saveBoardSnapshot, upsertModelReleases,
} from "@/db/ai-radar";
import {
  BOARD_SOURCES, LEADERBOARD_CATEGORIES, LEADERBOARD_CATEGORY_META, PRICEAI_HOME_URL,
  type BoardProvider, type LeaderboardCategory, type RadarScope,
} from "@/lib/ai-radar";
import { AntiBotGateError, fetchPublicUrl, type PublicFetchResult } from "@/lib/ai-radar-fetch";
import {
  openLmSourceDate, parseArtificialAnalysisHtml, parseOpenLmArenaHtml, parseOpenRouterModelsJson,
  parsePriceAiPayload, routerIntelligenceBoard, type ParsedLeaderboardRow, type ParsedModelRelease,
} from "@/lib/ai-radar-parsers";

export type RadarFetcher = (url: string, options?: { accept?: string; timeoutMs?: number }) => Promise<PublicFetchResult>;
type Result = { ok: boolean; count: number; error?: string };
export interface RadarSyncSummary {
  leaderboard?: Result & { partial?: boolean };
  releases?: Result & { newlyAdded: number };
  priceai?: Result;
}

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
class IncompleteCatalogue extends Error {}

function sourceFailure(error: unknown) {
  if (error instanceof AntiBotGateError || error instanceof IncompleteCatalogue) return error.message;
  if (error instanceof Error && error.name === "AbortError") return "请求超时";
  if (error instanceof SyntaxError) return "数据格式异常";
  return "来源暂不可用";
}

async function fetchCatalogue(fetcher: RadarFetcher) {
  const res = await fetcher(OPENROUTER_MODELS_URL, { accept: "application/json" });
  const raw = JSON.parse(res.body);
  const now = Date.now();
  const models = parseOpenRouterModelsJson(raw).filter(row => Date.parse(row.releasedAt) <= now);
  // The unpaginated endpoint must be a complete snapshot: a partial response would
  // otherwise make every model from the missing pages disappear at once.
  const previous = readRadarSyncStatuses().find(s => s.sourceKey === "releases")?.itemCount ?? 0;
  if (!models.length || raw.links?.next || Number(raw.total_count) > raw.data.length || models.length < previous / 2) {
    throw new IncompleteCatalogue("OpenRouter 目录不完整");
  }
  return models;
}

async function syncReleases(catalogue: Promise<ParsedModelRelease[]>) {
  try {
    const { total, newlyAdded } = upsertModelReleases(await catalogue);
    recordRadarSyncResult("releases", { ok: true, itemCount: total });
    return { ok: true, count: total, newlyAdded };
  } catch (error) {
    const msg = sourceFailure(error);
    recordRadarSyncResult("releases", { ok: false, error: msg });
    return { ok: false, count: 0, newlyAdded: 0, error: msg };
  }
}

async function syncLeaderboards(categories: readonly LeaderboardCategory[], fetcher: RadarFetcher, catalogue?: Promise<ParsedModelRelease[]>) {
  const startedAt = new Date().toISOString();
  type SourceResult = { rows: Partial<Record<LeaderboardCategory, ParsedLeaderboardRow[]>>; sourceAt: string | null };
  const successes = new Set<LeaderboardCategory>();
  let partial = false;
  async function refresh(provider: BoardProvider, supported: LeaderboardCategory[], load: () => Promise<SourceResult>) {
    const requested = categories.filter(category => supported.includes(category));
    if (!requested.length) return;
    let data: SourceResult | undefined;
    let error = "";
    try {
      data = await load();
    } catch (cause) {
      error = sourceFailure(cause);
    }
    for (const category of requested) {
      const ok = saveBoardSnapshot(category, provider, startedAt, data
        ? { rows: data.rows[category] ?? [], sourceAt: data.sourceAt } : { error });
      if (ok) successes.add(category);
      else partial = true;
    }
  }
  const options = { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", timeoutMs: 12_000 };
  await Promise.all([
    refresh("aa", ["text", "code"], async () => {
      const res = await fetcher(BOARD_SOURCES.aa.href, options);
      return { rows: parseArtificialAnalysisHtml(res.body), sourceAt: null };
    }),
    refresh("router", ["text"], async () => ({
      rows: { text: routerIntelligenceBoard(await (catalogue ?? fetchCatalogue(fetcher)), startedAt) }, sourceAt: null,
    })),
    refresh("openlm", [...LEADERBOARD_CATEGORIES], async () => {
      const res = await fetcher(BOARD_SOURCES.openlm.href, options);
      return { rows: parseOpenLmArenaHtml(res.body), sourceAt: openLmSourceDate(res.body) };
    }),
  ]);
  const failed = categories.filter(cat => !successes.has(cat));
  const selected = readBoardStatuses().filter(row => row.selected && successes.has(row.category));
  const count = selected.reduce((total, board) => total + board.count, 0);
  const error = failed.length ? `${failed.map(cat => LEADERBOARD_CATEGORY_META[cat].label).join("、")}同步失败` : undefined;
  const result = { ok: !failed.length, partial, count, error };
  if (categories.length === LEADERBOARD_CATEGORIES.length) {
    recordRadarSyncResult("leaderboard", { ...result, itemCount: count });
  }
  return result;
}

async function syncPriceAi(fetcher: RadarFetcher): Promise<Result> {
  ensureBaselineSubscriptionPrices();
  const customUrl = process.env.AIW_PRICEAI_JSON_URL?.trim();
  const candidates = [...(customUrl ? [customUrl] : []), `${PRICEAI_HOME_URL}/channels`];
  let lastError = "";
  for (const url of candidates) {
    try {
      const res = await fetcher(url, { accept: "text/html,application/json;q=0.9,*/*;q=0.1" });
      const offers = parsePriceAiPayload(res.body, res.contentType, `${PRICEAI_HOME_URL}/channels`);
      if (offers.length > 0) {
        const count = mergePriceAiOffers(offers);
        recordRadarSyncResult("priceai", { ok: true, itemCount: count });
        return { ok: true, count };
      }
      lastError = "页面已连通，但未解析到结构化报价字段（已保留官方正价基准）";
    } catch (error) {
      lastError = sourceFailure(error);
      if (error instanceof AntiBotGateError) break;
    }
  }
  recordRadarSyncResult("priceai", { ok: false, error: lastError });
  return { ok: false, count: 0, error: lastError };
}

const inFlight = new Map<RadarScope, Promise<RadarSyncSummary>>();

export async function syncAiRadar(scope: RadarScope = "all", deps?: { fetcher?: RadarFetcher }): Promise<RadarSyncSummary> {
  const fetcher = deps?.fetcher ?? fetchPublicUrl;
  const run = async () => {
    const summary: RadarSyncSummary = {};
    const categories = scope === "all" || scope === "leaderboard" ? LEADERBOARD_CATEGORIES
      : scope === "priceai" || scope === "releases" ? [] : [scope];
    const catalogue = scope === "all" || scope === "releases" ? fetchCatalogue(fetcher) : undefined;
    const [releases, leaderboard, priceai] = await Promise.all([
      catalogue && syncReleases(catalogue),
      categories.length ? syncLeaderboards(categories, fetcher, catalogue) : undefined,
      scope === "all" || scope === "priceai" ? syncPriceAi(fetcher) : undefined,
    ]);
    if (releases) summary.releases = releases;
    if (leaderboard) summary.leaderboard = leaderboard;
    if (priceai) summary.priceai = priceai;
    return summary;
  };
  if (deps?.fetcher) return run();
  const pending = inFlight.get(scope);
  if (pending) return pending;
  const task = run().finally(() => inFlight.delete(scope));
  inFlight.set(scope, task);
  return task;
}
