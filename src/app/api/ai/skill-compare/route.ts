import { NextResponse } from "next/server";
import { z } from "zod";
import { readAccessibleEntry } from "@/db/library";
import {
  ADMIN_SKILL_COMPARE_DAILY_LIMIT,
  isSiteAdmin,
  readUserDailySkillCompareCalls,
  resolveSiteAiConfig,
  SKILL_COMPARE_DAILY_LIMIT,
} from "@/db/site-ai";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { DEMO_RENDER_MODES, effectiveSkillDistribution, librarySharePath } from "@/lib/library";
import { scrubSensitiveForAi } from "@/lib/redact";
import { callSiteAiSkillCompare, SiteAiError } from "@/lib/site-ai";
import { assertSameOrigin, formatClientError, SameOriginError } from "@/lib/validation";
import { workspaceId } from "@/lib/workspace";

const renderModeEnum = z.enum(Object.keys(DEMO_RENDER_MODES) as [keyof typeof DEMO_RENDER_MODES, ...(keyof typeof DEMO_RENDER_MODES)[]]);

const liveEntrySchema = z.strictObject({
  mode: z.literal("live_entry"),
  skillId: z.uuid(),
  prompt: z.string().trim().min(5, "请输入至少 5 个字的实测题目").max(1000, "实测题目不能超过 1000 字"),
  bypassCache: z.boolean().optional().default(false),
});

const adminGenerateSchema = z.strictObject({
  mode: z.literal("admin_generate"),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(20, "请先填写 Skill 正文（至少 20 字）").max(60_000),
  prompt: z.string().trim().min(5, "请输入至少 5 个字的触发示例").max(4000, "触发示例不能超过 4000 字"),
  renderMode: renderModeEnum.default("text"),
  bypassCache: z.boolean().optional().default(true),
});

const requestSchema = z.union([liveEntrySchema, adminGenerateSchema]);

function statusPayload(userId: number) {
  const cfg = resolveSiteAiConfig();
  const admin = isSiteAdmin(userId);
  const dailyLimit = admin ? ADMIN_SKILL_COMPARE_DAILY_LIMIT : SKILL_COMPARE_DAILY_LIMIT;
  const usedToday = readUserDailySkillCompareCalls(userId);
  return {
    enabled: cfg.enabled,
    configured: cfg.configured,
    isAdmin: admin,
    dailyLimit,
    usedToday,
    remainingToday: Math.max(0, dailyLimit - usedToday),
  };
}

export const GET = withWorkspace((request) => {
  if (!isCurrentSession(request)) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }
  return NextResponse.json(statusPayload(workspaceId()));
});

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    if (!isCurrentSession(request)) {
      return NextResponse.json({ error: "请先登录" }, { status: 401 });
    }

    const userId = workspaceId();
    // 60,000 CJK chars even under worst-case JSON \uXXXX escaping (~360 KB) + prompt fit under 384 KiB.
    const parsed = requestSchema.parse(await readAuthBody(request, 384 * 1024));

    // Re-validate session & role AFTER awaiting async body read (defends against concurrent session revocation).
    if (!isCurrentSession(request)) {
      return NextResponse.json({ error: "登录会话已失效，请重新登录" }, { status: 401 });
    }
    const admin = isSiteAdmin(userId);
    const dailyLimit = admin ? ADMIN_SKILL_COMPARE_DAILY_LIMIT : SKILL_COMPARE_DAILY_LIMIT;

    if (parsed.mode === "admin_generate") {
      if (!admin) {
        return NextResponse.json({ error: "仅站长可使用 AI 一键生成基准对照" }, { status: 403 });
      }
      const cleanPrompt = scrubSensitiveForAi(parsed.prompt).text;
      const result = await callSiteAiSkillCompare({
        userId,
        skillId: "admin-draft",
        skillTitle: parsed.title,
        skillBody: parsed.body,
        skillVersionTag: "draft",
        userPrompt: cleanPrompt,
        renderMode: parsed.renderMode,
        dailyLimit,
        bypassCache: parsed.bypassCache,
      });
      if (!isCurrentSession(request) || !isSiteAdmin(userId)) {
        return NextResponse.json({ error: "登录会话或站长权限已失效，请重新登录" }, { status: 401 });
      }
      return NextResponse.json({
        baseline: result.baseline,
        outcome: result.outcome,
        renderMode: parsed.renderMode,
        cached: result.cached,
        model: result.model,
        createdAt: result.createdAt,
        remainingToday: result.remainingToday,
        dailyLimit: result.dailyLimit,
      });
    }

    const skillId = parsed.skillId.toLowerCase();
    if (!librarySharePath(skillId)) {
      return NextResponse.json({ error: "Skill 编号无效" }, { status: 400 });
    }

    const entry = readAccessibleEntry(skillId);
    if (!entry || entry.kind !== "skill") {
      return NextResponse.json({ error: "找不到该 Skill" }, { status: 404 });
    }
    const distribution = effectiveSkillDistribution(entry);
    if (distribution !== "inline" || !entry.demoLive || !entry.body.trim()) {
      return NextResponse.json(
        { error: "该 Skill 未开放现场 AI 对比（可能依赖本地脚本或尚未通过站长审核）" },
        { status: 403 },
      );
    }

    const renderMode = entry.demoRenderMode === "html" ? "html" : "text";
    const cleanPrompt = scrubSensitiveForAi(parsed.prompt).text;

    const result = await callSiteAiSkillCompare({
      userId,
      skillId: entry.id,
      skillTitle: entry.title,
      skillBody: entry.body,
      skillVersionTag: entry.updatedAt,
      userPrompt: cleanPrompt,
      renderMode,
      dailyLimit,
      bypassCache: parsed.bypassCache,
    });

    // Re-check session AND live accessibility after awaiting upstream AI so revoked sessions or withdrawn skills never leak.
    if (!isCurrentSession(request)) {
      return NextResponse.json({ error: "登录会话已失效，请重新登录" }, { status: 401 });
    }
    const verified = readAccessibleEntry(skillId);
    if (
      !verified
      || verified.kind !== "skill"
      || effectiveSkillDistribution(verified) !== "inline"
      || !verified.demoLive
      || verified.updatedAt !== entry.updatedAt
    ) {
      return NextResponse.json({ error: "该 Skill 状态已变更或被撤回，请刷新后重试" }, { status: 409 });
    }

    return NextResponse.json({
      baseline: result.baseline,
      outcome: result.outcome,
      renderMode,
      cached: result.cached,
      model: result.model,
      createdAt: result.createdAt,
      remainingToday: result.remainingToday,
      dailyLimit: result.dailyLimit,
    });
  } catch (error) {
    if (error instanceof SameOriginError) {
      return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    }
    if (error instanceof SiteAiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: formatClientError(error, "现场对比参数无效") }, { status: 400 });
  }
});
