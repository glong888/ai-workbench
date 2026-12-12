import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createUsageCache } from "@/db/usage-cache";

it("separates workspaces and invalidates cached totals after web and worker commits", () => {
  const root = mkdtempSync(join(tmpdir(), "aiw-cache-"));
  const web = new DatabaseSync(join(root, "usage.db"));
  const worker = new DatabaseSync(join(root, "usage.db"));
  const other = new DatabaseSync(":memory:");
  try {
    web.exec("PRAGMA journal_mode = WAL; CREATE TABLE samples(n INTEGER); INSERT INTO samples VALUES (1)");
    const read = vi.fn(() => Number(web.prepare("SELECT SUM(n) AS n FROM samples").get()!.n));
    const cached = createUsageCache<number>();
    expect(cached(web, "today", read)).toBe(1);
    expect(cached(other, "today", () => 10)).toBe(10);
    expect(cached(web, "today", read)).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    worker.exec("INSERT INTO samples VALUES (2)");
    expect(cached(web, "today", read)).toBe(3);
    web.exec("INSERT INTO samples VALUES (4)");
    expect(cached(web, "today", read)).toBe(7);
  } finally {
    web.close();
    worker.close();
    other.close();
    rmSync(root, { recursive: true, force: true });
  }
});
