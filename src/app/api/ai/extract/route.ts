import { NextResponse } from "next/server";
import { z } from "zod";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { callSiteAiJson, hashAiCacheKey, SiteAiError } from "@/lib/site-ai";
import { scrubSensitiveForAi } from "@/lib/redact";
import { assertSameOrigin, formatClientError, SameOriginError } from "@/lib/validation";
import { workspaceId } from "@/lib/workspace";

const requestSchema = z.strictObject({
  targetKind: z.enum(["skill", "channel", "case", "guide", "release"]),
  rawText: z.string().trim().min(10, "请粘贴至少 10 个字的原文说明").max(8000, "单次粘贴原文不超过 8000 字"),
});

const extractedSchema = z.object({
  title: z.string().trim().max(120).optional().default(""),
  task: z.string().trim().max(300).optional().default(""),
  tool: z.string().trim().max(100).optional().default(""),
  model: z.string().trim().max(100).optional().default(""),
  url: z.string().trim().max(1000).optional().default(""),
  pricing: z.string().trim().max(500).optional().default(""),
  region: z.string().trim().max(500).optional().default(""),
  version: z.string().trim().max(60).optional().default(""),
  license: z.string().trim().max(100).optional().default(""),
  tags: z.string().trim().max(160).optional().default(""),
  body: z.string().trim().max(12000).optional().default(""),
  outcome: z.string().trim().max(3000).optional().default(""),
  promptExample: z.string().trim().max(3000).optional().default(""),
});

function sanitizeOptionalUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return "";
    return parsed.href;
  } catch {
    return "";
  }
}

const kindHints: Record<z.infer<typeof requestSchema>["targetKind"], string> = {
  skill: "目标类型是 Skill：提炼清晰的 title、task（适用任务）、tool（如 Antigravity/Claude Code/Codex）、version、license、tags，在 body 中整理成结构清晰的 SKILL.md 草案，并在 promptExample 给出 1 句典型触发指令、在 outcome 给出一段精炼的输出效果预览样例。",
  channel: "目标类型是 AI 便宜订阅渠道：提炼渠道名称 title、公开官网入口 url（绝不要带任何邀请 token 或密钥参数）、task（适合什么任务）、tool、model、pricing（价格与账期）、region（国内直连/代理与支付条件）、body（开通步骤与避坑注意事项）、tags。",
  case: "目标类型是使用案例：提炼 title、task、tool、model、body（实际操作过程）、outcome（实际效果与经验）、promptExample（若有可复用提示词则脱敏提取）、tags。",
  guide: "目标类型是操作指南：提炼 title、task、tool、model、body（分步骤操作指南）、outcome（结果检查方法）、tags。",
  release: "目标类型是模型与套餐变动动态：提炼简洁中文 title、url（如有）、body（核心变化与影响要点）、tags。",
};

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const parsed = requestSchema.parse(await readAuthBody(request, 24 * 1024));
    const userId = workspaceId();

    const systemPrompt = [
      "你是爱之家的知识库结构化整理助手。请根据用户粘贴的原始说明，提取并整理为严格 JSON 字段，方便用户审核入库。",
      kindHints[parsed.targetKind],
      "严格只输出一个 JSON 对象，不要附加任何说明文字，允许字段：title, task, tool, model, url, pricing, region, version, license, tags, body, outcome, promptExample。",
      "规则：原文未提及的字段留空字符串，绝不编造价格、链接或版本号；若原文中疑似包含个人邮箱、密钥、token，务必用占位符替换或移除；tags 用中文逗号分隔（最多 4 个）。",
    ].join("\n");

    const sanitizedInput = scrubSensitiveForAi(parsed.rawText);

    const result = await callSiteAiJson({
      userId,
      feature: "extract",
      systemPrompt,
      userPrompt: sanitizedInput.text,
      schema: extractedSchema,
      cacheKey: hashAiCacheKey({ userId, targetKind: parsed.targetKind, rawText: sanitizedInput.text, v: 2 }),
      cacheTtlMs: 6 * 60 * 60_000,
      maxTokens: 1400,
      temperature: 0.2,
    });

    const fields = {
      ...result.data,
      url: sanitizeOptionalUrl(result.data.url),
    };

    return NextResponse.json({
      fields,
      cached: result.cached,
      model: result.model,
      remainingToday: result.remainingToday,
    });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    if (error instanceof SiteAiError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: formatClientError(error, "AI 提取参数无效") }, { status: 400 });
  }
});
