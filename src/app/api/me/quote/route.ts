import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";
import { NextResponse } from "next/server";
import { listChampionQuotes, updateChampionQuote } from "@/db/identity";
import { withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { MAX_QUOTE_LENGTH, normalizeQuote, quoteLength } from "@/lib/champion";
import { assertSameOrigin, formatClientError, isCalendarDate, SameOriginError } from "@/lib/validation";
import { todayInTimezone } from "@/lib/time";
import { workspaceId } from "@/lib/workspace";
import { z } from "zod";

const quoteSchema = z.strictObject({
  date: z.string().refine(isCalendarDate, "获奖日期无效").optional(),
  quote: z.string().transform(normalizeQuote)
    .refine(text => text.length > 0, "请填写冠军名言")
    .refine(text => quoteLength(text) <= MAX_QUOTE_LENGTH, `名言不能超过 ${MAX_QUOTE_LENGTH} 字`),
});

export const GET = withWorkspace(() => NextResponse.json({
  awards: listChampionQuotes(workspaceId(), todayInTimezone(ANALYTICS_TIMEZONE)),
}));

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    const today = todayInTimezone(ANALYTICS_TIMEZONE);
    const body = quoteSchema.parse(await readAuthBody(request, 1024));
    const { date = today, quote } = body;
    if (date > today) {
      return NextResponse.json({ error: "获奖日期无效", success: false }, { status: 400 });
    }
    // A pre-upgrade tab never sent a date and only supported first-time submissions.
    if (!updateChampionQuote(workspaceId(), date, quote, body.date ? "edit" : "first")) {
      if (!body.date) {
        return NextResponse.json({ error: "请刷新团队排行，从「我的冠军名言」选择获奖日期后再保存", success: false }, { status: 409 });
      }
      return NextResponse.json({ error: "只有当天的 AI 之王可以修改这条名言", success: false }, { status: 403 });
    }
    return NextResponse.json({ success: true, date, quote, message: "冠军名言已保存" });
  } catch (error) {
    if (error instanceof SameOriginError) {
      return NextResponse.json({ error: "请求来源无效", success: false }, { status: 403 });
    }
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      return NextResponse.json({ error: issue?.code === "custom" ? issue.message : "请检查获奖日期和名言内容", success: false }, { status: 400 });
    }
    return NextResponse.json({ error: formatClientError(error, "保存名言失败"), success: false }, { status: 400 });
  }
});
