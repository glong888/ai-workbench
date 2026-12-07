import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { estimateDeepSeekOfficialCostCny, isDeepSeekPeakHourBeijing } from "@/lib/dsh-connector";
import { scanDshDirectory } from "@/lib/dsh-scanner";

const tempDirs: string[] = [];

function makeTempDshHome() {
  const dir = mkdtempSync(join(tmpdir(), "aiw-dsh-scan-"));
  tempDirs.push(dir);
  const sessionsDir = join(dir, "storages", "session_projcache", "sessions");
  mkdirSync(sessionsDir, { recursive: true });
  return { dir, sessionsDir };
}

function writeSessionJson(
  sessionsDir: string,
  sessionId: string,
  opts: {
    createdAt: number;
    lastPromptAt: number | null;
    provider: string | null;
    model: string | null;
    steps: number;
    uncached: number;
    cacheRead: number;
    cacheWrite?: number;
    output: number;
  },
) {
  const payload = {
    version: 7,
    record: {
      identity: { formatVersion: 4, createdAt: opts.createdAt, cwd: "D:\\work\\demo" },
      rows: {
        tokenUsage: {
          ver: 2,
          seq: 10,
          val: {
            totals: {
              uncachedInputTokens: opts.uncached,
              outputTokens: opts.output,
              cacheReadTokens: opts.cacheRead,
              cacheWriteTokens: opts.cacheWrite ?? 0,
            },
            last: null,
          },
        },
        sessionStats: {
          ver: 1,
          seq: 10,
          val: { turns: 5, steps: opts.steps },
        },
        modelSelection: {
          ver: 2,
          seq: 10,
          val: {
            lastUsed: opts.provider && opts.model
              ? { provider: opts.provider, model: opts.model, reasoningEffort: "high" }
              : null,
            pending: null,
          },
        },
        sessionListMetadata: {
          ver: 1,
          seq: 10,
          val: { blank: opts.steps === 0, lastPromptAt: opts.lastPromptAt },
        },
      },
    },
  };
  writeFileSync(join(sessionsDir, `${sessionId}.json`), JSON.stringify(payload), "utf8");
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("DeepSeek official pricing & peak detection", () => {
  it("distinguishes Beijing weekday peak vs off-peak / weekend", () => {
    // 2026-12-07 is Monday
    expect(isDeepSeekPeakHourBeijing(Date.parse("2026-12-07T10:30:00+08:00"))).toBe(true);
    expect(isDeepSeekPeakHourBeijing(Date.parse("2026-12-07T12:30:00+08:00"))).toBe(false);
    expect(isDeepSeekPeakHourBeijing(Date.parse("2026-12-07T15:00:00+08:00"))).toBe(true);
    expect(isDeepSeekPeakHourBeijing(Date.parse("2026-12-07T20:00:00+08:00"))).toBe(false);
    // 2026-12-06 is Sunday
    expect(isDeepSeekPeakHourBeijing(Date.parse("2026-12-06T10:30:00+08:00"))).toBe(false);
  });

  it("calculates flash and pro CNY rates and skips non-official providers", () => {
    const offPeak = Date.parse("2026-12-07T21:00:00+08:00");
    const peak = Date.parse("2026-12-07T10:30:00+08:00");
    // 1M uncached (1元) + 100M cacheRead (2元) + 0.5M output (2元) = 5.00 CNY off-peak, 10.00 CNY peak
    expect(estimateDeepSeekOfficialCostCny("deepseek-official", "deepseek-flash", {
      uncachedInputTokens: 1_000_000,
      cachedInputTokens: 100_000_000,
      outputTokens: 500_000,
    }, offPeak)).toBe(5);
    expect(estimateDeepSeekOfficialCostCny("deepseek-official", "deepseek-flash", {
      uncachedInputTokens: 1_000_000,
      cachedInputTokens: 100_000_000,
      outputTokens: 500_000,
    }, peak)).toBe(10);
    // Non-official provider never gets official CNY pricing
    expect(estimateDeepSeekOfficialCostCny("my-sub2api", "deepseek-flash", {
      uncachedInputTokens: 1_000_000,
      cachedInputTokens: 0,
      outputTokens: 1_000_000,
    }, peak)).toBeNull();
  });
});

describe("scanDshDirectory", () => {
  it("filters to deepseek-official by default and ignores relay providers without double-counting", () => {
    const { dir, sessionsDir } = makeTempDshHome();
    const now = new Date("2026-12-07T21:00:00+08:00");
    const t = Date.parse("2026-12-07T20:00:00+08:00");

    writeSessionJson(sessionsDir, "session-official-1", {
      createdAt: t - 3_600_000,
      lastPromptAt: t,
      provider: "deepseek-official",
      model: "deepseek-flash",
      steps: 10,
      uncached: 500_000,
      cacheRead: 50_000_000,
      output: 250_000,
    });
    writeSessionJson(sessionsDir, "session-relay-1", {
      createdAt: t - 3_600_000,
      lastPromptAt: t,
      provider: "my-sub2api",
      model: "claude-sonnet-4-6",
      steps: 42,
      uncached: 900_000,
      cacheRead: 20_000_000,
      output: 300_000,
    });
    writeSessionJson(sessionsDir, "session-blank", {
      createdAt: t,
      lastPromptAt: null,
      provider: null,
      model: null,
      steps: 0,
      uncached: 0,
      cacheRead: 0,
      output: 0,
    });

    const scan = scanDshDirectory(dir, { now });
    expect(scan.summary.sessionsScanned).toBe(3);
    expect(scan.summary.sessionsIncluded).toBe(1);
    expect(scan.summary.sessionsIgnored).toBe(1);
    expect(scan.summary.ignoredProviders).toEqual([{ provider: "my-sub2api", sessions: 1 }]);
    expect(scan.rows).toHaveLength(1);
    expect(scan.rows[0]).toMatchObject({
      date: "2026-12-07",
      provider: "deepseek-official",
      model: "deepseek-flash",
      requests: 10,
      uncachedInputTokens: 500_000,
      cachedInputTokens: 50_000_000,
      outputTokens: 250_000,
      totalTokens: 50_750_000,
      // off-peak: 0.5*1 + 50*0.02 + 0.25*4 = 0.5 + 1.0 + 1.0 = 2.5
      estimatedCostCny: 2.5,
    });
  });

  it("splits multi-day sessions by watermark delta and prevents relay bleed after mid-session provider switch", () => {
    const { dir, sessionsDir } = makeTempDshHome();
    const day1 = new Date("2026-12-06T20:00:00+08:00");
    const day2Peak = new Date("2026-12-07T10:30:00+08:00");

    // Day 1: official session + relay session
    writeSessionJson(sessionsDir, "session-long", {
      createdAt: Date.parse("2026-12-01T10:00:00+08:00"),
      lastPromptAt: day1.getTime(),
      provider: "deepseek-official",
      model: "deepseek-flash",
      steps: 100,
      uncached: 200_000,
      cacheRead: 10_000_000,
      output: 100_000,
    });
    writeSessionJson(sessionsDir, "session-switch", {
      createdAt: day1.getTime(),
      lastPromptAt: day1.getTime(),
      provider: "my-relay",
      model: "gpt-5",
      steps: 50,
      uncached: 1_000_000,
      cacheRead: 5_000_000,
      output: 200_000,
    });

    const scan1 = scanDshDirectory(dir, { now: day1 });
    expect(scan1.rows).toHaveLength(1);
    expect(scan1.rows[0].date).toBe("2026-12-06");
    expect(scan1.rows[0].requests).toBe(100);

    // Day 2 (Peak): session-long adds +5 steps; session-switch switches from my-relay -> deepseek-official and adds +2 steps
    writeSessionJson(sessionsDir, "session-long", {
      createdAt: Date.parse("2026-12-01T10:00:00+08:00"),
      lastPromptAt: day2Peak.getTime(),
      provider: "deepseek-official",
      model: "deepseek-flash",
      steps: 105,
      uncached: 300_000,
      cacheRead: 11_000_000,
      output: 150_000,
    });
    writeSessionJson(sessionsDir, "session-switch", {
      createdAt: day1.getTime(),
      lastPromptAt: day2Peak.getTime(),
      provider: "deepseek-official",
      model: "deepseek-flash",
      steps: 52,
      uncached: 1_100_000,
      cacheRead: 6_000_000,
      output: 250_000,
    });

    const scan2 = scanDshDirectory(dir, { now: day2Peak, previousState: scan1.nextState });
    expect(scan2.rows).toHaveLength(2);
    // Day 1 stays untouched
    expect(scan2.rows[0]).toMatchObject({ date: "2026-12-06", requests: 100, totalTokens: 10_300_000 });
    // Day 2 gets ONLY the deltas: (5+2)=7 steps, (100k+100k)=200k uncached, (1M+1M)=2M cacheRead, (50k+50k)=100k output
    // Peak cost: (0.2*1 + 2*0.02 + 0.1*4) * 2 = (0.2 + 0.04 + 0.4) * 2 = 1.28 CNY
    expect(scan2.rows[1]).toMatchObject({
      date: "2026-12-07",
      requests: 7,
      uncachedInputTokens: 200_000,
      cachedInputTokens: 2_000_000,
      outputTokens: 100_000,
      totalTokens: 2_300_000,
      estimatedCostCny: 1.28,
    });
  });
});
