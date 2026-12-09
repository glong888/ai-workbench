import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as signIn } from "@/app/api/auth/login/route";
import { GET as downloadSilentFix } from "@/app/api/connectors/silent-fix/download/route";
import { closeDb } from "@/db/client";
import { closeIdentity, setLogin } from "@/db/identity";
import { buildWindowsSilentFixScript, collectWindowsSilentFixFiles } from "@/lib/windows-silent-fix";

const origin = "http://127.0.0.1:3100";
const password = "fixture-only-password";
let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "aiw-silent-fix-"));
  vi.stubEnv("AIW_DATA_DIR", workDir);
});

afterEach(() => {
  closeIdentity();
  closeDb();
  vi.unstubAllEnvs();
  rmSync(workDir, { recursive: true, force: true });
});

function makeReq(path: string, options: { method?: string; cookie?: string; body?: object } = {}) {
  return new Request(origin + path, {
    method: options.method,
    headers: {
      host: "127.0.0.1:3100",
      origin,
      cookie: options.cookie ?? "",
      "content-type": "application/json",
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

async function loginCookie(username: string): Promise<string> {
  await setLogin(username, password);
  const res = await signIn(makeReq("/api/auth/login", { method: "POST", body: { username, password } }));
  expect(res.status).toBe(200);
  const raw = res.headers.get("set-cookie") ?? "";
  return raw.split(";")[0];
}

describe("Windows zero-popup silent sync architecture", () => {
  it("hides all Windows child processes in sync.mjs and decouples sync-state.json from config.json", () => {
    const syncMjs = readFileSync(join(process.cwd(), "scripts/agy-quota-sync/sync.mjs"), "utf8");

    // All Windows execFileSync calls (powershell.exe / icacls.exe) must explicitly pass windowsHide: true.
    const psExecMatches = [...syncMjs.matchAll(/execFileSync\(\s*(?:ps|"icacls\.exe")[\s\S]*?\}\s*,?\s*\)/g)];
    expect(psExecMatches.length).toBeGreaterThanOrEqual(5);
    for (const m of psExecMatches) {
      expect(m[0]).toContain("windowsHide: true");
    }
    expect(syncMjs).toContain('"-WindowStyle", "Hidden"');
    expect(syncMjs).toContain("isDefaultWindowsConfigDir");
    expect(syncMjs).toContain("lockWindowsFile");
    expect(syncMjs).toContain("Microsoft.PowerShell.Security.psd1");
    expect(syncMjs).toContain("PS_DESKTOP_SECURITY_IMPORT");

    // End-to-end execution of sync.mjs self-test, quiet sync failure state persistence, and status output.
    const cfgDir = mkdtempSync(join(tmpdir(), "aiw-agy-e2e-"));
    try {
      const cfgPath = join(cfgDir, "config.json");
      const xdgConfigHome = join(cfgDir, "xdg-cfg");
      const fakeToken = `aiw_sq_${"a".repeat(43)}`;
      const initialConfig = JSON.stringify({
        version: 1,
        workbenchUrl: "http://127.0.0.1:1",
        deviceId: "linux-test-host",
        source: "cli",
        token: fakeToken,
        lastSyncAt: "2026-12-08T10:00:00.000Z",
      }, null, 2) + "\n";
      writeFileSync(cfgPath, initialConfig, "utf8");

      // Co-located second pairing literally named "sync-state.json" in the SAME directory must NEVER be touched by config.json!
      const secondCfg = join(cfgDir, "sync-state.json");
      const secondInitial = JSON.stringify({
        version: 1,
        workbenchUrl: "http://127.0.0.1:1",
        deviceId: "coexisting-pair",
        source: "cli",
        token: fakeToken,
      }, null, 2) + "\n";
      writeFileSync(secondCfg, secondInitial, "utf8");

      const baseEnv = {
        ...process.env,
        XDG_CONFIG_HOME: xdgConfigHome,
        ANTIGRAVITY_CLI_DATA_DIR: join(cfgDir, "empty-cli"),
        ANTIGRAVITY_APP_DATA_DIR: join(cfgDir, "empty-desktop"),
      };
      const env1 = { ...baseEnv, AIW_SHARED_QUOTA_CONFIG: cfgPath };
      const env2 = { ...baseEnv, AIW_SHARED_QUOTA_CONFIG: secondCfg };
      const script = join(process.cwd(), "scripts/agy-quota-sync/sync.mjs");

      // 1. Offline self-test writes expected nonce JSON receipt.
      const receiptPath = join(cfgDir, "self-test-out.json");
      const nonce = "nonce1234567890";
      execFileSync(process.execPath, [script, "self-test", receiptPath, nonce, "--require-config"], { env: env1, encoding: "utf8" });
      const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
      expect(receipt.ok).toBe(true);
      expect(receipt.nonce).toBe(nonce);
      expect(receipt.configLoaded).toBe(true);

      // 2. Alternating quiet syncs for both co-located configs NEVER overwrite either config file.
      execFileSync(process.execPath, [script, "sync", "--quiet"], { env: env1, encoding: "utf8" });
      execFileSync(process.execPath, [script, "sync", "--quiet"], { env: env2, encoding: "utf8" });
      expect(readFileSync(cfgPath, "utf8")).toBe(initialConfig);
      expect(readFileSync(secondCfg, "utf8")).toBe(secondInitial);

      // 3. Dedicated state directory isolates each config's status & sanitized errors independently.
      const status1 = execFileSync(process.execPath, [script, "status"], { env: env1, encoding: "utf8" });
      expect(status1).toContain("linux-test-host");
      expect(status1).toContain("2026-12-08T10:00:00.000Z");
      expect(status1).toContain("最近错误");
      expect(status1).not.toContain(fakeToken);

      const status2 = execFileSync(process.execPath, [script, "status"], { env: env2, encoding: "utf8" });
      expect(status2).toContain("coexisting-pair");
      expect(status2).toContain("最近错误");
      expect(status2).not.toContain("2026-12-08T10:00:00.000Z");
      expect(status2).not.toContain(fakeToken);
    } finally {
      rmSync(cfgDir, { recursive: true, force: true });
    }
  });

  it("enforces 3-tier Task Scheduler self-test, PowerShell 5.1 safety, and repair-task across all 5 Windows scripts", () => {
    const scripts = [
      { file: "scripts/agy-quota-sync/sync-win.ps1", slot: "-SlotOffsetMins 0" },
      { file: "scripts/codex-connector.windows.ps1", slot: "Get-StaggeredStartTime $clamped 1" },
      { file: "scripts/workbuddy-connector.windows.ps1", slot: "Get-StaggeredStartTime $clamped 2" },
      { file: "scripts/dsh-connector.windows.ps1", slot: "Get-StaggeredStartTime $clamped 3" },
      { file: "scripts/pi-connector.windows.ps1", slot: "Get-StaggeredStartTime $clamped 4" },
    ];

    for (const item of scripts) {
      const text = readFileSync(join(process.cwd(), item.file), "utf8");
      // Must never use the PowerShell 5.1 mutually-exclusive Split-Path parameter set.
      expect(text).not.toMatch(/Split-Path\s+-LiteralPath\b[^\n]*-Parent/);
      expect(text).toContain(item.slot);
      expect(text).toContain("conhost.exe");
      expect(text).toContain("--headless");
      expect(text).toContain("conhost-headless");
      expect(text).toContain("wscript-js");
      expect(text).toContain("wscript-vbs");
      expect(text).toContain("Write-SilentJsLauncher");
      expect(text).toContain("Write-SilentVbsLauncher");
      expect(text).toContain("Test-TaskBelongsToCurrentUser");
      expect(text).toContain("Get-ExistingTaskIntervalMinutes");
      expect(text).toContain("Wait-SelfTestReceipt");
      expect(text).toContain("-SelfTest-$candNonce");
      expect(text).toContain("$createdProbeTask");
      expect(text).toContain("$existingTask.Definition");
      expect(text).toContain("Invoke-WithInstallLock");
      expect(text).toContain("task-install.lock");
      expect(text).toContain("Get-ScheduledTaskOrNull");
      expect(text).toContain("-2147024894");
      expect(text).toContain("BeforeCommit");
      expect(text).toContain("LauncherRollbackFailed");
      expect(text).toContain("ReplaceMatchingOnly");
      expect(text).toContain("rolledBack");
      expect(text).toContain("repair-task");
      expect(text).toContain("self-test");
      expect(text).toContain("ExecutionTimeLimit = 'PT4M'");
      expect(text).toContain("PreserveSchedule");
      expect(text).toContain("FailClosed");
      if (item.file !== "scripts/agy-quota-sync/sync-win.ps1") {
        expect(text).toContain("Import-WindowsPowerShellSecurityModule");
        expect(text).toContain("Microsoft.PowerShell.Security.psd1");
      }
      // Never swallow arbitrary GetTask() errors as missing task.
      expect(text).not.toMatch(/GetTask\(\$(?:TaskName|taskName)\)\s*\}\s*catch\s*\{\s*\$existingTask\s*=\s*\$null/);

      // Tier 2 JScript launcher must stay independent of conhost.exe.
      const jsFnMatch = text.match(/function Write-SilentJsLauncher[\s\S]*?\r?\n\}/);
      expect(jsFnMatch).toBeTruthy();
      expect(jsFnMatch![0]).not.toContain("conhost");
    }
  });

  it("dynamically builds SHA-256 verified all-in-one silent-fix script and protects its download endpoint", async () => {
    const embedded = await collectWindowsSilentFixFiles();
    const paths = embedded.map((f) => f.path);
    expect(paths).toContain("codex/ai-workbench-codex-quota.ps1");
    expect(paths).toContain("workbuddy/ai-workbench-workbuddy-sync.ps1");
    expect(paths).toContain("dsh/ai-workbench-dsh-sync.ps1");
    expect(paths).toContain("pi/ai-workbench-pi-sync.ps1");
    expect(paths).toContain("agy-quota-sync/sync-win.ps1");
    expect(paths).toContain("agy-quota-sync/sync.mjs");
    expect(paths).toContain("agy-quota-sync/lib/atomic-fs.mjs");
    expect(paths).toContain("agy-quota-sync/lib/database.mjs");

    for (const file of embedded) {
      const buf = Buffer.from(file.b64, "base64");
      expect(createHash("sha256").update(buf).digest("hex")).toBe(file.sha256);
      if (file.path.endsWith(".ps1")) {
        // Every embedded PowerShell script must carry a UTF-8 BOM for PowerShell 5.1.
        expect(buf[0]).toBe(0xef);
        expect(buf[1]).toBe(0xbb);
        expect(buf[2]).toBe(0xbf);
      }
    }

    const bundle = await buildWindowsSilentFixScript();
    const expectedSha = createHash("sha256").update(bundle).digest("hex");
    expect(bundle[0]).toBe(0xef);
    expect(bundle[1]).toBe(0xbb);
    expect(bundle[2]).toBe(0xbf);
    const bundleText = bundle.subarray(3).toString("utf8");
    expect(bundleText).toContain("-Action', 'repair-task'");
    expect(bundleText).toContain("Get-BytesSha256Hex");
    expect(bundleText).toContain("WaitForExit(120000)");
    expect(bundleText).toContain("Assert-TrustedPrivateDir");
    expect(bundleText).toContain("LocalApplicationData");
    expect(bundleText).toContain("AreAccessRulesProtected");
    expect(bundleText).toContain("ReparsePoint");
    expect(bundleText).toContain("0x500D0156");
    expect(bundleText).toContain("0x100D0040");
    expect(bundleText).toContain("Microsoft.PowerShell.Security.psd1");
    expect(bundleText).not.toContain("[IO.Path]::GetTempPath()");

    const bannerSrc = readFileSync(join(process.cwd(), "src/components/WindowsSilentFixBanner.tsx"), "utf8");
    expect(bannerSrc).toContain("LocalApplicationData");
    expect(bannerSrc).toContain("AreAccessRulesProtected");
    expect(bannerSrc).toContain("ReparsePoint");
    expect(bannerSrc).toContain("0x500D0156");
    expect(bannerSrc).toContain("0x100D0040");
    expect(bannerSrc).toContain("Microsoft.PowerShell.Security.psd1");
    expect(bannerSrc).not.toContain("[IO.Path]::GetTempPath()");

    // All copyable PowerShell commands with Read-Host must be wrapped in a single `& { ... }`
    // scriptblock with every line well below the 1022-char Windows ReadConsoleW (no-PSReadLine) limit,
    // so PowerShell 5.1 buffers until closing `}` and never feeds subsequent lines into Read-Host.
    const pastePages = [
      "src/components/WindowsSilentFixBanner.tsx",
      "src/app/(workbench)/ai/codex-connector/page.tsx",
      "src/app/(workbench)/ai/workbuddy-connector/page.tsx",
      "src/app/(workbench)/ai/dsh-connector/page.tsx",
      "src/app/(workbench)/ai/pi-connector/page.tsx",
    ];
    for (const rel of pastePages) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      const blockMatch = src.match(/return \[\s*\n([\s\S]*?)\n\s*\]\.join\("\\n"\);/);
      expect(blockMatch, `${rel} should return a multi-line scriptblock`).toBeTruthy();
      const lines = [...blockMatch![1].matchAll(/`([^`]*)`/g)].map((m) => m[1]);
      expect(lines[0]).toBe("& {");
      expect(lines[lines.length - 1]).toBe("}");
      expect(src).toContain("ExpandEnvironmentVariables");
      expect(src).not.toContain("OneDrive");
      // Every pasted line must stay well under the 1022-char ReadConsoleW limit (even with realistic args).
      const worstArgs = "-Action setup -Mode local -WorkbenchUrl 'https://ai.ximulong.cn' -ClearAllowProviders -ForceRePair";
      const worstSha = "a".repeat(64);
      for (const rawLine of lines) {
        const expanded = rawLine
          .replace("${args}", worstArgs)
          .replace("${providerArg}", " -AllowProviders ($allowProviders -join ',')")
          .replace("${expectedSha256}", worstSha);
        expect(expanded.length, `${rel} line exceeds safe ReadConsoleW limit: ${expanded.slice(0, 60)}`).toBeLessThan(500);
        expect(expanded.trimStart()).not.toMatch(/^(?:else|finally|catch)\b/);
      }
      if (rel.includes("dsh-connector") || rel.includes("pi-connector")) {
        expect(src).toContain("$allowProviders = @(");
        expect(src).toContain("-AllowProviders ($allowProviders -join ',')");
      }
    }

    // Unauthenticated download & metadata requests are blocked (401).
    const unauth = await downloadSilentFix(makeReq("/api/connectors/silent-fix/download"));
    expect(unauth.status).toBe(401);
    const unauthMeta = await downloadSilentFix(makeReq("/api/connectors/silent-fix/download?meta=1"));
    expect(unauthMeta.status).toBe(401);

    // Authenticated metadata returns exact SHA-256 hash.
    const cookie = await loginCookie("alice");
    const metaRes = await downloadSilentFix(makeReq("/api/connectors/silent-fix/download?meta=1", { cookie }));
    expect(metaRes.status).toBe(200);
    expect(metaRes.headers.get("cache-control")).toContain("no-store");
    const metaJson = (await metaRes.json()) as { filename: string; sha256: string };
    expect(metaJson.filename).toBe("ai-workbench-fix-silent-sync.ps1");
    expect(metaJson.sha256).toBe(expectedSha);

    // Authenticated download returns the BOM-prefixed repair script matching the SHA-256 header.
    const authed = await downloadSilentFix(makeReq("/api/connectors/silent-fix/download", { cookie }));
    expect(authed.status).toBe(200);
    expect(authed.headers.get("content-disposition")).toContain("ai-workbench-fix-silent-sync.ps1");
    expect(authed.headers.get("x-content-type-options")).toBe("nosniff");
    expect(authed.headers.get("cache-control")).toContain("no-store");
    expect(authed.headers.get("x-aiw-script-sha256")).toBe(expectedSha);
    const downloaded = Buffer.from(await authed.arrayBuffer());
    expect(downloaded.equals(bundle)).toBe(true);
  });
});
