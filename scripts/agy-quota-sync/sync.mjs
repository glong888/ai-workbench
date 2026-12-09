#!/usr/bin/env node
/**
 * Cross-platform read-only Antigravity usage & quota sync client for AI Workbench.
 * Reuses vendored MIT modules from `WhiteBr1ck/agy-powertools` (`./lib/*.mjs`).
 * Requires Node.js >= 22.13 (built-in `node:sqlite`). Zero external npm dependencies.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, platform, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { requestEvents } from "./lib/analytics.mjs";
import { atomicWriteJson } from "./lib/atomic-fs.mjs";
import { readDatabase } from "./lib/database.mjs";
import { createPricingStore, estimateCost } from "./lib/pricing.mjs";

const REPORT_PATH = "/api/shared-quota/report";
const TOKEN_RE = /^aiw_sq_[A-Za-z0-9_-]{43}$/;
const DEVICE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const BUCKET_MS = 15 * 60 * 1000;
const DEFAULT_LOOKBACK_DAYS = 8;
const MAX_BUCKETS = 1500;
const QUOTA_FILE_MAX_AGE_MS = 60 * 60 * 1000;
const WINDOW_DURATION_MS = {
  "5h": 5 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

const HELP = `ai-workbench agy-quota-sync — Antigravity 团队共享额度只读同步客户端

用法:
  node sync.mjs setup <WorkbenchUrl> [--device <设备名>] [--source both|cli|desktop]
  node sync.mjs sync [--days 8] [--source both|cli|desktop] [--quota-file <路径>] [--quiet] [--dry-run]
  node sync.mjs set-url <新WorkbenchUrl>
  node sync.mjs status
  node sync.mjs install-timer [--interval 5]      (Linux systemd 用户定时任务)

说明:
  - 仅只读扫描本地 ~/.gemini/antigravity-cli 与 ~/.gemini/antigravity 对话库；
  - 仅上传按 15 分钟聚合的请求数/Token/等效 USD 与可选总池剩余百分比，不上传对话内容或凭据；
  - 备案前可使用 SSH 隧道地址 http://127.0.0.1:13100，备案后运行 set-url 切到 https://域名 即可。
`;

function checkSqliteSupport() {
  try {
    const mod = process.getBuiltinModule?.("node:sqlite") || createRequire(import.meta.url)("node:sqlite");
    return Boolean(mod?.DatabaseSync);
  } catch {
    return false;
  }
}

export function normalizeWorkbenchUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || "").trim());
  } catch {
    throw new Error("Workbench 地址格式无效，请输入如 http://127.0.0.1:13100 或 https://example.com");
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Workbench 地址只能填写根地址（不含路径、参数或认证信息）");
  }
  const localHttp = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !localHttp) {
    throw new Error("为保护上传密钥，仅允许 https:// 地址或本机 http://127.0.0.1 / localhost 隧道地址");
  }
  return url.origin;
}

export function defaultConfigPath({ env = process.env, home = homedir(), osPlatform = platform() } = {}) {
  if (env.AIW_SHARED_QUOTA_CONFIG) return resolve(env.AIW_SHARED_QUOTA_CONFIG);
  if (osPlatform === "win32") {
    const base = env.LOCALAPPDATA || join(home, "AppData", "Local");
    return join(base, "AI Workbench", "agy-quota-sync", "config.json");
  }
  const xdg = env.XDG_CONFIG_HOME || join(home, ".config");
  return join(xdg, "ai-workbench", "agy-quota-sync.json");
}

function defaultWindowsDataRoot({ env = process.env, home = homedir() } = {}) {
  const base = env.LOCALAPPDATA || join(home, "AppData", "Local");
  return resolve(join(base, "AI Workbench", "agy-quota-sync"));
}

function defaultStateRoot({ env = process.env, home = homedir(), osPlatform = platform() } = {}) {
  if (osPlatform === "win32") {
    return join(defaultWindowsDataRoot({ env, home }), "state");
  }
  const xdg = env.XDG_CONFIG_HOME || join(home, ".config");
  return resolve(join(xdg, "ai-workbench", "agy-quota-sync-state"));
}

export function defaultStatePath(configPath, opts = {}) {
  const full = resolve(configPath);
  const keySource = (opts.osPlatform ?? platform()) === "win32" ? full.toLowerCase() : full;
  const key = createHash("sha256").update(keySource).digest("hex").slice(0, 24);
  return join(defaultStateRoot(opts), `${key}.json`);
}

function isDefaultWindowsConfigDir(dirPath, { env = process.env, home = homedir() } = {}) {
  return resolve(dirPath).toLowerCase() === defaultWindowsDataRoot({ env, home }).toLowerCase();
}

function defaultDeviceId() {
  const host = String(hostname() || "host")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "host";
  const prefix = platform() === "win32" ? "win" : platform() === "darwin" ? "mac" : "linux";
  return `${prefix}-${host}`.slice(0, 64);
}

function defaultQuotaBridgePaths({ env = process.env, home = homedir(), osPlatform = platform() } = {}) {
  const paths = [];
  if (osPlatform !== "win32") {
    if (env.XDG_RUNTIME_DIR) {
      paths.push(
        join(env.XDG_RUNTIME_DIR, "agy-cost-quota-state.json"),
        join(env.XDG_RUNTIME_DIR, "agy-quota-snapshot.json"),
      );
    }
    const xdgConfig = env.XDG_CONFIG_HOME || join(home, ".config");
    paths.push(join(xdgConfig, "ai-workbench", "agy-quota-snapshot.json"));
  }
  paths.push(
    join(tmpdir(), "agy-cost-quota-state.json"),
    join(tmpdir(), "agy-quota-snapshot.json"),
  );
  return paths;
}

export function readSafeBridgeJson(filePath, { osPlatform = platform() } = {}) {
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    if (osPlatform !== "win32") {
      if (typeof process.getuid === "function" && st.uid !== process.getuid()) return null;
      if ((st.mode & 0o022) !== 0) return null;
    }
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function windowsPowerShellExe() {
  const windir = process.env.WINDIR || "C:\\Windows";
  return join(windir, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function currentWindowsUserSid() {
  const ps = windowsPowerShellExe();
  return execFileSync(
    ps,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", "[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  ).trim();
}

const PS_DESKTOP_SECURITY_IMPORT =
  "if (-not $PSVersionTable.ContainsKey('PSEdition') -or $PSVersionTable.PSEdition -eq 'Desktop') { " +
  "Import-Module -Name (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1') -Global -ErrorAction Stop }; ";

function protectWindowsToken(plainToken) {
  const ps = windowsPowerShellExe();
  const cmd =
    PS_DESKTOP_SECURITY_IMPORT +
    "$p = [Console]::In.ReadToEnd().Trim(); if (-not $p) { exit 1 }; $s = ConvertTo-SecureString -String $p -AsPlainText -Force; [Console]::Out.Write((ConvertFrom-SecureString $s))";
  return execFileSync(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", cmd], {
    input: plainToken,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  }).trim();
}

function unprotectWindowsToken(protectedToken) {
  const ps = windowsPowerShellExe();
  const cmd =
    PS_DESKTOP_SECURITY_IMPORT +
    "$c = [Console]::In.ReadToEnd().Trim(); if (-not $c) { exit 1 }; $s = ConvertTo-SecureString $c; $b = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { [Console]::Out.Write([System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)) } finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }";
  return execFileSync(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", cmd], {
    input: protectedToken,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  }).trim();
}

function lockWindowsConfigDir(dirPath) {
  const sid = currentWindowsUserSid();
  if (!sid) {
    throw new Error("无法获取当前 Windows 账户 SID，无法收紧配置目录权限");
  }
  execFileSync("icacls.exe", [dirPath, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"], {
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  });
}

function lockWindowsFile(filePath) {
  const sid = currentWindowsUserSid();
  if (!sid) {
    throw new Error("无法获取当前 Windows 账户 SID，无法收紧配置文件权限");
  }
  execFileSync("icacls.exe", [filePath, "/inheritance:r", "/grant:r", `*${sid}:F`, "*S-1-5-18:F"], {
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  });
}

function writeProtectedWindowsJson(filePath, data) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Stage inside a private sibling subdirectory whose DACL is locked BEFORE creating the file,
  // eliminating any inherited-ACL exposure window while keeping same-volume atomic rename with retries.
  const stageDir = join(dir, `.aiw-stage-${process.pid}-${randomUUID()}`);
  mkdirSync(stageDir, { mode: 0o700 });
  try {
    lockWindowsConfigDir(stageDir);
    const stagedFile = join(stageDir, "payload.json");
    atomicWriteJson(stagedFile, data, { pretty: true, mode: 0o600, dirMode: 0o700 });
    lockWindowsFile(stagedFile);
    const deadline = Date.now() + 1500;
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(stagedFile, filePath);
        break;
      } catch (err) {
        if (!["EPERM", "EBUSY", "EACCES"].includes(err?.code) || Date.now() >= deadline) throw err;
        const sleepUntil = Date.now() + Math.min(80, 15 * (attempt + 1));
        while (Date.now() < sleepUntil) { /* bounded retry */ }
      }
    }
  } finally {
    try { rmSync(stageDir, { recursive: true, force: true }); } catch { }
  }
}

function readSyncState(statePath, config) {
  const raw = readJsonSafe(statePath);
  if (
    raw &&
    typeof raw === "object" &&
    (!config || (raw.workbenchUrl === config.workbenchUrl && raw.deviceId === config.deviceId))
  ) {
    return raw;
  }
  if (config?.lastSyncAt || config?.lastResult) {
    return {
      version: 1,
      workbenchUrl: config.workbenchUrl,
      deviceId: config.deviceId,
      lastSyncAt: config.lastSyncAt || null,
      lastResult: config.lastResult || null,
      lastError: null,
      lastErrorAt: null,
    };
  }
  return null;
}

function sanitizeSyncErrorMessage(rawMessage) {
  return String(rawMessage || "未知错误")
    .replace(/aiw_sq_[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 240);
}

function writeSyncState(statePath, state, configPath) {
  try {
    if (configPath && resolve(statePath).toLowerCase() === resolve(configPath).toLowerCase()) {
      return;
    }
    const dir = dirname(statePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (platform() === "win32") {
      // Reuse the pre-locked private staging path on Windows so ACL is enforced before any write,
      // never assuming an existing directory already has restricted permissions.
      writeProtectedWindowsJson(statePath, state);
      return;
    }
    atomicWriteJson(statePath, state, { pretty: true, mode: 0o600, dirMode: 0o700 });
    try {
      chmodSync(dir, 0o700);
      chmodSync(statePath, 0o600);
    } catch {
      // Ignore on filesystems without POSIX chmod.
    }
  } catch {
    // Best-effort sync state persistence; never fail a completed sync.
  }
}

function loadConfig(configPath) {
  const raw = readJsonSafe(configPath);
  if (!raw || typeof raw !== "object") return null;
  if (platform() === "win32" && typeof raw.tokenProtected === "string" && raw.tokenProtected.trim()) {
    try {
      const token = unprotectWindowsToken(raw.tokenProtected.trim());
      return { ...raw, token };
    } catch {
      return { ...raw, token: "" };
    }
  }
  return raw;
}

function saveConfig(configPath, config) {
  const dir = dirname(configPath);
  const customDir = platform() === "win32" && !isDefaultWindowsConfigDir(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let toWrite = config;
  if (platform() === "win32") {
    if (!customDir) {
      lockWindowsConfigDir(dir);
    }
    const { token, ...rest } = config;
    const tokenProtected = typeof token === "string" && token.trim()
      ? protectWindowsToken(token.trim())
      : config.tokenProtected;
    toWrite = { ...rest, ...(tokenProtected ? { tokenProtected } : {}) };
  }
  if (customDir) {
    writeProtectedWindowsJson(configPath, toWrite);
    return;
  }
  atomicWriteJson(configPath, toWrite, { pretty: true, mode: 0o600, dirMode: 0o700 });
  if (platform() !== "win32") {
    try {
      chmodSync(dir, 0o700);
      chmodSync(configPath, 0o600);
    } catch {
      // Ignore on filesystems that do not support POSIX chmod.
    }
  }
}

export function quotaPoolOfModel(modelLabel = "", hasArgonPool = false) {
  const raw = String(modelLabel || "");
  if (/claude|anthropic|gpt|openai|\b3p\b/i.test(raw)) return null;
  if (hasArgonPool && /argon/i.test(raw)) return "argon";
  if (/gemini|orchestrator/i.test(raw)) return "gemini";
  return null;
}

function poolOfQuotaKey(key = "") {
  const kl = String(key || "").toLowerCase();
  if (kl.includes("argon")) return "argon";
  if (/(claude|anthropic|gpt|openai|\b3p\b)/i.test(kl)) return null;
  if (kl.includes("gemini")) return "gemini";
  return null;
}

export function resolveAntigravityTargets(source = "both", { home = homedir(), env = process.env } = {}) {
  const appEnv = String(env.ANTIGRAVITY_APP_DATA_DIR || "").trim();
  const appIsCli = basename(appEnv).toLowerCase() === "antigravity-cli";
  const cliDir = resolve(
    env.ANTIGRAVITY_CLI_DATA_DIR || env.AGY_DATA_DIR || (appIsCli ? appEnv : join(home, ".gemini", "antigravity-cli")),
  );
  const desktopDir = resolve(
    (!appEnv || appIsCli) ? join(home, ".gemini", "antigravity") : appEnv,
  );
  const list = source === "cli"
    ? [{ source: "cli", dir: cliDir }]
    : source === "desktop"
      ? [{ source: "desktop", dir: desktopDir }]
      : cliDir === desktopDir
        ? [{ source: "cli", dir: cliDir }]
        : [{ source: "cli", dir: cliDir }, { source: "desktop", dir: desktopDir }];
  return list.filter((item) => existsSync(join(item.dir, "conversations")));
}

function fileStat(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

const SCAN_CACHE_VERSION = 2;
const MAX_CACHED_TOKENS = 10_000_000_000;

function isValidCachedEventRow(row) {
  if (!Array.isArray(row) || row.length !== 7) return false;
  const [id, billedAt, model, role, inputTokens, cacheReadTokens, outputTokens] = row;
  if (typeof id !== "string" || !id) return false;
  if (!Number.isSafeInteger(billedAt) || billedAt < 0) return false;
  if (typeof model !== "string" || !model || model.length > 80) return false;
  if (typeof role !== "string" || role.length > 40) return false;
  for (const tok of [inputTokens, cacheReadTokens, outputTokens]) {
    if (!Number.isSafeInteger(tok) || tok < 0 || tok > MAX_CACHED_TOKENS) return false;
  }
  return true;
}

export function collectUsageBuckets(
  targets,
  { minTimestampMs, maxTimestampMs, rates, hasArgonPool = false, cachePath = "" },
) {
  const uniqueEvents = new Map();
  const skipThreshold = minTimestampMs > 660_000 ? minTimestampMs - 660_000 : 0;
  let scannedDbs = 0;
  let cachedDbs = 0;

  const prevCacheRaw = cachePath ? readJsonSafe(cachePath) : null;
  const cacheValid = Boolean(
    prevCacheRaw &&
      prevCacheRaw.version === SCAN_CACHE_VERSION &&
      prevCacheRaw.files &&
      typeof prevCacheRaw.files === "object",
  );
  const prevFiles = cacheValid ? prevCacheRaw.files : {};
  const nextFiles = {};
  let cacheDirty = Boolean(cachePath && !cacheValid);

  for (const { dir } of targets) {
    const convDir = join(dir, "conversations");
    let files;
    try {
      files = readdirSync(convDir).filter((name) => /^[\w-]+\.db$/.test(name)).sort();
    } catch {
      continue;
    }
    for (const file of files) {
      const dbPath = join(convDir, file);
      const dbSt = fileStat(dbPath);
      if (!dbSt) continue;
      const walSt = fileStat(`${dbPath}-wal`);
      const dbMtimeMs = Math.trunc(dbSt.mtimeMs || 0);
      const dbSize = dbSt.size || 0;
      const walMtimeMs = walSt && walSt.size > 0 ? Math.trunc(walSt.mtimeMs || 0) : 0;
      const walSize = walSt && walSt.size > 0 ? walSt.size : 0;
      const maxMtime = Math.max(dbMtimeMs, walMtimeMs);
      if (skipThreshold > 0 && maxMtime > 0 && maxMtime < skipThreshold) continue;

      const cacheKey = platform() === "win32" ? dbPath.toLowerCase() : dbPath;
      const cached = cachePath ? prevFiles[cacheKey] : null;
      const cacheHit = Boolean(
        cached &&
          cached.dbMtimeMs === dbMtimeMs &&
          cached.dbSize === dbSize &&
          cached.walMtimeMs === walMtimeMs &&
          cached.walSize === walSize &&
          typeof cached.minCachedMs === "number" &&
          Number.isFinite(cached.minCachedMs) &&
          cached.minCachedMs <= minTimestampMs &&
          Array.isArray(cached.events) &&
          cached.events.every(isValidCachedEventRow),
      );
      let compactEvents = null;
      if (cacheHit) {
        compactEvents = cached.events;
        cachedDbs++;
      } else {
        scannedDbs++;
        const convId = file.slice(0, -3);
        const db = readDatabase(dir, convId, { force: true });
        if (!db) continue;
        compactEvents = [];
        for (const ev of requestEvents(db, convId)) {
          if (!Number.isFinite(ev.timestampMs)) continue;
          const billedAt = ev.timestampMs + (Number.isFinite(ev.durationMs) && ev.durationMs > 0 ? ev.durationMs : 0);
          if (skipThreshold > 0 && billedAt < skipThreshold) continue;
          const model = String(ev.model || "").trim().slice(0, 80);
          if (!model) continue;
          const id = String(ev.id || "");
          if (!id) continue;
          const role = String(ev.role || "").trim().slice(0, 40);
          compactEvents.push([
            id,
            Math.trunc(billedAt),
            model,
            role,
            Math.min(MAX_CACHED_TOKENS, Math.max(0, Math.round(ev.inputTokens || 0))),
            Math.min(MAX_CACHED_TOKENS, Math.max(0, Math.round(ev.cacheReadTokens || 0))),
            Math.min(MAX_CACHED_TOKENS, Math.max(0, Math.round(ev.outputTokens || 0))),
          ]);
        }
        cacheDirty = true;
      }

      if (cachePath) {
        const effectiveMinCachedMs = cacheHit ? cached.minCachedMs : skipThreshold;
        nextFiles[cacheKey] = {
          dbMtimeMs,
          dbSize,
          walMtimeMs,
          walSize,
          minCachedMs: effectiveMinCachedMs,
          events: compactEvents,
        };
      }

      for (const row of compactEvents) {
        const [id, billedAt, model, role, inputTokens, cacheReadTokens, outputTokens] = row;
        if (uniqueEvents.has(id)) continue;
        if (billedAt < minTimestampMs || billedAt > maxTimestampMs) continue;
        uniqueEvents.set(id, { id, billedAt, model, role, inputTokens, cacheReadTokens, outputTokens });
      }
    }
  }

  if (cachePath) {
    if (!cacheDirty && Object.keys(prevFiles).length !== Object.keys(nextFiles).length) {
      cacheDirty = true;
    }
    if (cacheDirty) {
      try {
        atomicWriteJson(
          cachePath,
          { version: SCAN_CACHE_VERSION, files: nextFiles },
          { pretty: false, mode: 0o600, dirMode: 0o700 },
        );
      } catch {
        // Best-effort local scan cache.
      }
    }
  }

  const byKey = new Map();
  for (const ev of uniqueEvents.values()) {
    const model = String(ev.model || "").trim().slice(0, 80);
    if (!model) continue;
    const modelPool = quotaPoolOfModel(model, hasArgonPool);
    if (!modelPool) continue;
    const bucketStartMs = Math.floor(ev.billedAt / BUCKET_MS) * BUCKET_MS;
    const key = `${bucketStartMs}|${modelPool}|${model}`;
    const entry = byKey.get(key) || {
      bucketStartMs,
      modelPool,
      model,
      requests: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    };
    entry.requests += 1;
    entry.inputTokens += Math.max(0, Math.round(ev.inputTokens || 0));
    entry.cacheReadTokens += Math.max(0, Math.round(ev.cacheReadTokens || 0));
    entry.outputTokens += Math.max(0, Math.round(ev.outputTokens || 0));
    const usd = estimateCost(ev, rates, { pricingMode: "standard" });
    if (Number.isFinite(usd) && usd > 0) entry.costUsd += usd;
    byKey.set(key, entry);
  }

  const buckets = [...byKey.values()]
    .map((item) => ({ ...item, costUsd: Math.round(item.costUsd * 1_000_000) / 1_000_000 }))
    .sort((a, b) => b.bucketStartMs - a.bucketStartMs)
    .slice(0, MAX_BUCKETS);

  const hasInvalidBucket = buckets.some(
    (b) =>
      !Number.isFinite(b.costUsd) ||
      b.costUsd < 0 ||
      b.costUsd > 100_000 ||
      b.requests > 1_000_000 ||
      b.inputTokens > MAX_CACHED_TOKENS ||
      b.cacheReadTokens > MAX_CACHED_TOKENS ||
      b.outputTokens > MAX_CACHED_TOKENS,
  );
  if (hasInvalidBucket && cachePath && cachedDbs > 0) {
    try {
      atomicWriteJson(cachePath, { version: SCAN_CACHE_VERSION, files: {} }, { pretty: false, mode: 0o600, dirMode: 0o700 });
    } catch {
      // Best-effort reset of corrupted aggregate cache.
    }
    return collectUsageBuckets(targets, { minTimestampMs, maxTimestampMs, rates, hasArgonPool, cachePath: "" });
  }

  return { buckets, scannedDbs, cachedDbs, eventsCount: uniqueEvents.size };
}

function parseTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (value && typeof value === "object" && value.seconds !== undefined && value.seconds !== null) {
    const seconds = Number(value.seconds);
    if (Number.isFinite(seconds) && seconds > 0) {
      const nanos = Number(value.nanos);
      return seconds * 1000 + (Number.isFinite(nanos) ? Math.floor(nanos / 1_000_000) : 0);
    }
  }
  return null;
}

function normalizePercentFromEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.remainingPercent === "number" && Number.isFinite(raw.remainingPercent)) {
    return Math.max(0, Math.min(100, raw.remainingPercent));
  }
  if (typeof raw.remaining_pct === "number" && Number.isFinite(raw.remaining_pct)) {
    return Math.max(0, Math.min(100, raw.remaining_pct));
  }
  const protoFrac = raw.remaining?.case === "remainingFraction" ? raw.remaining.value : undefined;
  const frac = protoFrac ?? raw.remaining_fraction ?? raw.remainingFraction ?? raw.fraction ?? raw.lastRemainingFraction;
  if (typeof frac === "number" && Number.isFinite(frac)) {
    return Math.max(0, Math.min(100, frac <= 1 ? frac * 100 : frac));
  }
  const rem = raw.remaining ?? raw.lastRemaining;
  if (typeof rem === "number" && Number.isFinite(rem) && rem >= 0 && rem <= 100) {
    return rem <= 1 ? rem * 100 : rem;
  }
  return null;
}

function resolveExplicitWindowKind(raw, key = "") {
  const win = String(raw?.windowKind || raw?.window || "").trim().toLowerCase();
  if (win === "5h") return "5h";
  if (win === "weekly" || win === "week" || win === "7d") return "weekly";
  const kl = String(key || "").toLowerCase();
  if (kl.includes("weekly") || kl.includes("week") || kl.includes("7d")) return "weekly";
  if (kl.includes("5h")) return "5h";
  return null;
}

function resolveModelPoolFromEntry(raw, key = "") {
  const rawPool = String(raw?.modelPool || raw?.pool || "").trim().toLowerCase();
  if (rawPool === "gemini" || rawPool === "argon") return rawPool;
  if (rawPool === "claude") return null;
  return poolOfQuotaKey(key);
}

function normalizeQuotaCandidate(key, raw, fallbackTs, nowMs, maxAgeMs) {
  if (!raw || typeof raw !== "object" || raw.disabled === true) return null;
  const entryTs = parseTimestampMs(raw.sampledAt ?? raw.sampledAtMs ?? raw.ts ?? raw.updatedAt ?? raw.lastAt) ?? fallbackTs;
  if (!Number.isFinite(entryTs) || nowMs - entryTs > maxAgeMs || entryTs > nowMs + 120_000) {
    return null;
  }
  const modelPool = resolveModelPoolFromEntry(raw, key);
  if (!modelPool || modelPool === "claude") return null;
  const remPct = normalizePercentFromEntry(raw);
  if (remPct === null) return null;

  let resetMs =
    parseTimestampMs(raw.resetAt) ??
    parseTimestampMs(raw.reset_time) ??
    parseTimestampMs(raw.resetTime) ??
    parseTimestampMs(raw.resetTimeMs);
  if (resetMs === null && typeof raw.reset_in_seconds === "number" && Number.isFinite(raw.reset_in_seconds) && raw.reset_in_seconds > 0) {
    resetMs = entryTs + raw.reset_in_seconds * 1000;
  }

  const explicitWindow = resolveExplicitWindowKind(raw, key);
  if (resetMs === null) {
    // Untouched 100% windows (e.g. agy-cost-quota-state.json resetTimeMs: 0) have no active reset countdown yet.
    if (remPct >= 99.95 && explicitWindow) {
      resetMs = entryTs + WINDOW_DURATION_MS[explicitWindow];
    } else {
      return null;
    }
  }
  if (!Number.isFinite(resetMs) || resetMs <= nowMs || resetMs > nowMs + 14 * 24 * 60 * 60 * 1000) {
    return null;
  }

  const resetSec = (resetMs - entryTs) / 1000;
  const windowKind = explicitWindow ?? (resetSec > 90_000 ? "weekly" : "5h");
  return {
    sampledAtMs: entryTs,
    snap: {
      modelPool,
      windowKind,
      remainingPercent: Math.round(remPct * 100) / 100,
      resetAt: new Date(resetMs).toISOString(),
    },
  };
}

function mergeQuotaCandidate(out, candidate) {
  if (!candidate) return;
  const key = `${candidate.snap.modelPool}:${candidate.snap.windowKind}`;
  const prev = out.get(key);
  if (
    !prev ||
    candidate.sampledAtMs > prev.sampledAtMs ||
    (candidate.sampledAtMs === prev.sampledAtMs && candidate.snap.remainingPercent < prev.snap.remainingPercent)
  ) {
    out.set(key, candidate);
  }
}

export function parseQuotaSnapshotsFromBridge(data, nowMs) {
  return [...parseQuotaCandidatesFromBridge(data, nowMs).values()].map((item) => item.snap);
}

function parseQuotaCandidatesFromBridge(data, nowMs) {
  const out = new Map();
  if (!data || typeof data !== "object") return out;
  const fallbackTs = parseTimestampMs(data.sampledAt ?? data.sampledAtMs ?? data.ts ?? data.updatedAt) ?? nowMs;
  if (!Number.isFinite(fallbackTs) || nowMs - fallbackTs > QUOTA_FILE_MAX_AGE_MS || fallbackTs > nowMs + 120_000) {
    return out;
  }

  const add = (key, raw) => {
    mergeQuotaCandidate(out, normalizeQuotaCandidate(key, raw, fallbackTs, nowMs, QUOTA_FILE_MAX_AGE_MS));
  };

  if (Array.isArray(data.quota)) {
    for (const item of data.quota) add(item?.key || item?.bucketId || item?.id || "", item);
  } else if (data.quota && typeof data.quota === "object") {
    for (const [k, v] of Object.entries(data.quota)) add(k, v);
  }
  if (Array.isArray(data.buckets)) {
    for (const item of data.buckets) add(item?.bucketId || item?.key || item?.id || "", item);
  }
  return out;
}

export function collectPowertoolsQuota(targets, nowMs) {
  return [...collectPowertoolsQuotaCandidates(targets, nowMs).values()].map((item) => item.snap);
}

function collectPowertoolsQuotaCandidates(targets, nowMs) {
  const out = new Map();
  const maxAgeMs = QUOTA_FILE_MAX_AGE_MS * 2;
  for (const { dir } of targets) {
    const ptDir = join(dir, "plugin_data", "agy-powertools");

    const accountsData = readJsonSafe(join(ptDir, "accounts.json"));
    const accountList = Array.isArray(accountsData?.accounts) ? accountsData.accounts : [];
    const activeAccount =
      (accountsData?.activeId ? accountList.find((a) => a?.id === accountsData.activeId) : null) ||
      accountList
        .filter((a) => Array.isArray(a?.groups) && a.groups.length > 0)
        .sort((a, b) => (Number(b?.syncedAtMs) || 0) - (Number(a?.syncedAtMs) || 0))[0] ||
      null;
    if (activeAccount && Array.isArray(activeAccount.groups)) {
      const accountTs = parseTimestampMs(activeAccount.syncedAtMs ?? activeAccount.updatedAt) ?? nowMs;
      for (const group of activeAccount.groups) {
        const displayName = String(group?.displayName || "");
        for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
          const combinedKey = `${displayName} ${String(bucket?.bucketId || bucket?.id || "")}`.trim();
          mergeQuotaCandidate(out, normalizeQuotaCandidate(combinedKey, bucket, accountTs, nowMs, maxAgeMs));
        }
      }
    }

    const samples = readJsonSafe(join(ptDir, "quota-samples.json"));
    if (Array.isArray(samples)) {
      for (const s of samples) {
        if (!s || s.active === false) continue;
        const sampleKey = typeof s.bucketId === "string" ? s.bucketId : typeof s.id === "string" ? s.id : "";
        if (!sampleKey) continue;
        const sampleTs = parseTimestampMs(s.lastAt ?? s.updatedAt ?? s.sampledAtMs) ?? nowMs;
        mergeQuotaCandidate(out, normalizeQuotaCandidate(sampleKey, s, sampleTs, nowMs, maxAgeMs));
      }
    }
  }
  return out;
}

async function readHiddenToken(promptText) {
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  process.stderr.write(promptText);
  return new Promise((resolveToken, rejectToken) => {
    const stdin = process.stdin;
    let buf = "";
    const cleanup = () => {
      try {
        stdin.setRawMode(false);
      } catch {
        // Ignore
      }
      stdin.pause();
      stdin.removeListener("data", onData);
    };
    const onData = (chunk) => {
      const text = chunk.toString("utf8");
      for (const ch of text) {
        if (ch === "\u0003") {
          cleanup();
          process.stderr.write("\n");
          rejectToken(new Error("已取消输入"));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolveToken(buf.trim());
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          buf = buf.slice(0, -1);
        } else {
          buf += ch;
        }
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

function parseArgs(argv) {
  const cmd = argv[0] || "help";
  const positionals = [];
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else if (arg === "--quiet" || arg === "-q") {
      flags.quiet = true;
    } else if (arg === "--dry-run") {
      flags.dryRun = true;
    } else if (arg === "--require-config") {
      flags.requireConfig = true;
    } else if (arg === "--token-stdin") {
      flags.tokenStdin = true;
    } else if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else if (i + 1 < argv.length) {
        flags[arg.slice(2)] = argv[++i];
      } else {
        flags[arg.slice(2)] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { cmd, positionals, flags };
}

async function runSync(config, configPath, flags) {
  const nowMs = Date.now();
  const days = Math.max(1, Math.min(30, Number(flags.days || config.lookbackDays || DEFAULT_LOOKBACK_DAYS) || DEFAULT_LOOKBACK_DAYS));
  const source = ["cli", "desktop", "both"].includes(flags.source) ? flags.source : (config.source || "both");
  const targets = resolveAntigravityTargets(source);

  const explicitQuotaFile = flags["quota-file"] || config.quotaFile;
  const bridgePaths = explicitQuotaFile ? [explicitQuotaFile] : defaultQuotaBridgePaths();
  const mergedQuotaMap = collectPowertoolsQuotaCandidates(targets, nowMs);
  for (const quotaFile of bridgePaths) {
    const bridgeData = explicitQuotaFile ? readJsonSafe(quotaFile) : readSafeBridgeJson(quotaFile);
    const candidates = parseQuotaCandidatesFromBridge(bridgeData, nowMs);
    for (const candidate of candidates.values()) {
      mergeQuotaCandidate(mergedQuotaMap, candidate);
    }
  }
  const quota = [...mergedQuotaMap.values()].map((item) => item.snap);
  const hasArgonPool = quota.some((q) => q.modelPool === "argon");

  const pricingDir = join(dirname(configPath), "pricing-cache");
  const rates = createPricingStore(pricingDir).get().rates;
  const scanCachePath = flags.dryRun ? "" : join(dirname(configPath), "scan-cache.json");

  const { buckets, scannedDbs, cachedDbs, eventsCount } = collectUsageBuckets(targets, {
    // A report replaces whole 15-minute buckets, including its oldest one.
    minTimestampMs: Math.floor((nowMs - days * 86400_000) / BUCKET_MS) * BUCKET_MS,
    maxTimestampMs: nowMs,
    rates,
    hasArgonPool,
    cachePath: scanCachePath,
  });

  const payload = {
    version: 1,
    deviceId: config.deviceId,
    sampledAt: new Date(nowMs).toISOString(),
    quota,
    buckets,
  };

  if (flags.dryRun) {
    console.log(JSON.stringify({
      workbenchUrl: config.workbenchUrl,
      targets: targets.map((t) => t.dir),
      scannedDbs,
      eventsCount,
      bucketsCount: buckets.length,
      quotaCount: quota.length,
      payload,
    }, null, 2));
    return;
  }

  const statePath = defaultStatePath(configPath);
  const prevState = readSyncState(statePath, config);

  let response;
  try {
    response = await fetch(`${config.workbenchUrl}${REPORT_PATH}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    writeSyncState(statePath, {
      version: 1,
      workbenchUrl: config.workbenchUrl,
      deviceId: config.deviceId,
      lastSyncAt: prevState?.lastSyncAt || null,
      lastResult: prevState?.lastResult || null,
      lastError: sanitizeSyncErrorMessage(`无法连接 ${config.workbenchUrl}: ${reason}`),
      lastErrorAt: new Date(nowMs).toISOString(),
    }, configPath);
    if (flags.quiet) {
      return;
    }
    throw new Error(`无法连接 ${config.workbenchUrl}（若当前走 SSH 隧道，请确认隧道已开启）：${reason}`);
  }

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const msg = body?.error || `HTTP ${response.status}`;
    writeSyncState(statePath, {
      version: 1,
      workbenchUrl: config.workbenchUrl,
      deviceId: config.deviceId,
      lastSyncAt: prevState?.lastSyncAt || null,
      lastResult: prevState?.lastResult || null,
      lastError: sanitizeSyncErrorMessage(`上报被工作台拒绝：${msg}`),
      lastErrorAt: new Date(nowMs).toISOString(),
    }, configPath);
    throw new Error(`上报被工作台拒绝：${msg}`);
  }

  // Persist volatile sync metadata separately so background sync never rewrites config.json,
  // never races with concurrent `set-url`, and never spawns extra DPAPI/icacls child processes.
  writeSyncState(statePath, {
    version: 1,
    workbenchUrl: config.workbenchUrl,
    deviceId: config.deviceId,
    lastSyncAt: payload.sampledAt,
    lastResult: {
      bucketsStored: body?.bucketsStored ?? buckets.length,
      quotaUpdated: body?.quotaUpdated ?? quota.length,
    },
    lastError: null,
    lastErrorAt: null,
  }, configPath);

  if (!flags.quiet) {
    console.log(
      `同步成功: 上传 ${buckets.length} 个 15 分钟桶 (扫描 ${scannedDbs} 个库 / 缓存命中 ${cachedDbs} 个 / ${eventsCount} 条请求), 总池快照 ${quota.length} 项 -> ${config.workbenchUrl}`,
    );
  }
}

function installLinuxSystemdTimer(intervalMinutes) {
  if (platform() !== "linux") {
    throw new Error("install-timer 仅用于 Linux systemd；Windows 请运行 sync-win.ps1 -Action install-task");
  }
  const scriptPath = fileURLToPath(import.meta.url);
  const nodePath = process.execPath;
  const unitDir = join(homedir(), ".config", "systemd", "user");
  mkdirSync(unitDir, { recursive: true });
  const servicePath = join(unitDir, "aiw-agy-quota-sync.service");
  const timerPath = join(unitDir, "aiw-agy-quota-sync.timer");

  const quoteSystemdArg = (value) => `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const serviceBody = `[Unit]
Description=AI Workbench Antigravity Shared Quota Sync

[Service]
Type=oneshot
ExecStart=${quoteSystemdArg(nodePath)} ${quoteSystemdArg(scriptPath)} sync --quiet
`;
  const timerBody = `[Unit]
Description=Run AI Workbench Antigravity Shared Quota Sync every ${intervalMinutes} minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=${intervalMinutes}min
RandomizedDelaySec=20s
Persistent=true

[Install]
WantedBy=timers.target
`;
  writeFileSync(servicePath, serviceBody, "utf8");
  writeFileSync(timerPath, timerBody, "utf8");
  execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "inherit" });
  execFileSync("systemctl", ["--user", "enable", "--now", "aiw-agy-quota-sync.timer"], { stdio: "inherit" });
  console.log(`已安装并启用 systemd 用户定时任务（每 ${intervalMinutes} 分钟静默同步一次）。`);
}

async function main() {
  if (!checkSqliteSupport()) {
    console.error("错误: 当前 Node.js 不支持内置 node:sqlite，请安装 Node.js >= 22.13 (https://nodejs.org/)。");
    process.exitCode = 1;
    return;
  }

  const { cmd, positionals, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || cmd === "help" || cmd === "-h" || cmd === "--help") {
    process.stdout.write(HELP);
    return;
  }

  const configPath = defaultConfigPath();

  if (cmd === "self-test") {
    const outPath = String(flags.out || positionals[0] || "").trim();
    const nonce = String(flags.nonce || positionals[1] || "").trim();
    if (!outPath || !nonce) {
      throw new Error("self-test 需要提供输出路径与随机 nonce");
    }
    const rawExists = existsSync(configPath);
    const loaded = rawExists ? loadConfig(configPath) : null;
    if ((rawExists || flags.requireConfig) && (!loaded?.workbenchUrl || !loaded?.token)) {
      throw new Error("本机配对凭据不存在或无法由当前 Windows 用户解密，请确认账号一致或重新配对");
    }
    atomicWriteJson(
      outPath,
      {
        ok: true,
        nonce,
        configLoaded: Boolean(loaded?.token),
        workbenchUrl: loaded?.workbenchUrl || null,
        deviceId: loaded?.deviceId || null,
        pid: process.pid,
        at: new Date().toISOString(),
      },
      { pretty: false, mode: 0o600, dirMode: 0o700 },
    );
    return;
  }

  if (cmd === "setup") {
    const url = normalizeWorkbenchUrl(positionals[0] || flags.url);
    const deviceId = String(flags.device || defaultDeviceId()).trim();
    if (!DEVICE_RE.test(deviceId)) {
      throw new Error("设备标识仅允许字母、数字、点、短横线或下划线（1–64 位）");
    }
    const source = ["cli", "desktop", "both"].includes(flags.source) ? flags.source : "both";
    let token = String(process.env.AIW_SHARED_QUOTA_TOKEN || "").trim();
    if (!token) {
      token = await readHiddenToken("请粘贴在 AI Workbench 网页端生成的上传密钥 (不会回显): ");
    }
    if (!TOKEN_RE.test(token)) {
      throw new Error("上传密钥格式无效，应以 aiw_sq_ 开头（请从「账户与用量 → 共享额度」重新复制）");
    }
    const config = {
      version: 1,
      workbenchUrl: url,
      deviceId,
      source,
      token,
      lookbackDays: DEFAULT_LOOKBACK_DAYS,
      updatedAt: new Date().toISOString(),
    };
    saveConfig(configPath, config);
    console.log(`配对配置已保存至 ${configPath}（设备标识: ${deviceId}）`);
    await runSync(config, configPath, flags);
    return;
  }

  const config = loadConfig(configPath);
  const statePath = defaultStatePath(configPath);
  if (cmd === "status") {
    if (!config) {
      console.log(`尚未配对。配置文件路径: ${configPath}`);
      return;
    }
    const syncState = readSyncState(statePath, config);
    const targets = resolveAntigravityTargets(config.source || "both");
    console.log(`Workbench 地址 : ${config.workbenchUrl}`);
    console.log(`设备标识       : ${config.deviceId}`);
    console.log(`扫描范围       : ${config.source || "both"} (检测到 ${targets.length} 个对话库目录)`);
    for (const t of targets) console.log(`  - ${t.source}: ${t.dir}`);
    console.log(`上次同步       : ${syncState?.lastSyncAt || "尚未成功同步"}`);
    if (syncState?.lastError) {
      console.log(`最近错误       : ${syncState.lastError}${syncState.lastErrorAt ? ` (${syncState.lastErrorAt})` : ""}`);
    }
    console.log(`配置文件       : ${configPath}`);
    return;
  }

  if (cmd === "set-url") {
    if (!config) throw new Error("尚未配对，请先运行 setup");
    const nextUrl = normalizeWorkbenchUrl(positionals[0] || flags.url);
    const updated = { ...config, workbenchUrl: nextUrl, updatedAt: new Date().toISOString() };
    saveConfig(configPath, updated);
    console.log(`Workbench 地址已更新为 ${nextUrl}`);
    await runSync(updated, configPath, flags);
    return;
  }

  if (cmd === "sync") {
    if (!config?.workbenchUrl || !config?.token) {
      writeSyncState(statePath, {
        version: 1,
        workbenchUrl: config?.workbenchUrl || "",
        deviceId: config?.deviceId || "",
        lastSyncAt: null,
        lastResult: null,
        lastError: "尚未完成配对或当前 Windows 用户无法解密本机凭据",
        lastErrorAt: new Date().toISOString(),
      }, configPath);
      if (flags.quiet) return;
      throw new Error("尚未完成配对，请先运行 setup");
    }
    await runSync(config, configPath, flags);
    return;
  }

  if (cmd === "install-timer") {
    const mins = Math.max(2, Math.min(120, Math.round(Number(flags.interval || 5) || 5)));
    installLinuxSystemdTimer(mins);
    return;
  }

  throw new Error(`未知命令: ${cmd}（运行 --help 查看用法）`);
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isEntrypoint) {
  main().catch((error) => {
    console.error(`错误: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
