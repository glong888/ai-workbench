import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { closeIdentity, setLogin } from "@/db/identity";
import {
  isSiteAdmin,
  maskApiKey,
  pruneSiteAiCache,
  readAllUsersTodayAiCalls,
  readTodaySiteAiSummary,
  readUserDailyAiCalls,
  resolveSiteAiConfig,
  saveSiteAiConfig,
} from "@/db/site-ai";
import { SITE_AI_PRESETS, suggestedImportTarget } from "@/lib/site-ai-presets";
import {
  buildChatCompletionsUrl,
  callSiteAiJson,
  extractJsonFromModelText,
  SiteAiError,
  testSiteAiConnection,
} from "@/lib/site-ai";

let tempDir = "";
const prevEnv: Record<string, string | undefined> = {};
const envKeys = [
  "AIW_DATA_DIR",
  "AIW_MASTER_KEY",
  "AIW_ADMIN_USER_IDS",
  "AIW_SITE_AI_BASE_URL",
  "AIW_SITE_AI_API_KEY",
  "AIW_SITE_AI_MODEL",
  "AIW_SITE_AI_DAILY_LIMIT",
];

beforeEach(async () => {
  for (const key of envKeys) prevEnv[key] = process.env[key];
  tempDir = mkdtempSync(join(tmpdir(), "aiw-site-ai-"));
  process.env.AIW_DATA_DIR = tempDir;
  process.env.AIW_MASTER_KEY = randomBytes(32).toString("base64");
  delete process.env.AIW_ADMIN_USER_IDS;
  delete process.env.AIW_SITE_AI_BASE_URL;
  delete process.env.AIW_SITE_AI_API_KEY;
  delete process.env.AIW_SITE_AI_MODEL;
  delete process.env.AIW_SITE_AI_DAILY_LIMIT;
  closeIdentity();
  await setLogin("owner", "owner-pass-123");
  await setLogin("member", "member-pass-123");
});

afterEach(() => {
  closeIdentity();
  for (const key of envKeys) {
    if (prevEnv[key] === undefined) delete process.env[key];
    else process.env[key] = prevEnv[key];
  }
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("site-ai helpers", () => {
  it("normalizes OpenAI-compatible base URLs across providers", () => {
    expect(buildChatCompletionsUrl("https://api.openai.com")).toBe("https://api.openai.com/v1/chat/completions");
    expect(buildChatCompletionsUrl("https://api.deepseek.com/v1")).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(buildChatCompletionsUrl("https://open.bigmodel.cn/api/paas/v4/")).toBe("https://open.bigmodel.cn/api/paas/v4/chat/completions");
    expect(buildChatCompletionsUrl("https://relay.example.com/v1/chat/completions")).toBe("https://relay.example.com/v1/chat/completions");
  });

  it("extracts JSON from fenced, trailing-comma, and thinking-wrapped responses", () => {
    expect(extractJsonFromModelText("<think>reasoning</think>\n```json\n{\"ok\":true,\"items\":[1,2,]}\n```")).toEqual({
      ok: true,
      items: [1, 2],
    });
    expect(extractJsonFromModelText("Here is the JSON:\n{\"score\":95,}\nDone.")).toEqual({ score: 95 });
    expect(extractJsonFromModelText("internal notes</think>\n```json\n{\"headline\":\"ready\"}")).toEqual({ headline: "ready" });
  });

  it("checks admin role and masks API keys safely", () => {
    expect(isSiteAdmin(1)).toBe(true);
    expect(isSiteAdmin(2)).toBe(false);
    process.env.AIW_ADMIN_USER_IDS = "1, 2";
    expect(isSiteAdmin(2)).toBe(true);
    expect(maskApiKey("sk-1234567890abcd")).toBe("sk-1…abcd");
    expect(maskApiKey("short")).toBe("••••");
    expect(SITE_AI_PRESETS.length).toBeGreaterThanOrEqual(5);
    expect(suggestedImportTarget("glmcoding", null)).toMatchObject({
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      defaultModel: "glm-4-flash",
    });
    expect(suggestedImportTarget("sub2api", "https://relay.example.com")).toMatchObject({
      baseUrl: "https://relay.example.com/v1",
    });
  });
});

describe("site-ai config, quota, and cache", () => {
  it("falls back to env vars and overrides with encrypted DB config", () => {
    expect(resolveSiteAiConfig().enabled).toBe(false);
    process.env.AIW_SITE_AI_BASE_URL = "https://api.deepseek.com/v1";
    process.env.AIW_SITE_AI_API_KEY = "sk-env-secret-1234";
    process.env.AIW_SITE_AI_MODEL = "deepseek-chat";
    const envCfg = resolveSiteAiConfig();
    expect(envCfg.source).toBe("env");
    expect(envCfg.enabled).toBe(true);
    expect(envCfg.apiKey).toBe("sk-env-secret-1234");

    saveSiteAiConfig(1, {
      enabled: true,
      baseUrl: "https://relay.example.com/v1",
      apiKey: "sk-db-secret-9999",
      model: "gpt-4o-mini",
      dailyUserLimit: 5,
    });
    const dbCfg = resolveSiteAiConfig();
    expect(dbCfg.source).toBe("db");
    expect(dbCfg.apiKey).toBe("sk-db-secret-9999");
    expect(dbCfg.apiKeyHint).toBe("sk-d…9999");

    // Saving without apiKey preserves the stored secret.
    saveSiteAiConfig(1, {
      enabled: true,
      baseUrl: "https://relay.example.com/v1",
      model: "gpt-4.1-mini",
      dailyUserLimit: 3,
    });
    const preserved = resolveSiteAiConfig();
    expect(preserved.apiKey).toBe("sk-db-secret-9999");
    expect(preserved.model).toBe("gpt-4.1-mini");
    expect(preserved.dailyUserLimit).toBe(3);
  });

  it("enforces daily quotas and serves cached responses without extra calls", async () => {
    saveSiteAiConfig(1, {
      enabled: true,
      baseUrl: "https://relay.example.com/v1",
      apiKey: "sk-test-secret-0001",
      model: "test-model",
      dailyUserLimit: 2,
    });

    let fetchCount = 0;
    const mockFetch = async () => {
      fetchCount += 1;
      return {
        status: 200,
        text: JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ headline: `plan-${fetchCount}` }) } }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
      };
    };

    const schema = z.object({ headline: z.string() });
    const first = await callSiteAiJson({
      userId: 2,
      feature: "advisor",
      systemPrompt: "sys",
      userPrompt: "u1",
      schema,
      cacheKey: "same-key",
      cacheTtlMs: 60_000,
      fetchImpl: mockFetch,
    });
    expect(first.cached).toBe(false);
    expect(first.data.headline).toBe("plan-1");
    expect(first.remainingToday).toBe(1);

    // Cache hit should NOT consume quota or invoke fetch.
    const second = await callSiteAiJson({
      userId: 2,
      feature: "advisor",
      systemPrompt: "sys",
      userPrompt: "u1",
      schema,
      cacheKey: "same-key",
      cacheTtlMs: 60_000,
      fetchImpl: mockFetch,
    });
    expect(second.cached).toBe(true);
    expect(second.data.headline).toBe("plan-1");
    expect(fetchCount).toBe(1);
    expect(readTodaySiteAiSummary()).toMatchObject({ totalCalls: 1, attempts: 1, retries: 0, failedOperations: 0 });
    expect(readUserDailyAiCalls(2)).toBe(1);

    // Second uncached call consumes last slot.
    await callSiteAiJson({
      userId: 2,
      feature: "extract",
      systemPrompt: "sys",
      userPrompt: "u2",
      schema,
      fetchImpl: mockFetch,
    });
    expect(readUserDailyAiCalls(2)).toBe(2);
    expect(readAllUsersTodayAiCalls()[2]).toBe(2);
    expect(readTodaySiteAiSummary().totalCalls).toBe(2);

    // Third uncached call hits quota limit.
    await expect(
      callSiteAiJson({
        userId: 2,
        feature: "extract",
        systemPrompt: "sys",
        userPrompt: "u3",
        schema,
        fetchImpl: mockFetch,
      }),
    ).rejects.toMatchObject({ status: 429, code: "quota" });

    // Connectivity probe works independently.
    const probe = await testSiteAiConnection(undefined, async () => ({
      status: 200,
      text: JSON.stringify({ choices: [{ message: { content: "{\"ok\":true}" } }] }),
    }));
    expect(probe.ok).toBe(true);
    expect(readTodaySiteAiSummary()).toMatchObject({
      totalCalls: 2, attempts: 3, retries: 0, failedOperations: 0,
      byFeature: { test: { calls: 0, attempts: 1 } },
    });

    // Cache pruning removes expired entries.
    pruneSiteAiCache(Date.now() + 120_000);
    await expect(
      callSiteAiJson({
        userId: 2,
        feature: "advisor",
        systemPrompt: "sys",
        userPrompt: "u1",
        schema,
        cacheKey: "same-key",
        cacheTtlMs: 60_000,
        fetchImpl: mockFetch,
      }),
    ).rejects.toBeInstanceOf(SiteAiError);
  });

  it("downgrades unsupported response_format, auto-retries transient first-call failures, and never burns quota on failure", async () => {
    saveSiteAiConfig(1, {
      enabled: true,
      baseUrl: "https://relay.example.com/v1",
      apiKey: "sk-test-retry-0001",
      model: "thinking-model",
      dailyUserLimit: 3,
    });

    const schema = z.object({ headline: z.string().min(2) });

    // Case 1: Provider rejects response_format with HTTP 400 -> auto-downgrades without response_format and succeeds.
    const bodies: Array<Record<string, unknown>> = [];
    const downgradeFetch = async (_url: string, init: RequestInit) => {
      const payload = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(payload);
      if (payload.response_format) {
        return {
          status: 400,
          text: JSON.stringify({ error: { message: "response_format json_object is unsupported by this model" } }),
        };
      }
      return {
        status: 200,
        text: JSON.stringify({ choices: [{ message: { content: "{\"headline\":\"downgraded-ok\"}" } }] }),
      };
    };
    const r1 = await callSiteAiJson({
      userId: 2,
      feature: "advisor",
      systemPrompt: "sys",
      userPrompt: "u1",
      schema,
      cacheKey: "k-downgrade",
      cacheTtlMs: 60_000,
      fetchImpl: downgradeFetch,
    });
    expect(r1.data.headline).toBe("downgraded-ok");
    expect(bodies).toHaveLength(2);
    expect(bodies[0].response_format).toEqual({ type: "json_object" });
    expect(bodies[1].response_format).toBeUndefined();
    expect(readUserDailyAiCalls(2)).toBe(1);

    // Case 2: Attempt 1 returns truncated invalid JSON -> automatic retry succeeds and consumes only 1 quota.
    let attempt = 0;
    const flakyFetch = async () => {
      attempt += 1;
      if (attempt === 1) {
        return {
          status: 200,
          text: JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "{\"headline\":\"cut-off" } }] }),
        };
      }
      return {
        status: 200,
        text: JSON.stringify({
          choices: [{ message: { content: "", reasoning_content: "thinking...\n{\"headline\":\"retry-recovered\"}" } }],
        }),
      };
    };
    const r2 = await callSiteAiJson({
      userId: 2,
      feature: "advisor",
      systemPrompt: "sys",
      userPrompt: "u2",
      schema,
      cacheKey: "k-retry",
      cacheTtlMs: 60_000,
      fetchImpl: flakyFetch,
    });
    expect(r2.data.headline).toBe("retry-recovered");
    expect(attempt).toBe(2);
    expect(readUserDailyAiCalls(2)).toBe(2);

    // Case 3: Total failure (all attempts fail) must NOT consume daily quota.
    const brokenFetch = async () => ({
      status: 502,
      text: JSON.stringify({ error: { message: "upstream bad gateway" } }),
    });
    await expect(
      callSiteAiJson({
        userId: 2,
        feature: "advisor",
        systemPrompt: "sys",
        userPrompt: "u3",
        schema,
        fetchImpl: brokenFetch,
      }),
    ).rejects.toMatchObject({ status: 502, code: "upstream" });
    expect(readUserDailyAiCalls(2)).toBe(2);

    expect(readTodaySiteAiSummary()).toMatchObject({
      totalCalls: 2, attempts: 6, retries: 3, failedOperations: 1,
    });
    // Case 4: bypassCache forces fresh generation instead of returning stale cache.
    let freshCalls = 0;
    const r3 = await callSiteAiJson({
      userId: 2,
      feature: "advisor",
      systemPrompt: "sys",
      userPrompt: "u1",
      schema,
      cacheKey: "k-downgrade",
      cacheTtlMs: 60_000,
      bypassCache: true,
      fetchImpl: async () => {
        freshCalls += 1;
        return {
          status: 200,
          text: JSON.stringify({ choices: [{ message: { content: "{\"headline\":\"fresh-bypass\"}" } }] }),
        };
      },
    });
    expect(freshCalls).toBe(1);
    expect(r3.cached).toBe(false);
    expect(r3.data.headline).toBe("fresh-bypass");
    expect(readUserDailyAiCalls(2)).toBe(3);
  });

  it("reserves quota before dispatch so parallel or unusable replies cannot exceed the paid limit", async () => {
    saveSiteAiConfig(1, {
      enabled: true,
      baseUrl: "https://relay.example.com/v1",
      apiKey: "sk-test-parallel-01",
      model: "test-model",
      dailyUserLimit: 2,
    });
    const schema = z.object({ headline: z.string() });
    let paid = 0;
    const call = (userId: number, content: string) => callSiteAiJson({
      userId,
      feature: "extract",
      systemPrompt: "sys",
      userPrompt: "u",
      schema,
      fetchImpl: async () => {
        paid += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return {
          status: 200,
          text: JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }),
        };
      },
    });

    const parallel = await Promise.allSettled(Array.from({ length: 10 }, () => call(2, "{\"headline\":\"ok\"}")));
    expect(parallel.filter(({ status }) => status === "fulfilled")).toHaveLength(2);
    expect(paid).toBe(2);
    expect(readUserDailyAiCalls(2)).toBe(2);

    // Unusable and empty replies are billed upstream, so each request keeps its slot (one retry allowed).
    for (const [userId, content] of [[3, "not json"], [4, ""]] as const) {
      paid = 0;
      const failing = await Promise.allSettled(Array.from({ length: 10 }, () => call(userId, content)));
      expect(failing.every(({ status }) => status === "rejected")).toBe(true);
      expect(paid).toBe(4);
      expect(readUserDailyAiCalls(userId)).toBe(2);
    }
    expect(readTodaySiteAiSummary()).toMatchObject({ totalCalls: 6, attempts: 10, retries: 4, failedOperations: 4, inputTokens: 1000, outputTokens: 100 });
  });
});
