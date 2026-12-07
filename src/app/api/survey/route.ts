import { NextResponse } from "next/server";
import { z } from "zod";
import {
  MAX_SURVEY_NAME_LENGTH,
  MAX_SURVEY_NOTE_LENGTH,
  MAX_SURVEY_OTHER_MODEL_LENGTH,
  MAX_SURVEY_STUDENT_ID_LENGTH,
  MIN_SURVEY_STUDENT_ID_LENGTH,
  submitSurveyResponse,
  SurveyRateLimitError,
} from "@/db/survey";
import { checkAuthOrigin } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { resolveClientIp } from "@/lib/client-ip";
import {
  SURVEY_MAINTAIN_OPTIONS,
  SURVEY_MODEL_KEYS,
  SURVEY_MONTHLY_SPENDS,
  SURVEY_OPEN,
} from "@/lib/survey";
import { formatClientError } from "@/lib/validation";

const submitSurveySchema = z.strictObject({
  name: z.string().trim().min(1, "请填写你的姓名").max(MAX_SURVEY_NAME_LENGTH, `姓名不能超过 ${MAX_SURVEY_NAME_LENGTH} 个字符`),
  studentId: z
    .string()
    .trim()
    .min(MIN_SURVEY_STUDENT_ID_LENGTH, `学号至少需要 ${MIN_SURVEY_STUDENT_ID_LENGTH} 位`)
    .max(MAX_SURVEY_STUDENT_ID_LENGTH, `学号不能超过 ${MAX_SURVEY_STUDENT_ID_LENGTH} 位`),
  monthlySpend: z.enum(SURVEY_MONTHLY_SPENDS, { error: "请选择每月 AI 花销区间" }),
  models: z.array(z.enum(SURVEY_MODEL_KEYS)).max(SURVEY_MODEL_KEYS.length).default([]),
  otherModel: z.string().max(MAX_SURVEY_OTHER_MODEL_LENGTH).optional().default(""),
  willingToMaintain: z.enum(SURVEY_MAINTAIN_OPTIONS, { error: "请选择是否愿意参与维护网站" }),
  note: z.string().max(MAX_SURVEY_NOTE_LENGTH).optional().default(""),
});

function resolveRateBucket(request: Request): string {
  return resolveClientIp(request) ?? "direct";
}

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!SURVEY_OPEN) {
    return NextResponse.json({ error: "本次问卷调研已结束，感谢大家参与。" }, { status: 410, headers });
  }
  try {
    checkAuthOrigin(request);
  } catch {
    return NextResponse.json({ error: "提交请求来源无效，请刷新页面后重试" }, { status: 403, headers });
  }

  try {
    const parsed = submitSurveySchema.parse(await readAuthBody(request, 16 * 1024));
    const result = submitSurveyResponse({
      name: parsed.name,
      studentId: parsed.studentId,
      monthlySpend: parsed.monthlySpend,
      models: parsed.models,
      otherModel: parsed.otherModel,
      willingToMaintain: parsed.willingToMaintain,
      note: parsed.note,
      rateBucket: resolveRateBucket(request),
    });

    return NextResponse.json(
      {
        ok: true,
        updated: result.updated,
        submission: {
          name: result.item.name,
          studentId: result.item.studentId,
          monthlySpend: result.item.monthlySpend,
          models: result.item.models,
          otherModel: result.item.otherModel,
          willingToMaintain: result.item.willingToMaintain,
          note: result.item.note,
          updatedAt: result.item.updatedAt,
        },
      },
      { status: result.updated ? 200 : 201, headers },
    );
  } catch (error) {
    if (error instanceof SurveyRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429, headers });
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues[0]?.message || "请检查填写内容" }, { status: 400, headers });
    }
    return NextResponse.json(
      { error: formatClientError(error, "提交失败，请稍后重试") },
      { status: 400, headers },
    );
  }
}
