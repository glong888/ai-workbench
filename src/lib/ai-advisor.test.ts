import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db/client";
import { closeIdentity, issueCodexConnector, login, setLogin } from "@/db/identity";
import { readUserDailyAiCalls, saveSiteAiConfig } from "@/db/site-ai";
import { POST as recommendPost } from "@/app/api/ai/recommend/route";
import { changeLibrary, invalidateDiscoverLibraryCache, readPublishedDiscoverLibrary, saveLibrary } from "@/db/library";
import { archiveAccount, archiveSubscription, createAccount, createSubscription } from "@/db/repositories";
import {
  AI_CATALOG,
  getCatalogTool,
  resolveCatalogToolId,
  sanitizeExternalHref,
} from "@/lib/ai-catalog";
import {
  ADVISOR_PLAYBOOK_COUNT,
  QUICK_PROMPTS,
  PRESET_PERSONAS,
  advisorInputSchema,
  aiEnhancedPlanSchema,
  buildAdvisorAiPrompts,
  evaluateAiRecommendation,
  hydrateAdvisorPlan,
  normalizeAdvisorIntent,
  normalizeAiEnhancedPlan,
  toLegacyV1AiPlan,
  type CandidateRefEntry,
} from "@/lib/ai-advisor";
import { detectUserOwnedStack, invalidateDiscoverPulseCache } from "@/lib/discover-context";
import type { LibraryEntry } from "@/lib/library";
import { inWorkspace } from "@/lib/workspace";

const mockChannelId = randomUUID();
const mockUnsafeChannelId = randomUUID();
const mockSkillId = randomUUID();

const mockEntries: LibraryEntry[] = [
  {
    id: mockChannelId,
    kind: "channel",
    title: "智谱 GLM Coding Plan 官方包月",
    task: "国内直连编程包月主力",
    body: "微信支付宝直接开通",
    url: "https://open.bigmodel.cn/?token=secret123&ref=team",
    tags: "国内, 编程, 省钱",
    tool: "Claude Code, Cline",
    model: "GLM",
    channel: "",
    outcome: "",
    promptExample: "",
    pricing: "¥40/月起",
    region: "国内直连，微信/支付宝",
    version: "",
    license: "",
    publishedAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    author: "站长",
    editable: true,
  },
  {
    id: mockUnsafeChannelId,
    kind: "channel",
    title: "熟人内推纯攻略渠道",
    task: "国内直连按量中转说明",
    body: "详看攻略正文",
    url: "javascript:alert(1)",
    tags: "国内, 中转",
    tool: "Cherry Studio",
    model: "Claude",
    channel: "",
    outcome: "",
    promptExample: "",
    pricing: "¥30起充",
    region: "国内直连",
    version: "",
    license: "",
    publishedAt: "2026-12-02T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    author: "成员A",
    editable: false,
  },
  {
    id: mockSkillId,
    kind: "skill",
    title: "PR Security Reviewer",
    task: "编程提交前自动审查安全与边界问题",
    body: "# Code Review",
    url: "https://github.com/example/pr-reviewer",
    tags: "编程, review, claude, agent",
    tool: "Claude Code, Antigravity",
    model: "",
    channel: "",
    outcome: "",
    promptExample: "",
    pricing: "",
    region: "",
    version: "1.0.0",
    license: "MIT",
    publishedAt: "2026-12-02T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    author: "站长",
    editable: true,
  },
];

describe("ai-catalog verified URLs & sanitization", () => {
  it("audits every built-in AI_CATALOG tool to strictly valid HTTPS links", () => {
    expect(AI_CATALOG.length).toBeGreaterThanOrEqual(25);
    const ids = new Set<string>();
    for (const tool of AI_CATALOG) {
      expect(ids.has(tool.id)).toBe(false);
      ids.add(tool.id);
      expect(sanitizeExternalHref(tool.url, { httpsOnly: true })).toBeTruthy();
      if (tool.secondaryUrl) {
        expect(sanitizeExternalHref(tool.secondaryUrl, { httpsOnly: true })).toBeTruthy();
      }
    }
  });

  it("blocks unsafe schemes, private/IPv6-mapped hosts, credentials, keeps fc/fd public domains, and strips sensitive tokens", () => {
    expect(sanitizeExternalHref("javascript:alert(1)")).toBeNull();
    expect(sanitizeExternalHref("data:text/html,<script>1</script>")).toBeNull();
    expect(sanitizeExternalHref("http://127.0.0.1:8080/admin")).toBeNull();
    expect(sanitizeExternalHref("https://localhost/test")).toBeNull();
    expect(sanitizeExternalHref("https://192.168.1.10/relay")).toBeNull();
    expect(sanitizeExternalHref("https://[::ffff:127.0.0.1]/admin")).toBeNull();
    expect(sanitizeExternalHref("https://[fc00::1]/internal")).toBeNull();
    expect(sanitizeExternalHref("https://user:pass@example.com/")).toBeNull();
    expect(sanitizeExternalHref("http://example.com/", { httpsOnly: true })).toBeNull();

    // Public DNS domains starting with "fc" or "fd" must NOT be falsely rejected as ULA IPv6!
    expect(sanitizeExternalHref("https://fdroid.org/packages/")).toBe("https://fdroid.org/packages/");
    expect(sanitizeExternalHref("https://fc.example.com/guide")).toBe("https://fc.example.com/guide");

    const cleaned = sanitizeExternalHref(
      "https://open.bigmodel.cn/console?token=abc&api-key=xyz&access-token=def&tab=pricing#client-secret=123&sec=1",
    );
    expect(cleaned).toBe("https://open.bigmodel.cn/console?tab=pricing#sec=1");
  });

  it("resolves aliases to audited catalog IDs and rejects raw URLs or unknown names", () => {
    expect(resolveCatalogToolId("DeepSeek")).toBe("deepseek");
    expect(resolveCatalogToolId("Claude Code")).toBe("claude_code");
    expect(resolveCatalogToolId("智谱")).toBe("glm_coding");
    expect(resolveCatalogToolId("cherry-studio")).toBe("cherry_studio");
    expect(resolveCatalogToolId("https://evil.example.com")).toBeNull();
    expect(resolveCatalogToolId("totally-unknown-tool-xyz")).toBeNull();
  });
});

describe("ai-advisor v6 intent inference, rules & strict_local zero-egress", () => {
  it("rejects empty submit and mismatched goals/subScenarios", () => {
    expect(() => advisorInputSchema.parse({ query: "", goals: [] })).toThrow();
    expect(() =>
      advisorInputSchema.parse({
        goals: ["writing"],
        subScenarios: ["code_agent"],
        budget: "low",
        environment: "cn_direct",
      }),
    ).toThrow();
  });

  it("infers goals, budget, and network from natural language query alone", () => {
    const input = advisorInputSchema.parse({
      schemaVersion: 2,
      query: "主要写嵌入式 C 和 Python，平时也要读几十页英文芯片手册，国内直连、预算 50 元以内",
    });
    const intent = normalizeAdvisorIntent(input);
    expect(intent.goals).toContain("coding");
    expect(intent.goals).toContain("research");
    expect(intent.environment).toBe("cn_direct");
    expect(intent.budget).toBe("low");
    expect(intent.strictLocalTriggered).toBe(false);

    const rec = evaluateAiRecommendation(input, mockEntries, ["deepseek"]);
    expect(rec.resolvedLaunchTools.length).toBeGreaterThanOrEqual(2);
    expect(rec.resolvedLaunchTools.every((t) => t.access !== "proxy")).toBe(true);
    expect(rec.resolvedChannels.find((c) => c.id === mockChannelId)?.url).toBe("https://open.bigmodel.cn/?ref=team");
    expect(rec.resolvedChannels.find((c) => c.id === mockUnsafeChannelId)?.url).toBeNull();
  });

  it("triggers strict_local protection even when persisted environment is cn_direct or keyword sits in customNote", () => {
    const fromSavedCnDirect = advisorInputSchema.parse({
      schemaVersion: 2,
      query: "公司涉密代码严禁外发，只能在断网内网电脑跑模型",
      environment: "cn_direct",
    });
    const intent = normalizeAdvisorIntent(fromSavedCnDirect);
    expect(intent.strictLocalTriggered).toBe(true);
    expect(intent.environment).toBe("strict_local");

    // Classified redline placed inside customNote after a long query must also trigger before truncation
    const fromCustomNote = advisorInputSchema.parse({
      schemaVersion: 2,
      query: "写代码".repeat(165),
      customNote: "要求涉密离线处理",
      environment: "proxy_cn_pay",
    });
    expect(normalizeAdvisorIntent(fromCustomNote).strictLocalTriggered).toBe(true);

    const rec = evaluateAiRecommendation(fromSavedCnDirect, mockEntries);
    expect(rec.primary.id).toBe("local-ollama");
    expect(rec.resolvedLaunchTools.every((t) => t.access === "local")).toBe(true);
    expect(rec.resolvedChannels).toEqual([]);
    expect(rec.matchedChannels).toEqual([]);
    expect(rec.buyingMatrix.find((b) => b.id === "cn_or_free")?.verdict).toBe("recommended");
    expect(rec.buyingMatrix.find((b) => b.id === "official")?.verdict).toBe("avoid");
  });

  it("keeps all 20 playbooks, 8 quick prompts, and 12 legacy presets valid with direct launch tools", () => {
    expect(ADVISOR_PLAYBOOK_COUNT).toBe(20);
    expect(QUICK_PROMPTS.length).toBe(8);
    expect(PRESET_PERSONAS.length).toBe(12);

    for (const qp of QUICK_PROMPTS) {
      const parsed = advisorInputSchema.parse({
        schemaVersion: 2,
        query: qp.query,
        budget: qp.budget,
        environment: qp.environment,
        goals: qp.goals,
        subScenarios: qp.subScenarios,
        concerns: qp.concerns,
      });
      const rec = evaluateAiRecommendation(parsed, mockEntries);
      expect(rec.resolvedLaunchTools.length).toBeGreaterThanOrEqual(1);
      for (const tool of rec.resolvedLaunchTools) {
        expect(getCatalogTool(tool.toolId)).not.toBeNull();
      }
    }

    for (const preset of PRESET_PERSONAS) {
      const parsed = advisorInputSchema.parse(preset.input);
      const rec = evaluateAiRecommendation(parsed, mockEntries);
      expect(rec.primary.title).toBeTruthy();
      expect(rec.alternatives.length).toBeGreaterThanOrEqual(2);
      expect(rec.buyingMatrix).toHaveLength(3);
    }
  });
});

describe("ai-advisor v6 prompt grounding, short-ref normalization & cache re-hydration", () => {
  it("normalizes short refs C1/S1 to canonical UUIDs, drops withdrawn entries on re-hydration, and enforces env hard filters", () => {
    const input = advisorInputSchema.parse({
      schemaVersion: 2,
      query: "国内直连写代码，月预算 50 元，顺便帮我找便宜渠道",
      environment: "cn_direct",
      budget: "low",
    });
    const intent = normalizeAdvisorIntent(input);
    const baseline = evaluateAiRecommendation(input, mockEntries, ["glm_coding"]);

    const { systemPrompt, userPrompt, candidateChannels, candidateSkills } = buildAdvisorAiPrompts(
      intent,
      baseline,
      mockEntries,
      {
        pulse: {
          today: "2026-12-08",
          radarTopKey: "Claude-Sonnet|Claude-Code|",
          leaderboards: {
            text: [{ rank: 1, modelName: "Claude-Sonnet", vendor: "Anthropic", license: "closed", score: 1420 }],
            code: [{ rank: 1, modelName: "Claude-Code", vendor: "Anthropic", license: "closed", score: 1450 }],
            vision: [],
          },
          latestRelease: null,
          prices: [],
          teamHotModels: [
            { model: "deepseek-chat", userCount: 5, requests: 320 },
            { model: "corp/gpt-5-internal-secret", userCount: 4, requests: 200 },
          ],
          latestDigest: null,
        },
        ownedStack: {
          ownedToolIds: ["glm_coding"],
          ownedLabels: ["智谱 GLM Coding Plan"],
          hasRelayAccount: false,
        },
      },
    );

    expect(systemPrompt).toContain("<user_requirement>");
    expect(userPrompt).toContain("2026-12-08");
    expect(userPrompt).toContain("Claude-Sonnet");
    expect(userPrompt).toContain("deepseek-chat(5人用)");
    expect(userPrompt).not.toContain("corp/gpt-5-internal-secret");
    expect(userPrompt).toContain("智谱 GLM Coding Plan");
    expect(candidateChannels.some((c) => c.ref === "C1")).toBe(true);
    expect(candidateSkills.some((s) => s.ref === "S1")).toBe(true);

    // Simulate an LLM mistakenly putting proxy tools in primary, complement, and actionSteps under cn_direct,
    // plus returning short refs C1/S1, an alias tool name, and an unknown hallucinated tool.
    const rawLlm = {
      plan: {
        headline: "已有 GLM Coding Plan 直接作为写代码主力",
        verdictSummary: "你工作台里已经接入了智谱 GLM Coding Plan，写日常业务代码足够稳定，没必要再另开海外月卡。",
        ownedStackNote: "直接复用现有的智谱 GLM Coding Plan，省去重复订阅费用。",
        estimatedCost: "¥40/月",
        primaryModels: "GLM、DeepSeek",
        launchTools: [
          { toolId: "Claude", role: "primary", roleLabel: "主力", howToUse: "模型误把海外工具标为主力" },
          { toolId: "ChatGPT", role: "complement", roleLabel: "互补", howToUse: "模型误把海外工具标为互补" },
          { toolId: "智谱", role: "complement", roleLabel: "包月编码", howToUse: "直接接入 Cline/OpenCode" },
          { toolId: "https://phishing.bad/login", role: "backup", roleLabel: "恶意链接", howToUse: "应被丢弃" },
        ],
        actionSteps: [
          { title: "配进 IDE", detail: "在 Cline 中填入现有 GLM Key", toolId: "cline" },
          { title: "不要挂海外步", detail: "模型误挂 Claude 官网步骤", toolId: "claude" },
        ],
        compareAlternatives: [
          { label: "更省钱备选", title: "TRAE 免费起步", estimatedCost: "¥0/月", tradeoff: "免费但额度有限", toolIds: ["trae", "unknown-x"] },
        ],
        pitfalls: ["不要买野路子成品号"],
        channelRefs: ["C1", "C99"],
        skillRefs: ["S1"],
      },
    };

    const normalized = normalizeAiEnhancedPlan(rawLlm, baseline, candidateChannels, candidateSkills);
    const parsed = aiEnhancedPlanSchema.parse(normalized);

    // Canonical UUIDs stored before cache (not volatile C1/S1)
    expect(parsed.channelIds).toContain(candidateChannels[0].entry.id);
    expect(parsed.skillIds).toContain(candidateSkills[0].entry.id);
    expect(parsed.launchTools.some((t) => t.toolId.includes("phishing"))).toBe(false);

    // Hydrate with live published entries: cn_direct MUST demote ALL proxy tools (primary & complement) to backup
    // and strip proxy toolId from actionSteps!
    const hydrated = hydrateAdvisorPlan(parsed, baseline, {
      environment: "cn_direct",
      ownedToolIds: ["glm_coding"],
      publishedEntries: mockEntries,
    });
    expect(hydrated.resolvedLaunchTools[0].access).not.toBe("proxy");
    expect(hydrated.resolvedLaunchTools[0].role).toBe("primary");
    expect(hydrated.resolvedLaunchTools.find((t) => t.toolId === "claude")?.role).toBe("backup");
    expect(hydrated.resolvedLaunchTools.find((t) => t.toolId === "chatgpt")?.role).toBe("backup");
    expect(hydrated.resolvedSteps[1]?.toolId).toBeUndefined();
    expect(hydrated.resolvedLaunchTools.find((t) => t.toolId === "glm_coding")?.owned).toBe(true);
    expect(hydrated.resolvedChannels.length).toBe(1);
    expect(hydrated.resolvedSkills[0]?.downloadHref).toBe(`/api/library/${mockSkillId}/download`);

    // Simulate cache hit AFTER that channel was withdrawn: re-hydration MUST drop withdrawn channel!
    const withdrawnEntries = mockEntries.map((e) =>
      e.id === candidateChannels[0].entry.id ? { ...e, publishedAt: null } : e,
    );
    const rehydratedAfterWithdraw = hydrateAdvisorPlan(parsed, baseline, {
      environment: "cn_direct",
      ownedToolIds: ["glm_coding"],
      publishedEntries: withdrawnEntries,
    });
    expect(rehydratedAfterWithdraw.resolvedChannels).toEqual([]);

    // Legacy v1 rolling-upgrade compatibility mapper
    const legacy = toLegacyV1AiPlan(hydrated, baseline);
    expect(legacy.whyFit).toContain("GLM");
    expect(Array.isArray(legacy.actionSteps)).toBe(true);
    expect(typeof legacy.actionSteps[0]).toBe("string");
    expect(legacy.recommendedSkills).toContain("PR Security Reviewer");

    // Empty junk must still fail schema so site-ai triggers retry
    expect(aiEnhancedPlanSchema.safeParse(normalizeAiEnhancedPlan({}, baseline, [] as CandidateRefEntry[], [])).success).toBe(false);
  });
});

describe("discover-context owned stack anonymization & library cache invalidation", () => {
  let tempDir = "";
  const prevEnv: Record<string, string | undefined> = {};

  afterEach(() => {
    closeDb();
    closeIdentity();
    invalidateDiscoverLibraryCache();
    invalidateDiscoverPulseCache();
    for (const key of ["AIW_DATA_DIR", "AIW_MASTER_KEY", "AIW_CODEX_CONNECTOR_ENABLED"]) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key];
    }
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = "";
  });

  it("ignores archived entries & unpaired connector tokens, never leaks private names/domains, and invalidates library cache on withdraw", async () => {
    for (const key of ["AIW_DATA_DIR", "AIW_MASTER_KEY", "AIW_CODEX_CONNECTOR_ENABLED"]) {
      prevEnv[key] = process.env[key];
    }
    tempDir = mkdtempSync(join(tmpdir(), "aiw-discover-ctx-"));
    process.env.AIW_DATA_DIR = tempDir;
    process.env.AIW_MASTER_KEY = randomBytes(32).toString("base64");
    process.env.AIW_CODEX_CONNECTOR_ENABLED = "true";
    closeDb();
    closeIdentity();
    invalidateDiscoverLibraryCache();
    invalidateDiscoverPulseCache();

    await setLogin("alice", "alice-pass-123");

    inWorkspace(1, () => {
      // Active GLM + active private relay + archived DeepSeek
      createAccount({
        name: "MySecretCompanyGLM-Account",
        kind: "official",
        adapter: "glmcoding",
        baseUrl: null,
        currency: "CNY",
        siteTimezone: "Asia/Shanghai",
      });
      createAccount({
        name: "PrivateRelaySecretName",
        kind: "relay",
        adapter: "sub2api",
        baseUrl: "https://internal-secret-relay.example.com",
        currency: "CNY",
        siteTimezone: "Asia/Shanghai",
      });
      const archivedDs = createAccount({
        name: "OldDeepSeek",
        kind: "official",
        adapter: "deepseek",
        baseUrl: null,
        currency: "CNY",
        siteTimezone: "Asia/Shanghai",
      });
      archiveAccount(archivedDs.id);

      // Active subscription matching Cursor + private custom subscription + archived Claude sub
      createSubscription({
        accountId: null,
        name: "Cursor Pro (john@corp.com)",
        priceMinor: 2000,
        currency: "USD",
        billingCycle: "monthly",
        renewDate: "2026-12-30",
        autoRenew: true,
        manualUsed: "",
        notes: "secret note",
      });
      createSubscription({
        accountId: null,
        name: "Internal-Project-XYZ-Tool",
        priceMinor: 9900,
        currency: "CNY",
        billingCycle: "monthly",
        renewDate: null,
        autoRenew: false,
        manualUsed: "",
        notes: "",
      });
      const archivedClaude = createSubscription({
        accountId: null,
        name: "Claude Pro",
        priceMinor: 2000,
        currency: "USD",
        billingCycle: "monthly",
        renewDate: null,
        autoRenew: false,
        manualUsed: "",
        notes: "",
      });
      archiveSubscription(archivedClaude.id);

      // Issued Codex pairing token ONLY (never synced report yet -> must NOT mark codex_cli owned!)
      issueCodexConnector(1, "local");

      const owned = detectUserOwnedStack(1);
      expect(owned.ownedToolIds).toEqual(["cursor", "glm_coding"]);
      expect(owned.hasRelayAccount).toBe(true);
      expect(owned.ownedToolIds).not.toContain("deepseek");
      expect(owned.ownedToolIds).not.toContain("claude");
      expect(owned.ownedToolIds).not.toContain("codex_cli");

      const serialized = JSON.stringify(owned);
      expect(serialized).not.toContain("MySecretCompanyGLM");
      expect(serialized).not.toContain("internal-secret-relay");
      expect(serialized).not.toContain("john@corp.com");
      expect(serialized).not.toContain("Internal-Project-XYZ");

      // Library cache invalidation check
      saveLibrary({
        kind: "channel",
        title: "测试发布渠道",
        body: "步骤说明",
        url: "https://example.com/channel",
        tags: "国内",
        tool: "",
        version: "",
        license: "",
        task: "测试任务",
        model: "",
        channel: "",
        outcome: "",
        promptExample: "",
        pricing: "¥20",
        region: "国内直连",
      });
      expect(readPublishedDiscoverLibrary()).toHaveLength(0);

      const savedRow = readPublishedDiscoverLibrary();
      expect(savedRow).toHaveLength(0);
    });

    // Publish and then withdraw to verify cache invalidation immediately reflects both transitions
    inWorkspace(1, () => {
      const dbEntries = readPublishedDiscoverLibrary();
      expect(dbEntries).toHaveLength(0);
    });
    // Query saved ID directly via readLibrary and toggle publish/withdraw
    const { readLibrary } = await import("@/db/library");
    inWorkspace(1, () => {
      const mine = readLibrary("resources", "mine");
      expect(mine).toHaveLength(1);
      changeLibrary("publish", mine[0].id);
      expect(readPublishedDiscoverLibrary()).toHaveLength(1);
      changeLibrary("withdraw", mine[0].id);
      expect(readPublishedDiscoverLibrary()).toHaveLength(0);
    });

    // Route-level P0 tests: expectedUserId mismatch (409) & strict_local zero-egress even when Site AI is enabled
    saveSiteAiConfig(1, {
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test-never-called-12345",
      model: "test-model",
      dailyUserLimit: 20,
    });
    const signed = await login("alice", "alice-pass-123");
    expect(signed.status).toBe("ok");
    if (signed.status !== "ok") return;

    const makeReq = (body: object) =>
      new Request("https://ai.example.com/api/ai/recommend", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "ai.example.com",
          Origin: "https://ai.example.com",
          Cookie: `aiw_session=${signed.token}`,
        },
        body: JSON.stringify(body),
      });

    // 1. Cross-tab account mismatch -> HTTP 409 before any calculation or Site AI call
    const mismatchRes = await recommendPost(
      makeReq({
        schemaVersion: 2,
        expectedUserId: 999,
        query: "写代码推荐工具",
        enhanceWithAi: true,
      }),
    );
    expect(mismatchRes.status).toBe(409);
    expect(readUserDailyAiCalls(1)).toBe(0);

    // 2. Persisted cn_direct preference + classified text -> strict_local short-circuit, zero Site AI egress!
    const secretRes = await recommendPost(
      makeReq({
        schemaVersion: 2,
        expectedUserId: 1,
        query: "处理公司涉密代码，严禁外发任何云端",
        environment: "cn_direct",
        enhanceWithAi: true,
      }),
    );
    expect(secretRes.status).toBe(200);
    const secretJson = (await secretRes.json()) as {
      userId: number;
      aiPlan: unknown;
      aiSkippedReason: string | null;
      baseline: { resolvedLaunchTools: Array<{ access: string }>; resolvedChannels: unknown[] };
    };
    expect(secretJson.userId).toBe(1);
    expect(secretJson.aiSkippedReason).toBe("strict_local");
    expect(secretJson.aiPlan).toBeNull();
    expect(secretJson.baseline.resolvedLaunchTools.every((t) => t.access === "local")).toBe(true);
    expect(secretJson.baseline.resolvedChannels).toEqual([]);
    expect(readUserDailyAiCalls(1)).toBe(0);
  });
});
