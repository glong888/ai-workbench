import { randomUUID } from "node:crypto";
import { getDb, hasWorkspaceDb } from "@/db/client";
import {
  findPublishedShareOwner,
  findWorkspaceUser,
  getIdentityDb,
  indexPublishedShare,
  isSharesBackfilled,
  listWorkspaceUsers,
  markSharesBackfilled,
  removePublishedShare,
} from "@/db/identity";
import {
  entryMatches, isChannelExperience, type SearchField, type LibrarySummary,
  effectiveSkillDistribution,
  isDemoRenderMode,
  isSkillCategory,
  isSkillDistribution,
  kindsFor,
  type DemoRenderMode,
  type LibraryEntry,
  type LibraryFields,
  type LibraryMode,
  type SkillCategory,
  type SkillDistribution,
} from "@/lib/library";
import { nowIso } from "@/lib/time";
import { inWorkspace, workspaceId } from "@/lib/workspace";

export function invalidateDiscoverLibraryCache(): void {
  // Retained as no-op export for callers/tests; readPublishedDiscoverLibrary now queries
  // live published_shares index directly so withdrawals take effect immediately across processes.
}

/**
 * Live indexed read of published team channels & skills for /discover hub & advisor.
 * Queries `published_shares JOIN users(disabled_at IS NULL)` in identity.db first so only
 * workspace DBs that actually own published shares are opened, avoiding 18-DB full scans
 * while guaranteeing zero stale visibility window across processes when entries are withdrawn.
 */
export function readPublishedDiscoverLibrary(): LibraryEntry[] {
  ensurePublishedSharesBackfilled();
  const owners = getIdentityDb()
    .prepare(
      `SELECT DISTINCT ps.user_id AS id, u.team_alias AS teamAlias
       FROM published_shares ps
       JOIN users u ON u.id = ps.user_id
       WHERE u.disabled_at IS NULL`,
    )
    .all() as Array<{ id: number; teamAlias: string }>;

  return owners
    .flatMap(({ id, teamAlias }) =>
      inWorkspace(Number(id), () => {
        if (!hasWorkspaceDb()) return [];
        const rows = getDb()
          .prepare(
            `SELECT ${listColumns} FROM library_entries
             WHERE kind IN ('channel', 'skill') AND published_at IS NOT NULL`,
          )
          .all() as unknown as StoredListEntry[];
        return rows.map((row) => normalizeListRow(row, id, teamAlias, 0, false));
      }),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

type StoredDetailEntry = LibraryFields & {
  id: string;
  publishedAt: string | null;
  updatedAt: string;
  demoLiveRaw: number;
};

type StoredListEntry = Omit<StoredDetailEntry, "demoBaseline" | "demoOutcome" | "licenseText"> & {
  hasDemoRaw: number;
  hasComparisonDemoRaw: number;
};

const commonColumns = `id, kind, title, body, url, tags, tool, version, license, task, model, channel, outcome, prompt_example AS promptExample, pricing, region,
  category, distribution, install_cmd AS installCmd, prerequisites, demo_render_mode AS demoRenderMode, demo_live AS demoLiveRaw,
  seed_key AS seedKey, source_commit AS sourceCommit, published_at AS publishedAt, updated_at AS updatedAt`;

const listColumns = `${commonColumns},
  CASE WHEN trim(demo_baseline) <> '' OR trim(demo_outcome) <> '' OR trim(outcome) <> '' OR trim(prompt_example) <> '' OR demo_live = 1 THEN 1 ELSE 0 END AS hasDemoRaw,
  CASE WHEN trim(demo_baseline) <> '' AND (trim(demo_outcome) <> '' OR trim(outcome) <> '') THEN 1 ELSE 0 END AS hasComparisonDemoRaw`;

const detailColumns = `${commonColumns},
  demo_baseline AS demoBaseline, demo_outcome AS demoOutcome, license_text AS licenseText`;

function normalizeSharedMeta(row: {
  category?: string;
  distribution?: string;
  installCmd?: string;
  body: string;
  demoRenderMode?: string;
  demoLiveRaw?: number;
}) {
  const category: SkillCategory | "" = isSkillCategory(row.category) ? row.category : "";
  const distribution: SkillDistribution = isSkillDistribution(row.distribution)
    ? row.distribution
    : effectiveSkillDistribution({ distribution: undefined, installCmd: row.installCmd, body: row.body });
  const demoRenderMode: DemoRenderMode = isDemoRenderMode(row.demoRenderMode) ? row.demoRenderMode : "text";
  const demoLive = Boolean(Number(row.demoLiveRaw)) && distribution === "inline";
  return { category, distribution, demoRenderMode, demoLive };
}

function normalizeListRow(
  row: StoredListEntry,
  id: number,
  alias: string,
  viewer: number,
  allowEdit = true,
): LibraryEntry {
  const { hasDemoRaw, hasComparisonDemoRaw, demoLiveRaw, ...rest } = row;
  const meta = normalizeSharedMeta({ ...row, demoLiveRaw });
  return {
    ...rest,
    ...meta,
    demoBaseline: "",
    demoOutcome: "",
    licenseText: "",
    hasDemo: Boolean(Number(hasDemoRaw)),
    hasComparisonDemo: Boolean(Number(hasComparisonDemoRaw)),
    editable: allowEdit && id === viewer,
    author: alias || `成员 ${String(id).padStart(2, "0")}`,
  };
}

function normalizeDetailRow(row: StoredDetailEntry, id: number, alias: string, viewer: number): LibraryEntry {
  const { demoLiveRaw, ...rest } = row;
  const meta = normalizeSharedMeta({ ...row, demoLiveRaw });
  const demoBaseline = row.demoBaseline ?? "";
  const demoOutcome = row.demoOutcome ?? "";
  const hasDemo = Boolean(
    demoBaseline.trim() || demoOutcome.trim() || row.outcome.trim() || row.promptExample.trim() || meta.demoLive,
  );
  const hasComparisonDemo = Boolean(demoBaseline.trim() && (demoOutcome.trim() || row.outcome.trim()));
  return {
    ...rest,
    ...meta,
    demoBaseline,
    demoOutcome,
    licenseText: row.licenseText ?? "",
    hasDemo,
    hasComparisonDemo,
    editable: id === viewer,
    author: alias || `成员 ${String(id).padStart(2, "0")}`,
  };
}

function ensurePublishedSharesBackfilled(): void {
  if (isSharesBackfilled()) return;
  for (const { id } of listWorkspaceUsers()) {
    inWorkspace(id, () => {
      if (!hasWorkspaceDb()) return;
      const rows = getDb().prepare("SELECT id FROM library_entries WHERE published_at IS NOT NULL").all();
      for (const row of rows) indexPublishedShare(String(row.id), id);
    });
  }
  markSharesBackfilled();
}

export function channelTitles(scope: "mine" | "team") {
  const owner = workspaceId();
  const titles = new Set<string>();
  for (const { id } of listWorkspaceUsers()) {
    if (scope === "mine" && id !== owner) continue;
    inWorkspace(id, () => {
      if (!hasWorkspaceDb()) return;
      const rows = getDb().prepare(`SELECT title FROM library_entries WHERE kind = 'channel'
        ${scope === "team" ? "AND published_at IS NOT NULL" : ""}`).iterate();
      for (const row of rows) titles.add(String(row.title));
    });
  }
  return [...titles].sort().map(title => ({ title }));
}

// Keep long bodies out of the default SELECT. Full text searches stream rows
// through the same Unicode matching rules as the other library views.
export function readLibraryPage(mode: LibraryMode | "all", scope: "mine" | "team", kind: string | null,
  page: number, query: string, field: SearchField, channel: string) {
  const owner = workspaceId();
  const kinds = Object.keys(kindsFor(mode)).filter(key => kind == null || key === kind);
  const entries: LibrarySummary[] = [];
  const size = 20;
  let total = 0;
  // Only an all-fields search needs the potentially 60k-character body.
  const columns = query && field === "all"
    ? commonColumns
    : "id, kind, title, url, tags, task, tool, model, channel, updated_at AS updatedAt, published_at AS publishedAt";
  const where = `kind IN (${kinds.map(() => "?").join(",")}) ${scope === "team" ? "AND published_at IS NOT NULL" : ""}`;
  const filtered = Boolean(query || channel);
  for (const member of listWorkspaceUsers()) {
    if (scope === "mine" && member.id !== owner) continue;
    inWorkspace(member.id, () => {
      if (!hasWorkspaceDb()) return;
      const db = getDb();
      const author = member.teamAlias || `成员 ${String(member.id).padStart(2, "0")}`;
      if (!filtered) total += Number(db.prepare(`SELECT COUNT(*) AS n FROM library_entries WHERE ${where}`).get(...kinds)?.n);
      const rows = db.prepare(`SELECT ${columns}, length(CAST(body AS BLOB)) > 0 AS hasBody FROM library_entries WHERE ${where}
        ${filtered ? "" : "ORDER BY updated_at DESC, id ASC LIMIT ?"}`).iterate(...kinds, ...(filtered ? [] : [page * size]));
      for (const row of rows) {
        const entry = { ...row, author } as unknown as LibraryEntry;
        if (channel && !isChannelExperience(entry, channel)) continue;
        if (query && !entryMatches(entry, "", query, field)) continue;
        if (filtered) total++;
        const { id, kind, title, url, tags, task, publishedAt, updatedAt } = entry;
        entries.push({ id, kind, title, url, tags, task, publishedAt, updatedAt, author,
          editable: member.id === owner, hasBody: Boolean(row.hasBody) });
      }
    });
  }
  entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const current = Math.min(page, Math.max(1, Math.ceil(total / size)));
  return { entries: entries.slice((current - 1) * size, current * size), total, page: current, pageSize: size };
}

export function readLibrary(mode: LibraryMode | "all", scope: "mine" | "team", kind?: string | null): LibraryEntry[] {
  const owner = workspaceId();
  const kinds = Object.keys(kindsFor(mode)).filter(key => kind == null || key === kind);
  if (!kinds.length) return [];
  return listWorkspaceUsers().filter(({ id }) => scope === "team" || id === owner).flatMap(({ id, teamAlias }) => inWorkspace(id, () => {
    if (!hasWorkspaceDb()) return [];
    const rows = getDb().prepare(`SELECT ${listColumns} FROM library_entries
      WHERE kind IN (${kinds.map(() => "?").join(",")}) ${scope === "team" ? "AND published_at IS NOT NULL" : ""}`)
      .all(...kinds) as unknown as StoredListEntry[];
    return rows.map((row) => normalizeListRow(row, id, teamAlias, owner));
  })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

export function readSharedEntry(entryId: string): LibraryEntry | null {
  const viewer = workspaceId();
  ensurePublishedSharesBackfilled();
  const ownerId = findPublishedShareOwner(entryId);
  if (ownerId === null) return null;
  const owner = findWorkspaceUser(ownerId);
  if (!owner) {
    // Owner may be temporarily disabled; block access without deleting the share index so
    // re-enabling the user restores discoverability of still-published entries.
    return null;
  }
  const row = inWorkspace(ownerId, () => {
    if (!hasWorkspaceDb()) return undefined;
    return getDb().prepare(`SELECT ${detailColumns} FROM library_entries WHERE id = ? AND published_at IS NOT NULL`).get(entryId);
  }) as StoredDetailEntry | undefined;
  if (!row) {
    // Do NOT delete published_shares on the read path to avoid racing against concurrent re-publish.
    return null;
  }
  return normalizeDetailRow(row, owner.id, owner.teamAlias, viewer);
}

export function readAccessibleEntry(entryId: string): LibraryEntry | null {
  const viewer = workspaceId();
  const self = findWorkspaceUser(viewer);
  if (hasWorkspaceDb()) {
    const own = getDb().prepare(`SELECT ${detailColumns} FROM library_entries WHERE id = ?`).get(entryId) as StoredDetailEntry | undefined;
    if (own) return normalizeDetailRow(own, viewer, self?.teamAlias ?? "", viewer);
  }
  return readSharedEntry(entryId);
}

export function saveLibrary(fields: LibraryFields, id?: string) {
  const now = nowIso();
  const category = isSkillCategory(fields.category) ? fields.category : "";
  const distribution = effectiveSkillDistribution(fields);
  const installCmd = fields.installCmd?.trim() ?? "";
  const prerequisites = fields.prerequisites?.trim() ?? "";
  const demoBaseline = fields.demoBaseline ?? "";
  const demoOutcome = fields.demoOutcome ?? "";
  const demoRenderMode = isDemoRenderMode(fields.demoRenderMode) ? fields.demoRenderMode : "text";
  const demoLive = fields.demoLive && distribution === "inline" ? 1 : 0;

  if (!id) {
    const seedKey = fields.seedKey?.trim() ?? "";
    const sourceCommit = fields.sourceCommit?.trim() ?? "";
    const licenseText = fields.licenseText ?? "";
    getDb().prepare(`INSERT INTO library_entries(
      id, kind, title, body, url, tags, tool, version, license, task, model, channel, outcome, prompt_example, pricing, region,
      category, distribution, install_cmd, prerequisites, demo_baseline, demo_outcome, demo_render_mode, demo_live,
      seed_key, source_commit, license_text, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      randomUUID(),
      fields.kind, fields.title, fields.body, fields.url, fields.tags, fields.tool, fields.version, fields.license,
      fields.task, fields.model, fields.channel, fields.outcome, fields.promptExample, fields.pricing, fields.region,
      category, distribution, installCmd, prerequisites, demoBaseline, demoOutcome, demoRenderMode, demoLive,
      seedKey, sourceCommit, licenseText, now,
    );
    invalidateDiscoverLibraryCache();
    return true;
  }

  const existing = getDb()
    .prepare("SELECT seed_key, source_commit, license_text FROM library_entries WHERE id = ?")
    .get(id) as { seed_key?: string; source_commit?: string; license_text?: string } | undefined;
  if (!existing) return false;

  const seedKey = fields.seedKey !== undefined ? fields.seedKey.trim() : String(existing.seed_key ?? "");
  const sourceCommit = fields.sourceCommit !== undefined ? fields.sourceCommit.trim() : String(existing.source_commit ?? "");
  const licenseText = fields.licenseText !== undefined ? fields.licenseText : String(existing.license_text ?? "");

  const updated = Boolean(getDb().prepare(`UPDATE library_entries SET
    kind = ?, title = ?, body = ?, url = ?, tags = ?, tool = ?, version = ?, license = ?,
    task = ?, model = ?, channel = ?, outcome = ?, prompt_example = ?, pricing = ?, region = ?,
    category = ?, distribution = ?, install_cmd = ?, prerequisites = ?,
    demo_baseline = ?, demo_outcome = ?, demo_render_mode = ?, demo_live = ?,
    seed_key = ?, source_commit = ?, license_text = ?, updated_at = ?
    WHERE id = ?`).run(
    fields.kind, fields.title, fields.body, fields.url, fields.tags, fields.tool, fields.version, fields.license,
    fields.task, fields.model, fields.channel, fields.outcome, fields.promptExample, fields.pricing, fields.region,
    category, distribution, installCmd, prerequisites, demoBaseline, demoOutcome, demoRenderMode, demoLive,
    seedKey, sourceCommit, licenseText, now, id,
  ).changes);
  if (updated) invalidateDiscoverLibraryCache();
  return updated;
}

export function changeLibrary(action: "publish" | "withdraw" | "delete", id: string) {
  if (action === "delete") {
    const deleted = Boolean(getDb().prepare("DELETE FROM library_entries WHERE id = ?").run(id).changes);
    if (deleted) {
      removePublishedShare(id);
      invalidateDiscoverLibraryCache();
    }
    return deleted;
  }
  const now = nowIso();
  const updated = Boolean(getDb().prepare(`UPDATE library_entries SET published_at = CASE WHEN ? THEN COALESCE(published_at, ?) ELSE NULL END,
    updated_at = ? WHERE id = ?`).run(Number(action === "publish"), now, now, id).changes);
  if (updated) {
    if (action === "publish") indexPublishedShare(id, workspaceId());
    else removePublishedShare(id);
    invalidateDiscoverLibraryCache();
  }
  return updated;
}
