import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { closeDb, getDb, hasWorkspaceDb } from "@/db/client";
import { closeIdentity, workspaceIds } from "@/db/identity";
import { dataRoot } from "@/lib/paths";
import { inWorkspace } from "@/lib/workspace";

try {
  // Ensure identity.db and its migrations are up to date first.
  const ids = new Set<number>([1, ...workspaceIds({ includeDisabled: true })]);
  const workspacesDir = join(dataRoot(), "workspaces");
  if (existsSync(workspacesDir)) {
    for (const entry of readdirSync(workspacesDir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^[1-9]\d*$/.test(entry.name)) ids.add(Number(entry.name));
    }
  }
  let migrated = 0;
  for (const id of [...ids].sort((a, b) => a - b)) {
    inWorkspace(id, () => {
      if (id === 1 || hasWorkspaceDb()) {
        getDb();
        migrated++;
      }
    });
  }
  console.log(`SQLite migrations are up to date (identity + ${migrated} workspace(s)).`);
} finally {
  closeDb();
  closeIdentity();
}
