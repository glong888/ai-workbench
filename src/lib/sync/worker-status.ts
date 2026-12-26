import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getDb } from "@/db/client";
import { dataRoot } from "@/lib/paths";

export const WORKER_POLL_MS = 5_000;
const heartbeatPath = () => join(dataRoot(), ".worker-heartbeat");

// Keep liveness separate from database revisions used to cache team statistics.
export function recordWorkerHeartbeat() {
  writeFileSync(heartbeatPath(), "", { mode: 0o600 });
}

export function workerHeartbeat(now = Date.now()) {
  try {
    const at = Math.floor(statSync(heartbeatPath()).mtimeMs);
    return { online: now >= at && now - at < 4 * WORKER_POLL_MS, lastSeen: new Date(at).toISOString() };
  } catch {
    return { online: false, lastSeen: null };
  }
}

export function workspaceSyncStatus(now = Date.now()) {
  const db = getDb();
  const counts = db.prepare(`
    SELECT COUNT(*) FILTER (WHERE status = 'queued') AS queued,
           COUNT(*) FILTER (WHERE status = 'running') AS running,
           MIN(requested_at) FILTER (WHERE status = 'queued') AS oldest
    FROM sync_requests WHERE status IN ('queued', 'running')
  `).get()!;
  const last = db.prepare("SELECT MAX(finished_at) AS lastOk FROM sync_runs WHERE status IN ('ok', 'partial')").get();
  return {
    ...workerHeartbeat(now),
    queued: Number(counts.queued),
    running: Number(counts.running),
    waitSeconds: counts.oldest ? Math.max(0, Math.floor((now - Date.parse(String(counts.oldest))) / 1000)) : 0,
    lastOk: last?.lastOk ? String(last.lastOk) : null,
  };
}
