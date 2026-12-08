import { NextResponse } from "next/server";
import { readPublishedDiscoverLibrary } from "@/db/library";
import { readUserDailyAiCalls, resolveSiteAiConfig } from "@/db/site-ai";
import {
  advisorInputSchema,
  aiEnhancedPlanSchema,
  buildAdvisorAiPrompts,
  evaluateAiRecommendation,
  hydrateAdvisorPlan,
  normalizeAdvisorIntent,
  normalizeAiEnhancedPlan,
  toLegacyV1AiPlan,
} from "@/lib/ai-advisor";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import {
  detectUserOwnedStack,
  readSharedDiscoverPulse,
  type OwnedStackSummary,
} from "@/lib/discover-context";
import { scrubSensitiveForAi } from "@/lib/redact";
import { callSiteAiJson, hashAiCacheKey, SiteAiError } from "@/lib/site-ai";
import { assertSameOrigin, formatClientError, SameOriginError } from "@/lib/validation";
import { workspaceId } from "@/lib/workspace";

const ADVISOR_CACHE_TTL_MS = 24 * 60 * 60_000;

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    if (!isCurrentSession(request)) {
      return NextResponse.json({ error: "请先登录" }, { status: 401 });
    }

    const input = advisorInputSchema.parse(await readAuthBody(request, 16 * 1024));
    const userId = workspaceId();
    if (input.expectedUserId !== undefined && input.expectedUserId !== userId) {
      return NextResponse.json(
        { error: "当前登录账号已切换，请刷新页面后重试", code: "session_changed" },
        { status: 409 },
      );
    }

    const intent = normalizeAdvisorIntent(input);
    const isV2 = input.schemaVersion === 2;

    const teamEntries = readPublishedDiscoverLibrary();
    const ownedStack: OwnedStackSummary = intent.includeMyStack
      ? detectUserOwnedStack(userId)
      : { ownedToolIds: [], ownedLabels: [], hasRelayAccount: false };

    const baseline = evaluateAiRecommendation(input, teamEntries, ownedStack.ownedToolIds);

    let aiCfg: ReturnType<typeof resolveSiteAiConfig> | null = null;
    let aiMeta = { enabled: false, dailyLimit: 20, remainingToday: 0 };
    try {
      aiCfg = resolveSiteAiConfig();
      const usedToday = readUserDailyAiCalls(userId);
      aiMeta = {
        enabled: aiCfg.enabled,
        dailyLimit: aiCfg.dailyUserLimit,
        remainingToday: Math.max(0, aiCfg.dailyUserLimit - usedToday),
      };
    } catch {
      aiCfg = null;
    }

    // P0 zero-egress short-circuit: never send strict_local requirements to external Site AI.
    if (intent.strictLocalTriggered) {
      return NextResponse.json({
        userId,
        baseline,
        aiPlan: null,
        aiError: null,
        aiSkippedReason: "strict_local",
        ownedStack,
        aiMeta,
      });
    }

    if (!intent.enhanceWithAi) {
      return NextResponse.json({
        userId,
        baseline,
        aiPlan: null,
        aiError: null,
        aiSkippedReason: null,
        ownedStack,
        aiMeta,
      });
    }

    if (!aiCfg || !aiCfg.enabled) {
      return NextResponse.json({
        userId,
        baseline,
        aiPlan: null,
        aiError: "站点 AI 引擎暂不可用，已为你展示完整规则直达方案",
        aiSkippedReason: null,
        ownedStack,
        aiMeta,
      });
    }

    try {
      const pulse = readSharedDiscoverPulse();
      const { systemPrompt, userPrompt, candidateChannels, candidateSkills } = buildAdvisorAiPrompts(
        intent,
        baseline,
        teamEntries,
        { pulse, ownedStack },
      );

      const safeQuery = intent.mergedQuery ? scrubSensitiveForAi(intent.mergedQuery).text : "";
      const cacheKeyParts: Record<string, unknown> = {
        goals: [...intent.goals].sort(),
        subScenarios: [...intent.subScenarios].sort(),
        budget: intent.budget,
        environment: intent.environment,
        concerns: [...intent.concerns].sort(),
        ownedToolIds: ownedStack.ownedToolIds,
        hasRelayAccount: ownedStack.hasRelayAccount,
        model: aiCfg.model,
        today: pulse.today,
        radarTopKey: pulse.radarTopKey,
        channels: candidateChannels.map((c) => c.entry.id),
        skills: candidateSkills.map((s) => s.entry.id),
        v: 6,
      };
      if (safeQuery) {
        cacheKeyParts.userId = userId;
        cacheKeyParts.query = safeQuery.toLowerCase();
      }
      const cacheKey = hashAiCacheKey(cacheKeyParts);

      const aiResult = await callSiteAiJson({
        userId,
        feature: "advisor",
        systemPrompt,
        userPrompt,
        schema: aiEnhancedPlanSchema,
        normalize: (raw) => normalizeAiEnhancedPlan(raw, baseline, candidateChannels, candidateSkills),
        cacheKey,
        cacheTtlMs: ADVISOR_CACHE_TTL_MS,
        bypassCache: intent.bypassCache,
        maxTokens: 2400,
        temperature: 0.3,
      });

      // Re-read live published shares AFTER awaiting AI so BOTH baseline and aiPlan drop entries withdrawn mid-flight.
      const latestPublished = readPublishedDiscoverLibrary();
      const freshBaseline = evaluateAiRecommendation(input, latestPublished, ownedStack.ownedToolIds);
      const hydrated = hydrateAdvisorPlan(aiResult.data, freshBaseline, {
        environment: intent.environment,
        ownedToolIds: ownedStack.ownedToolIds,
        publishedEntries: latestPublished,
      });

      const responsePlan = isV2
        ? {
            ...hydrated,
            cached: aiResult.cached,
            model: aiResult.model,
            createdAt: aiResult.createdAt,
          }
        : {
            ...toLegacyV1AiPlan(hydrated, freshBaseline),
            cached: aiResult.cached,
            model: aiResult.model,
            createdAt: aiResult.createdAt,
          };

      return NextResponse.json({
        userId,
        baseline: freshBaseline,
        aiPlan: responsePlan,
        aiError: null,
        aiSkippedReason: null,
        ownedStack,
        aiMeta: {
          enabled: true,
          dailyLimit: aiCfg.dailyUserLimit,
          remainingToday: aiResult.remainingToday,
        },
      });
    } catch (aiError) {
      let safeBaseline = baseline;
      try {
        const latestPublished = readPublishedDiscoverLibrary();
        safeBaseline = evaluateAiRecommendation(input, latestPublished, ownedStack.ownedToolIds);
      } catch {
        // If live publication status cannot be verified during failure recovery, keep rule plan but strip team entries.
        safeBaseline = evaluateAiRecommendation(input, [], ownedStack.ownedToolIds);
      }
      let nextAiMeta = aiMeta;
      try {
        const refreshedUsed = readUserDailyAiCalls(userId);
        nextAiMeta = {
          enabled: aiCfg.enabled,
          dailyLimit: aiCfg.dailyUserLimit,
          remainingToday: Math.max(0, aiCfg.dailyUserLimit - refreshedUsed),
        };
      } catch {
        // Keep initial snapshot on quota read failure so baseline is always returned.
      }
      const message =
        aiError instanceof SiteAiError
          ? aiError.message
          : "站点 AI 深度点评暂时不可用，已为你保留完整规则直达方案";
      return NextResponse.json({
        userId,
        baseline: safeBaseline,
        aiPlan: null,
        aiError: message,
        aiSkippedReason: null,
        ownedStack,
        aiMeta: nextAiMeta,
      });
    }
  } catch (error) {
    if (error instanceof SameOriginError) {
      return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    }
    if (error instanceof SiteAiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: formatClientError(error, "请检查选型条件") }, { status: 400 });
  }
});
