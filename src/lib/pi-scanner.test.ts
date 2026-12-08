import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolvePiAgentDir, scanPiDirectory } from "@/lib/pi-scanner";

const tempDirs: string[] = [];

function makeTempAgentDir() {
  const dir = mkdtempSync(join(tmpdir(), "aiw-pi-scan-"));
  tempDirs.push(dir);
  const projectDir = join(dir, "sessions", "--D--work-demo--");
  mkdirSync(projectDir, { recursive: true });
  return { dir, projectDir };
}

interface AssistantOpts {
  timestampMs: number;
  provider: string;
  model: string;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  costUsd?: number;
}

function writeSession(projectDir: string, sessionId: string, messages: AssistantOpts[], extraLines: string[] = []) {
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date(messages[0]?.timestampMs ?? Date.now()).toISOString(), cwd: "D:\\work\\demo" }),
    ...extraLines,
    ...messages.map((m, index) => JSON.stringify({
      type: "message",
      id: `entry-${index}`,
      parentId: index === 0 ? null : `entry-${index - 1}`,
      timestamp: new Date(m.timestampMs).toISOString(),
      message: {
        role: "assistant",
        api: "openai-completions",
        provider: m.provider,
        model: m.model,
        usage: {
          input: m.input,
          output: m.output,
          cacheRead: m.cacheRead ?? 0,
          cacheWrite: m.cacheWrite ?? 0,
          totalTokens: m.input + m.output + (m.cacheRead ?? 0) + (m.cacheWrite ?? 0),
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: m.costUsd ?? 0, totalFromProvider: false },
        },
        stopReason: "stop",
        timestamp: m.timestampMs,
      },
    })),
  ];
  writeFileSync(join(projectDir, `2026-12-08T00-00-00-000Z_${sessionId}.jsonl`), lines.join("\n") + "\n", "utf8");
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const NOW = new Date("2026-12-08T12:00:00+08:00");

describe("pi session scanner", () => {
  it("aggregates assistant usage by Beijing date, provider and model", async () => {
    const { dir, projectDir } = makeTempAgentDir();
    writeSession(projectDir, "s1", [
      // 2026-12-07 23:59 北京时间
      { timestampMs: Date.parse("2026-12-07T15:59:00Z"), provider: "anthropic", model: "claude-sonnet-4-5", input: 100, output: 50, cacheRead: 200, costUsd: 0.01 },
      // 2026-12-08 04:00 北京时间（UTC 仍是 12-07）
      { timestampMs: Date.parse("2026-12-07T20:00:00Z"), provider: "anthropic", model: "claude-sonnet-4-5", input: 300, output: 100, cacheRead: 400, cacheWrite: 20, costUsd: 0.02 },
      { timestampMs: Date.parse("2026-12-08T01:00:00Z"), provider: "openai", model: "gpt-5.2", input: 10, output: 5 },
    ], [
      JSON.stringify({ type: "message", id: "u1", timestamp: "2026-12-08T01:00:00Z", message: { role: "user", content: "hello", timestamp: Date.parse("2026-12-08T01:00:00Z") } }),
      JSON.stringify({ type: "model_change", id: "mc", provider: "anthropic", modelId: "claude-sonnet-4-5" }),
    ]);

    const result = await scanPiDirectory(dir, { now: NOW });
    expect(result.summary.sessionsScanned).toBe(1);
    expect(result.summary.sessionsIncluded).toBe(1);
    expect(result.summary.sessionsIgnored).toBe(0);
    expect(result.rows).toHaveLength(3);

    const day7 = result.rows.find((r) => r.date === "2026-12-07" && r.provider === "anthropic")!;
    expect(day7).toMatchObject({ requests: 1, uncachedInputTokens: 100, cachedInputTokens: 200, outputTokens: 50, totalTokens: 350, estimatedCostUsd: 0.01 });
    const day8 = result.rows.find((r) => r.date === "2026-12-08" && r.provider === "anthropic")!;
    expect(day8).toMatchObject({ requests: 1, uncachedInputTokens: 300, cachedInputTokens: 400, cacheWriteTokens: 20, outputTokens: 100, totalTokens: 820, estimatedCostUsd: 0.02 });
    const openai = result.rows.find((r) => r.provider === "openai")!;
    // 自定义渠道缺少定价（cost 为 0）时花费记为未知
    expect(openai.estimatedCostUsd).toBeNull();
    expect(result.summary.estimatedCostWindowUsd).toBe(0.03);
    expect(result.summary.estimatedCostTodayUsd).toBe(0.02);
    expect(result.firstDate).toBe("2026-12-07");

    // 全窗口重扫幂等：重复扫描结果一致
    const again = await scanPiDirectory(dir, { now: NOW });
    expect(again.rows).toEqual(result.rows);
  });

  it("filters providers with the allowlist and reports ignored sessions", async () => {
    const { dir, projectDir } = makeTempAgentDir();
    writeSession(projectDir, "allowed", [
      { timestampMs: Date.parse("2026-12-08T02:00:00Z"), provider: "anthropic", model: "claude-sonnet-4-5", input: 10, output: 5 },
    ]);
    writeSession(projectDir, "relay", [
      { timestampMs: Date.parse("2026-12-08T02:00:00Z"), provider: "my-relay", model: "relay-model", input: 999, output: 999 },
    ]);

    const result = await scanPiDirectory(dir, { now: NOW, allowedProviders: ["anthropic"] });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].provider).toBe("anthropic");
    expect(result.summary.sessionsIncluded).toBe(1);
    expect(result.summary.sessionsIgnored).toBe(1);
    expect(result.summary.allowedProviders).toEqual(["anthropic"]);
    expect(result.summary.ignoredProviders).toEqual([{ provider: "my-relay", sessions: 1 }]);
  });

  it("drops messages outside the lookback window and in the future", async () => {
    const { dir, projectDir } = makeTempAgentDir();
    writeSession(projectDir, "mixed", [
      { timestampMs: Date.parse("2026-01-01T00:00:00Z"), provider: "anthropic", model: "old", input: 1, output: 1 },
      { timestampMs: Date.parse("2026-12-08T02:00:00Z"), provider: "anthropic", model: "fresh", input: 2, output: 2 },
      { timestampMs: Date.parse("2026-12-09T00:00:00Z"), provider: "anthropic", model: "future", input: 3, output: 3 },
    ]);
    const result = await scanPiDirectory(dir, { now: NOW });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].model).toBe("fresh");
  });

  it("resolves the agent dir and falls back from ~/.pi style roots", () => {
    const { dir } = makeTempAgentDir();
    expect(resolvePiAgentDir(dir)).toBe(dir);
    const root = mkdtempSync(join(tmpdir(), "aiw-pi-root-"));
    tempDirs.push(root);
    mkdirSync(join(root, "agent", "sessions"), { recursive: true });
    expect(resolvePiAgentDir(root)).toBe(join(root, "agent"));
    expect(() => resolvePiAgentDir(join(root, "missing"))).toThrow(/找不到 Pi Agent 数据目录/);
  });

  it("keeps more than 400 distinct buckets, preserves model case, and rounds cost once", async () => {
    const { dir, projectDir } = makeTempAgentDir();
    const baseTs = Date.parse("2026-12-08T02:00:00Z");
    const messages: AssistantOpts[] = [];
    for (let i = 0; i < 405; i++) {
      messages.push({
        timestampMs: baseTs,
        provider: "anthropic",
        model: `model-${String(i).padStart(3, "0")}`,
        input: 10,
        output: 5,
      });
    }
    messages.push(
      { timestampMs: baseTs, provider: "anthropic", model: "Model-Case", input: 10, output: 5, costUsd: 0.0000004 },
      { timestampMs: baseTs, provider: "anthropic", model: "Model-Case", input: 10, output: 5, costUsd: 0.0000004 },
      { timestampMs: baseTs, provider: "anthropic", model: "Model-Case", input: 10, output: 5, costUsd: 0.0000004 },
      { timestampMs: baseTs, provider: "anthropic", model: "model-case", input: 20, output: 10, costUsd: 0.001 },
    );
    writeSession(projectDir, "many", messages);

    const result = await scanPiDirectory(dir, { now: NOW });
    expect(result.windowStart).toBe("2026-11-08");
    expect(result.windowEnd).toBe("2026-12-08");
    expect(result.rows).toHaveLength(407);
    const upper = result.rows.find((r) => r.model === "Model-Case")!;
    const lower = result.rows.find((r) => r.model === "model-case")!;
    expect(upper.requests).toBe(3);
    expect(upper.estimatedCostUsd).toBe(0.000001);
    expect(lower.requests).toBe(1);
    expect(lower.estimatedCostUsd).toBe(0.001);
  });
});