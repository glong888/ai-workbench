import { getIdentityDb } from "@/db/identity";
import type { ParsedLeaderboardRow } from "@/lib/ai-radar-parsers";
import { modelGroups } from "@/lib/model-timeline";
import {
  BOARD_PROVIDERS,
  boardHealth,
  LEADERBOARD_CATEGORIES,
  normalizeModelMatchKey,
  OFFICIAL_SUBSCRIPTION_BASELINE,
  type BoardProvider,
  type BoardSnapshot,
  type BoardStatus,
  type LeaderboardCategory,
  type LeaderboardEntry,
  type ModelReleaseEntry,
  type ModelReleaseGroup,
  type PricingCategory,
  type RadarSyncKey,
  type RadarSyncStatus,
  type SubscriptionPriceEntry,
} from "@/lib/ai-radar";

const SYNC_LABELS: Record<RadarSyncKey, string> = {
  leaderboard: "AI 排行榜",
  releases: "模型目录（含各版本，OpenRouter）",
  priceai: "AI 订阅比价（PriceAI）",
};

export function ensureBaselineSubscriptionPrices(nowIso = new Date().toISOString()): void {
  const db = getIdentityDb();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO ai_subscription_prices (
      slug, service, plan_name, category, source_type,
      official_price_usd, official_price_cny, channel_low_cny, channel_note,
      billing_cycle, network_hint, payment_hint, stock_status,
      source_name, source_url, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const item of OFFICIAL_SUBSCRIPTION_BASELINE) {
      stmt.run(
        item.slug,
        item.service,
        item.planName,
        item.category,
        item.sourceType,
        item.officialPriceUsd,
        item.officialPriceCny,
        item.channelLowCny,
        item.channelNote,
        item.billingCycle,
        item.networkHint,
        item.paymentHint,
        item.stockStatus,
        item.sourceName,
        item.sourceUrl,
        nowIso,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors.
    }
    throw error;
  }
}

export function saveBoardSnapshot(
  category: LeaderboardCategory,
  provider: BoardProvider,
  startedAt: string,
  result: { rows: ParsedLeaderboardRow[]; sourceAt: string | null } | { error: string },
): boolean {
  const db = getIdentityDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const old = db.prepare(`SELECT * FROM ai_board_snapshots WHERE category = ? AND provider = ?`)
      .get(category, provider);
    // Manual refresh and worker can finish in reverse order.
    if (old && String(old.attempted_at) > startedAt) {
      db.exec("COMMIT");
      return !old.last_error;
    }
    const previous: LeaderboardEntry[] = JSON.parse(String(old?.entries_json ?? "[]"));
    const now = new Date().toISOString();
    let error = "error" in result ? result.error : "";
    if ("rows" in result) {
      if (result.rows.length < Math.max(5, previous.length / 2)) error = "榜单条目不足";
      if (result.sourceAt && result.sourceAt > now) error = "来源日期异常";
      if (old?.source_at && (!result.sourceAt || result.sourceAt < String(old.source_at))) error = "来源日期缺失或早于上次";
    }
    if (error || !("rows" in result)) {
      db.prepare(`INSERT INTO ai_board_snapshots (category, provider, attempted_at, last_error) VALUES (?, ?, ?, ?)
        ON CONFLICT(category, provider) DO UPDATE SET attempted_at = excluded.attempted_at, last_error = excluded.last_error`)
        .run(category, provider, startedAt, error || "来源暂不可用");
      db.exec("COMMIT");
      return false;
    }
    const changed = result.rows.length !== previous.length || result.rows.some((row, i) =>
      row.modelKey !== previous[i]?.modelKey || row.score !== previous[i]?.score || row.modelName !== previous[i]?.modelName);
    const prevRanks = new Map(previous.map(row => [row.modelKey, row.rank]));
    const rows = result.rows.map((row, i) => ({
      ...row, category,
      prevRank: changed ? prevRanks.get(row.modelKey) ?? null : previous[i].prevRank,
      isNew: changed ? previous.length > 0 && !prevRanks.has(row.modelKey) : previous[i].isNew,
    }));
    db.prepare(`INSERT INTO ai_board_snapshots
      (category, provider, attempted_at, checked_at, source_at, changed_at, entries_json)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(category, provider) DO UPDATE SET
      attempted_at = excluded.attempted_at, checked_at = excluded.checked_at, source_at = excluded.source_at,
      changed_at = excluded.changed_at, entries_json = excluded.entries_json, last_error = ''`)
      .run(category, provider, startedAt, now, result.sourceAt, changed ? now : old?.changed_at ?? now, JSON.stringify(rows));
    db.exec("COMMIT");
    return true;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors.
    }
    throw error;
  }
}

export function upsertModelReleases(
  items: Array<{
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
  }>,
  nowIso = new Date().toISOString(),
): { total: number; newlyAdded: number } {
  if (!items.length) return { total: 0, newlyAdded: 0 };
  const db = getIdentityDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existingIds = new Set(
      (db.prepare("SELECT model_id FROM ai_model_releases").all() as Array<{ model_id: string }>).map(
        (r) => r.model_id,
      ),
    );
    const stmt = db.prepare(`
      INSERT INTO ai_model_releases (
        model_id, name, vendor, released_at, context_length,
        prompt_price_per_m, completion_price_per_m, modalities,
        description, source_url, first_seen_at, updated_at, canonical_slug
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(model_id) DO UPDATE SET
        canonical_slug = excluded.canonical_slug,
        name = excluded.name,
        vendor = excluded.vendor,
        released_at = excluded.released_at,
        context_length = excluded.context_length,
        prompt_price_per_m = excluded.prompt_price_per_m,
        completion_price_per_m = excluded.completion_price_per_m,
        modalities = excluded.modalities,
        description = excluded.description,
        source_url = excluded.source_url,
        updated_at = excluded.updated_at
    `);
    let newlyAdded = 0;
    for (const item of items) {
      if (!existingIds.has(item.modelId)) newlyAdded += 1;
      stmt.run(
        item.modelId,
        item.name,
        item.vendor,
        item.releasedAt,
        item.contextLength,
        item.promptPricePerM,
        item.completionPricePerM,
        item.modalities,
        item.description,
        item.sourceUrl,
        nowIso,
        nowIso,
        item.canonicalSlug ?? "",
      );
    }
    // Older active models are still needed for leaderboard prices. Expire retired entries only.
    db.prepare(`DELETE FROM ai_model_releases WHERE julianday(updated_at) < julianday(?, '-90 days')`).run(nowIso);
    db.exec("COMMIT");
    return { total: items.length, newlyAdded };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors.
    }
    throw error;
  }
}

export function mergePriceAiOffers(
  offers: Array<{
    slug: string;
    service: string;
    planName: string;
    category: PricingCategory;
    officialPriceUsd?: number | null;
    officialPriceCny?: number | null;
    channelLowCny: number | null;
    channelNote: string;
    billingCycle?: string;
    networkHint?: string;
    paymentHint?: string;
    stockStatus?: string;
    sourceName: string;
    sourceUrl: string;
  }>,
  nowIso = new Date().toISOString(),
): number {
  if (!offers.length) return 0;
  ensureBaselineSubscriptionPrices(nowIso);
  const db = getIdentityDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existingBySlug = new Map<string, Record<string, unknown>>();
    for (const row of db.prepare("SELECT * FROM ai_subscription_prices").all() as Record<string, unknown>[]) {
      existingBySlug.set(String(row.slug), row);
    }
    const upsert = db.prepare(`
      INSERT INTO ai_subscription_prices (
        slug, service, plan_name, category, source_type,
        official_price_usd, official_price_cny, channel_low_cny, channel_note,
        billing_cycle, network_hint, payment_hint, stock_status,
        source_name, source_url, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET
        service = excluded.service,
        plan_name = excluded.plan_name,
        source_type = excluded.source_type,
        official_price_usd = COALESCE(excluded.official_price_usd, ai_subscription_prices.official_price_usd),
        official_price_cny = COALESCE(excluded.official_price_cny, ai_subscription_prices.official_price_cny),
        channel_low_cny = excluded.channel_low_cny,
        channel_note = CASE WHEN excluded.channel_note <> '' THEN excluded.channel_note ELSE ai_subscription_prices.channel_note END,
        stock_status = CASE WHEN excluded.stock_status <> '' THEN excluded.stock_status ELSE ai_subscription_prices.stock_status END,
        source_name = excluded.source_name,
        source_url = CASE WHEN excluded.source_url <> '' THEN excluded.source_url ELSE ai_subscription_prices.source_url END,
        updated_at = excluded.updated_at
    `);
    let count = 0;
    for (const offer of offers) {
      const prev = existingBySlug.get(offer.slug);
      upsert.run(
        offer.slug,
        offer.service,
        offer.planName,
        offer.category,
        "priceai_live",
        offer.officialPriceUsd ?? (prev?.official_price_usd != null ? Number(prev.official_price_usd) : null),
        offer.officialPriceCny ?? (prev?.official_price_cny != null ? Number(prev.official_price_cny) : null),
        offer.channelLowCny,
        offer.channelNote,
        offer.billingCycle ?? String(prev?.billing_cycle ?? "月付"),
        offer.networkHint ?? String(prev?.network_hint ?? ""),
        offer.paymentHint ?? String(prev?.payment_hint ?? ""),
        offer.stockStatus ?? "",
        offer.sourceName,
        offer.sourceUrl,
        nowIso,
      );
      count += 1;
    }
    db.exec("COMMIT");
    return count;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors.
    }
    throw error;
  }
}

export function recordRadarSyncResult(
  sourceKey: RadarSyncKey,
  result: { ok: boolean; itemCount?: number; error?: string },
  nowIso = new Date().toISOString(),
): void {
  const db = getIdentityDb();
  const label = SYNC_LABELS[sourceKey];
  if (result.ok) {
    db.prepare(`
      INSERT INTO ai_radar_sync_state (source_key, source_label, last_attempt_at, last_ok_at, last_error, item_count)
      VALUES (?, ?, ?, ?, '', ?)
      ON CONFLICT(source_key) DO UPDATE SET
        source_label = excluded.source_label,
        last_attempt_at = excluded.last_attempt_at,
        last_ok_at = excluded.last_ok_at,
        last_error = '',
        item_count = excluded.item_count
    `).run(sourceKey, label, nowIso, nowIso, Math.max(0, result.itemCount ?? 0));
  } else {
    db.prepare(`
      INSERT INTO ai_radar_sync_state (source_key, source_label, last_attempt_at, last_ok_at, last_error, item_count)
      VALUES (?, ?, ?, NULL, ?, 0)
      ON CONFLICT(source_key) DO UPDATE SET
        source_label = excluded.source_label,
        last_attempt_at = excluded.last_attempt_at,
        last_error = excluded.last_error
    `).run(sourceKey, label, nowIso, (result.error ?? "同步失败").slice(0, 300));
  }
}

export function readRadarSyncStatuses(): RadarSyncStatus[] {
  const rows = getIdentityDb()
    .prepare("SELECT source_key, source_label, last_attempt_at, last_ok_at, last_error, item_count FROM ai_radar_sync_state")
    .all() as Record<string, unknown>[];
  const byKey = new Map<string, Record<string, unknown>>();
  for (const row of rows) byKey.set(String(row.source_key), row);

  const keys: RadarSyncKey[] = ["leaderboard", "releases", "priceai"];
  return keys.map((key) => {
    const row = byKey.get(key);
    return {
      sourceKey: key,
      sourceLabel: SYNC_LABELS[key],
      lastAttemptAt: row?.last_attempt_at ? String(row.last_attempt_at) : null,
      lastOkAt: row?.last_ok_at ? String(row.last_ok_at) : null,
      lastError: row?.last_error ? String(row.last_error) : "",
      itemCount: Number(row?.item_count ?? 0),
    };
  });
}

function readBoards(nowIso: string) {
  const db = getIdentityDb();
  const saved = db.prepare("SELECT * FROM ai_board_snapshots").all();
  const boards: BoardSnapshot[] = [];
  const selected = {} as Record<LeaderboardCategory, BoardSnapshot>;
  for (const category of LEADERBOARD_CATEGORIES) {
    const sources = BOARD_PROVIDERS[category].map((provider): BoardSnapshot => {
      const item = saved.find(row => row.category === category && row.provider === provider);
      return {
        category, provider, attemptedAt: item?.attempted_at ? String(item.attempted_at) : null,
        checkedAt: item?.checked_at ? String(item.checked_at) : null,
        changedAt: item?.changed_at ? String(item.changed_at) : null,
        sourceAt: item?.source_at ? String(item.source_at) : null,
        error: String(item?.last_error ?? ""), rows: JSON.parse(String(item?.entries_json ?? "[]")),
      };
    });
    const available = sources.filter(board => board.rows.length > 0);
    if (!available.length) {
      const legacy = db.prepare(`SELECT category, model_key AS modelKey, model_name AS modelName, vendor,
        license, rank, NULL AS prevRank, score, ci, votes, source_name AS sourceName, fetched_at AS fetchedAt
        FROM ai_leaderboard_entries WHERE category = ? ORDER BY rank`).all(category) as unknown as LeaderboardEntry[];
      if (legacy.length) {
        const board: BoardSnapshot = { category, provider: "legacy", attemptedAt: null, checkedAt: null,
          sourceAt: null, changedAt: null, error: "正在展示改版前的历史快照", rows: legacy };
        sources.push(board);
        available.push(board);
      }
    }
    boards.push(...sources);
    const healthy = available.find(board => boardHealth(board, Date.parse(nowIso)) === "已检查");
    selected[category] = healthy ?? available.sort((a, b) =>
      Number(!!a.error) - Number(!!b.error) || (b.checkedAt ?? "").localeCompare(a.checkedAt ?? ""))[0] ?? sources[0];
  }
  return { boards, selected };
}

export function boardStatus(board: BoardSnapshot): BoardStatus {
  const { category, provider, attemptedAt, checkedAt, changedAt, sourceAt, error } = board;
  return { category, provider, attemptedAt, checkedAt, changedAt, sourceAt, error };
}

export function readBoardStatuses() {
  const { boards, selected } = readBoards(new Date().toISOString());
  return boards.map(board => ({ ...boardStatus(board), count: board.rows.length, selected: selected[board.category] === board }));
}

export function readAiRadarPayload(nowIso = new Date().toISOString()): {
  nowIso: string;
  boards: BoardSnapshot[];
  defaults: Record<LeaderboardCategory, BoardStatus>;
  leaderboards: Record<LeaderboardCategory, LeaderboardEntry[]>;
  releases: ModelReleaseGroup[];
  prices: SubscriptionPriceEntry[];
  syncStatuses: RadarSyncStatus[];
} {
  const db = getIdentityDb();
  if (!db.prepare("SELECT 1 FROM ai_subscription_prices LIMIT 1").get()) ensureBaselineSubscriptionPrices(nowIso);

  const releaseRows = db
    .prepare(`
      SELECT model_id, name, vendor, released_at, context_length,
             prompt_price_per_m, completion_price_per_m, modalities,
             description, source_url, first_seen_at, updated_at, canonical_slug
      FROM ai_model_releases
      WHERE updated_at = (SELECT MAX(updated_at) FROM ai_model_releases) AND released_at <= ?
      ORDER BY released_at DESC, model_id ASC
    `)
    .all(new Date(nowIso).toISOString()) as Record<string, unknown>[];

  const catalogue: ModelReleaseEntry[] = releaseRows.map((row) => ({
    modelId: String(row.model_id),
    canonicalSlug: String(row.canonical_slug ?? ""),
    name: String(row.name),
    vendor: String(row.vendor ?? ""),
    releasedAt: String(row.released_at ?? ""),
    contextLength: row.context_length == null ? null : Number(row.context_length),
    promptPricePerM: row.prompt_price_per_m == null ? null : Number(row.prompt_price_per_m),
    completionPricePerM: row.completion_price_per_m == null ? null : Number(row.completion_price_per_m),
    modalities: String(row.modalities ?? ""),
    description: String(row.description ?? ""),
    sourceUrl: String(row.source_url ?? ""),
    firstSeenAt: String(row.first_seen_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  }));

  // Build quick lookup from normalized model key -> OpenRouter API price & context window.
  const pricingLookup = new Map<string, ModelReleaseEntry>();
  for (const rel of catalogue) {
    if (rel.modelId.includes(":")) continue;
    const k1 = normalizeModelMatchKey(rel.modelId);
    const k2 = normalizeModelMatchKey(rel.name);
    if (k1 && !pricingLookup.has(k1)) pricingLookup.set(k1, rel);
    if (k2 && !pricingLookup.has(k2)) pricingLookup.set(k2, rel);
  }

  const { boards, selected } = readBoards(nowIso);
  for (const board of boards) {
    for (const row of board.rows) {
      const model = pricingLookup.get(row.modelKey) ?? pricingLookup.get(normalizeModelMatchKey(row.modelName));
      if (!model) continue;
      row.modelId = model.modelId;
      row.promptPricePerM = model.promptPricePerM;
      row.completionPricePerM = model.completionPricePerM;
      row.contextLength = model.contextLength;
    }
  }

  const priceRows = db
    .prepare(`
      SELECT slug, service, plan_name, category, source_type,
             official_price_usd, official_price_cny, channel_low_cny, channel_note,
             billing_cycle, network_hint, payment_hint, stock_status,
             source_name, source_url, updated_at
      FROM ai_subscription_prices
      ORDER BY CASE source_type WHEN 'priceai_live' THEN 0 ELSE 1 END ASC,
               CASE category WHEN 'chat' THEN 0 WHEN 'coding' THEN 1 WHEN 'multimodal' THEN 2 ELSE 3 END ASC,
               service ASC,
               COALESCE(official_price_cny, channel_low_cny, 9999) ASC
    `)
    .all() as Record<string, unknown>[];

  const prices: SubscriptionPriceEntry[] = priceRows.map((row) => ({
    slug: String(row.slug),
    service: String(row.service),
    planName: String(row.plan_name),
    category: String(row.category) as PricingCategory,
    sourceType: String(row.source_type) as SubscriptionPriceEntry["sourceType"],
    officialPriceUsd: row.official_price_usd == null ? null : Number(row.official_price_usd),
    officialPriceCny: row.official_price_cny == null ? null : Number(row.official_price_cny),
    channelLowCny: row.channel_low_cny == null ? null : Number(row.channel_low_cny),
    channelNote: String(row.channel_note ?? ""),
    billingCycle: String(row.billing_cycle ?? "月付"),
    networkHint: String(row.network_hint ?? ""),
    paymentHint: String(row.payment_hint ?? ""),
    stockStatus: String(row.stock_status ?? ""),
    sourceName: String(row.source_name ?? ""),
    sourceUrl: String(row.source_url ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  }));

  return {
    nowIso, boards,
    defaults: { text: boardStatus(selected.text), code: boardStatus(selected.code), vision: boardStatus(selected.vision) },
    leaderboards: { text: selected.text.rows, code: selected.code.rows, vision: selected.vision.rows },
    releases: modelGroups(catalogue, nowIso),
    prices,
    syncStatuses: readRadarSyncStatuses(),
  };
}
