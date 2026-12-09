import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { withWorkspace } from "@/lib/auth";
import { buildZip, type ZipEntryInput } from "@/lib/zip";

export const runtime = "nodejs";

async function collectFiles(rootDir: string, currentDir: string, zipPrefix: string, entries: ZipEntryInput[]): Promise<void> {
  const dirents = await readdir(currentDir, { withFileTypes: true });
  dirents.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of dirents) {
    if (item.name.startsWith(".") || item.name === "node_modules") continue;
    const full = join(currentDir, item.name);
    if (item.isDirectory()) {
      await collectFiles(rootDir, full, zipPrefix, entries);
    } else if (item.isFile()) {
      const [raw, info] = await Promise.all([readFile(full), stat(full)]);
      const rel = relative(rootDir, full).replace(/\\/g, "/");
      const isPs1 = rel.endsWith(".ps1");
      const hasBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
      const data = isPs1 && !hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), raw]) : raw;
      entries.push({
        name: `${zipPrefix}/${rel}`,
        data,
        executable: rel.endsWith(".sh") || rel.endsWith(".mjs"),
        mtime: info.mtime,
      });
    }
  }
}

type PackageKind = "agy-cost" | "legacy";

interface CachedArchive {
  filename: string;
  archive: Buffer;
}

const archiveCache = new Map<PackageKind, Promise<CachedArchive>>();

async function buildPackageArchive(kind: PackageKind): Promise<CachedArchive> {
  if (kind === "agy-cost") {
    const zipPath = join(/*turbopackIgnore: true*/ process.cwd(), "scripts", "agy-cost-plugin.zip");
    const archive = await readFile(zipPath);
    if (!archive.length) {
      throw new Error("EMPTY_PACKAGE");
    }
    return { filename: "ai-workbench-agy-cost-plugin.zip", archive };
  }
  const pkgRoot = join(/*turbopackIgnore: true*/ process.cwd(), "scripts", "agy-quota-sync");
  const entries: ZipEntryInput[] = [];
  await collectFiles(pkgRoot, pkgRoot, "ai-workbench-agy-quota-sync", entries);
  if (!entries.length) {
    throw new Error("EMPTY_PACKAGE");
  }
  return { filename: "ai-workbench-agy-quota-sync.zip", archive: buildZip(entries) };
}

function getCachedPackageArchive(kind: PackageKind): Promise<CachedArchive> {
  const existing = archiveCache.get(kind);
  if (existing) return existing;
  const pending = buildPackageArchive(kind).catch((err) => {
    archiveCache.delete(kind);
    throw err;
  });
  archiveCache.set(kind, pending);
  return pending;
}

const STREAM_CHUNK_BYTES = 64 * 1024;

function createArchiveStream(archive: Buffer): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= archive.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + STREAM_CHUNK_BYTES, archive.byteLength);
      controller.enqueue(archive.subarray(offset, end));
      offset = end;
    },
  });
}

export const GET = withWorkspace(async (request) => {
  const url = new URL(request.url);
  const pkgParam = (url.searchParams.get("package") ?? "").trim().toLowerCase();
  const kind: PackageKind = pkgParam === "agy-cost" ? "agy-cost" : "legacy";
  let cached: CachedArchive;
  try {
    cached = await getCachedPackageArchive(kind);
  } catch (err) {
    const empty = err instanceof Error && err.message === "EMPTY_PACKAGE";
    return Response.json({ error: empty ? "客户端同步包为空" : "客户端同步包不可用" }, { status: 404 });
  }
  return new Response(createArchiveStream(cached.archive), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${cached.filename}"`,
      "Content-Length": String(cached.archive.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
