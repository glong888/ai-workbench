import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { parseCodexUsage, readCodexUsage } from "@/lib/adapters/codex";
import { inWorkspace } from "@/lib/workspace";

const primary = { usedPercent: 0, windowDurationMins: 300, resetsAt: 1_795_002_362 };
const secondary = { usedPercent: 98.5, windowDurationMins: 10_080, resetsAt: 1_795_540_040 };

it("preserves distinct quota windows and a reported zero credit balance", () => {
  const codex = { limitId: "codex", primary, secondary, credits: { balance: "0.00", unlimited: false }, planType: "plus" };
  const other = { limitName: "Other", primary: { ...primary, windowDurationMins: 60 } };
  const data = parseCodexUsage({ rateLimits: codex, rateLimitsByLimitId: { codex, codex_other: other } }, "pro");
  expect(data).toEqual({
    tier: "plus",
    credits: { balance: "0.00", unlimited: false },
    limits: [
      { id: "codex", name: null, primary: { usedPercent: 0, durationMinutes: 300, resetAt: new Date(primary.resetsAt * 1000).toISOString() }, secondary: { usedPercent: 98.5, durationMinutes: 10_080, resetAt: new Date(secondary.resetsAt * 1000).toISOString() } },
      { id: "codex_other", name: "Other", primary: { usedPercent: 0, durationMinutes: 60, resetAt: new Date(primary.resetsAt * 1000).toISOString() }, secondary: null },
    ],
  });
});

it("preserves missing credits, signed balances and provider-reported unlimited credits", () => {
  expect(parseCodexUsage({ rateLimits: { primary: { usedPercent: "0", resetsAt: 0 }, credits: { balance: null, hasCredits: false } } }, "free"))
    .toEqual({ tier: "free", limits: [], credits: null });
  expect(parseCodexUsage({ rateLimits: { credits: { balance: "-4.25", unlimited: false } } }, null).credits)
    .toEqual({ balance: "-4.25", unlimited: false });
  expect(parseCodexUsage({ rateLimits: { credits: { balance: null, unlimited: true } } }, null).credits)
    .toEqual({ balance: null, unlimited: true });
  expect(() => parseCodexUsage({}, "pro")).toThrow("无法识别的用量数据");
});

it("uses a per-account Codex home and only sends read requests after initialization", async () => {
  const root = mkdtempSync(join(tmpdir(), "aiw-codex-"));
  const home = join(root, "workspaces", "2", "codex", "3");
  const fixture = join(root, "fixture-codex");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "auth.json"), "{}");
  writeFileSync(fixture, `#!${process.execPath}
const assert = require('node:assert/strict');
const readline = require('node:readline');
assert.equal(process.env.CODEX_HOME, ${JSON.stringify(home)});
assert.equal(process.cwd(), process.env.CODEX_HOME);
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.deepEqual(process.argv.slice(2), ['-c', 'cli_auth_credentials_store="file"', 'app-server', '--listen', 'stdio://']);
const methods = ['initialize', 'initialized', 'account/read', 'account/rateLimits/read'];
readline.createInterface({input: process.stdin}).on('line', (line) => {
  const {id, method} = JSON.parse(line);
  assert.equal(method, methods.shift());
  if (method === 'initialized') return;
  const result = method === 'initialize' ? {} : method === 'account/read' ? {account: {type: 'chatgpt', planType: 'pro', email: 'private@example.test'}} : {rateLimits: {primary: ${JSON.stringify(primary)}}};
  console.log(JSON.stringify({id, result}));
});
`, { mode: 0o700 });
  vi.stubEnv("AIW_DATA_DIR", root);
  vi.stubEnv("AIW_CODEX_BIN", fixture);
  vi.stubEnv("OPENAI_API_KEY", "not-for-this-adapter");
  try {
    await expect(readCodexUsage(3)).rejects.toThrow("缺少工作区上下文");
    await expect(inWorkspace(1, () => readCodexUsage(3))).rejects.toThrow("完成 Codex 设备授权");
    await expect(inWorkspace(2, () => readCodexUsage(3))).resolves.toEqual({
      tier: "pro", credits: null, limits: [{ id: "codex", name: null, primary: { usedPercent: 0, durationMinutes: 300, resetAt: new Date(primary.resetsAt * 1000).toISOString() }, secondary: null }],
    });
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
