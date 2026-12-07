import { NextResponse } from "next/server";
import { readLibrary } from "@/db/library";
import { readUserDailyAiCalls, resolveSiteAiConfig } from "@/db/site-ai";
import {
  advisorInputSchema,
  aiEnhancedPlanSchema,
  buildAdvisorAiPrompts,
  evaluateAiRecommendation,
  normalizeAiEnhancedPlan,
} from "@/lib/ai-advisor";
import { withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { callSiteAiJson, hashAiCacheKey, SiteAiError } from "@/lib/site-ai";
import { scrubSensitiveForAi } from "@/lib/redact";
import { assertSameOrigin, formatClientError, SameOriginError } from "@/lib/validation";
import { workspaceId } from "@/lib/workspace";

const ADVISOR_CACHE_TTL_MS = 24 * 60 * 60_000;

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    const input = advisorInputSchema.parse(await readAuthBody(request, 16 * 1024));
    const teamEntries = readLibrary("resources", "team");
    const baseline = evaluateAiRecommendation(input, teamEntries);

    const aiCfg = resolveSiteAiConfig();
    const userId = workspaceId();
    const usedToday = readUserDailyAiCalls(userId);
    const aiMeta = {
      enabled: aiCfg.enabled,
      dailyLimit: aiCfg.dailyUserLimit,
      remainingToday: Math.max(0, aiCfg.dailyUserLimit - usedToday),
    };

    if (!input.enhanceWithAi) {
      return NextResponse.json({ baseline, aiPlan: null, aiError: null, aiMeta });
    }

    const safeInput = input.customNote
      ? { ...input, customNote: scrubSensitiveForAi(input.customNote).text }
      : input;
    const { systemPrompt, userPrompt } = buildAdvisorAiPrompts(safeInput, baseline, teamEntries);
    const cacheKey = safeInput.customNote
      ? hashAiCacheKey({
          userId,
          goals: [...safeInput.goals].sort(),
          subScenarios: [...safeInput.subScenarios].sort(),
          budget: safeInput.budget,
          environment: safeInput.environment,
          concerns: [...safeInput.concerns].sort(),
          customNote: safeInput.customNote,
          v: 5,
        })
      : hashAiCacheKey({
          goals: [...input.goals].sort(),
          subScenarios: [...input.subScenarios].sort(),
          budget: input.budget,
          environment: input.environment,
          concerns: [...input.concerns].sort(),
          channels: baseline.matchedChannels.map((c) => c.id),
          skills: baseline.matchedSkills.map((s) => s.id),
          v: 5,
        });

    try {
      const aiResult = await callSiteAiJson({
        userId,
        feature: "advisor",
        systemPrompt,
        userPrompt,
        schema: aiEnhancedPlanSchema,
        normalize: (raw) => normalizeAiEnhancedPlan(raw, baseline),
        cacheKey,
        cacheTtlMs: ADVISOR_CACHE_TTL_MS,
        bypassCache: input.bypassCache,
        maxTokens: 2000,
        temperature: 0.3,
      });

      return NextResponse.json({
        baseline,
        aiPlan: {
          ...aiResult.data,
          cached: aiResult.cached,
          model: aiResult.model,
          createdAt: aiResult.createdAt,
        },
        aiError: null,
        aiMeta: {
          enabled: true,
          dailyLimit: aiCfg.dailyUserLimit,
          remainingToday: aiResult.remainingToday,
        },
      });
    } catch (aiError) {
      if (aiError instanceof SiteAiError) {
        const refreshedUsed = readUserDailyAiCalls(userId);
        return NextResponse.json({
          baseline,
          aiPlan: null,
          aiError: aiError.message,
          aiMeta: {
            enabled: aiCfg.enabled,
            dailyLimit: aiCfg.dailyUserLimit,
            remainingToday: Math.max(0, aiCfg.dailyUserLimit - refreshedUsed),
          },
        });
      }
      throw aiError;
    }
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    if (error instanceof SiteAiError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: formatClientError(error, "请检查选型选项") }, { status: 400 });
  }
});
