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
import { kindsFor, type LibraryEntry, type LibraryFields, type LibraryMode } from "@/lib/library";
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
            `SELECT ${columns} FROM library_entries
             WHERE kind IN ('channel', 'skill') AND published_at IS NOT NULL`,
          )
          .all() as unknown as StoredEntry[];
        return rows.map((row) => ({
          ...row,
          editable: false,
          author: teamAlias || `成员 ${String(id).padStart(2, "0")}`,
        }));
      }),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

type StoredEntry = LibraryFields & { id: string; publishedAt: string | null; updatedAt: string };
const columns = `id, kind, title, body, url, tags, tool, version, license, task, model, channel, outcome, prompt_example AS promptExample, pricing, region,
  published_at AS publishedAt, updated_at AS updatedAt`;

function withAuthor(entry: StoredEntry, id: number, alias: string, viewer: number): LibraryEntry {
  return { ...entry, editable: id === viewer, author: alias || `成员 ${String(id).padStart(2, "0")}` };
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

export function readLibrary(mode: LibraryMode | "all", scope: "mine" | "team"): LibraryEntry[] {
  const owner = workspaceId();
  const kinds = Object.keys(kindsFor(mode));
  return listWorkspaceUsers().filter(({ id }) => scope === "team" || id === owner).flatMap(({ id, teamAlias }) => inWorkspace(id, () => {
    if (!hasWorkspaceDb()) return [];
    const rows = getDb().prepare(`SELECT ${columns} FROM library_entries
      WHERE kind IN (${kinds.map(() => "?").join(",")}) ${scope === "team" ? "AND published_at IS NOT NULL" : ""}`)
      .all(...kinds) as unknown as StoredEntry[];
    return rows.map((row) => withAuthor(row, id, teamAlias, owner));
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
    return getDb().prepare(`SELECT ${columns} FROM library_entries WHERE id = ? AND published_at IS NOT NULL`).get(entryId);
  }) as StoredEntry | undefined;
  if (!row) {
    removePublishedShare(entryId);
    return null;
  }
  return withAuthor(row, owner.id, owner.teamAlias, viewer);
}

export function readAccessibleEntry(entryId: string): LibraryEntry | null {
  const viewer = workspaceId();
  const self = findWorkspaceUser(viewer);
  if (hasWorkspaceDb()) {
    const own = getDb().prepare(`SELECT ${columns} FROM library_entries WHERE id = ?`).get(entryId) as StoredEntry | undefined;
    if (own) return withAuthor(own, viewer, self?.teamAlias ?? "", viewer);
  }
  return readSharedEntry(entryId);
}

export function saveLibrary(fields: LibraryFields, id?: string) {
  const now = nowIso();
  const values = [fields.kind, fields.title, fields.body, fields.url, fields.tags, fields.tool, fields.version, fields.license,
    fields.task, fields.model, fields.channel, fields.outcome, fields.promptExample, fields.pricing, fields.region];
  if (!id) {
    getDb().prepare(`INSERT INTO library_entries(id, kind, title, body, url, tags, tool, version, license, task, model, channel, outcome, prompt_example, pricing, region, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), ...values, now);
    invalidateDiscoverLibraryCache();
    return true;
  }
  const updated = Boolean(getDb().prepare(`UPDATE library_entries SET kind = ?, title = ?, body = ?, url = ?, tags = ?, tool = ?, version = ?, license = ?,
    task = ?, model = ?, channel = ?, outcome = ?, prompt_example = ?, pricing = ?, region = ?, updated_at = ? WHERE id = ?`).run(...values, now, id).changes);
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
