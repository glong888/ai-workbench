import type { DatabaseSync } from "node:sqlite";

// Keep only raw aggregates here. Membership and spend visibility are resolved
// on every request, after reading the aggregates and before serializing them.
export function createUsageCache<T>(ttl = 30_000) {
  const databases = new WeakMap<DatabaseSync, Map<string, { at: number; revision: string; value: T }>>();
  return (db: DatabaseSync, key: string, read: () => T): T => {
    let entries = databases.get(db);
    if (!entries) {
      entries = new Map();
      databases.set(db, entries);
    }
    // SQLite's data_version tracks commits by other connections (e.g. the
    // worker); total_changes also catches writes made in the web process.
    const version = db.prepare("SELECT data_version, total_changes() AS changes FROM pragma_data_version").get()!;
    const revision = `${version.data_version}:${version.changes}`;
    const now = Date.now();
    const entry = entries.get(key);
    if (entry && entry.revision === revision && now >= entry.at && now - entry.at < ttl) return entry.value;
    const value = read();
    if (entries.size >= 12 && !entry) entries.delete(entries.keys().next().value!);
    entries.set(key, { at: now, revision, value });
    return value;
  };
}
