import { z } from "zod";
import { readMonthBill, removeCashEntry, saveCashEntry, setMonthlyBudget } from "@/db/finance";
import { subscriptionCatalog } from "@/db/repositories";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { MAX_MINOR } from "@/lib/finance";
import { todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";
import { assertSameOrigin, creationRequest, isCalendarDate } from "@/lib/validation";

const id = z.number().int().positive();
const code = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
const amount = z.number().int().positive().max(MAX_MINOR);
const monthSchema = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/);
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("budget"), month: monthSchema, currency: code, limitMinor: amount.nullable(), clearInherited: z.boolean().optional() }),
  z.strictObject({ action: z.literal("removeCash"), id }),
  z.strictObject({ action: z.literal("cash"), id: id.optional(), paidOn: z.string().refine(isCalendarDate),
    title: z.string().trim().min(1).max(100), kind: z.enum(["subscription", "topup", "refund", "other"]), currency: code, amountMinor: amount,
    subscriptionId: id.nullable().optional() }),
]);
const today = () => todayInTimezone(ANALYTICS_TIMEZONE);

export const GET = withWorkspace((request) => {
  const date = today();
  const params = new URL(request.url).searchParams;
  const month = params.get("month") ?? date.slice(0, 7);
  if (!monthSchema.safeParse(month).success || month > date.slice(0, 7)) return Response.json({ error: "月份无效" }, { status: 400 });
  const bill = readMonthBill(month, date);
  return Response.json(params.get("include") === "subscriptions" ? { ...bill, catalog: subscriptionCatalog() } : bill);
});

export const POST = withWorkspace(async (request) => {
  try { assertSameOrigin(request); } catch { return Response.json({ error: "请求来源无效" }, { status: 403 }); }
  const input = command.safeParse(await readAuthBody(request).catch(() => null));
  if (!input.success) return Response.json({ error: "请检查日期、币种和金额" }, { status: 400 });
  if (!isCurrentSession(request)) return Response.json({ error: "请先登录" }, { status: 401 });
  const data = input.data;
  if (data.action === "budget") {
    if (data.month > today().slice(0, 7)) return Response.json({ error: "请选择当前或历史月份" }, { status: 400 });
    setMonthlyBudget(data.month, data.currency, data.limitMinor, Boolean(data.clearInherited));
  } else if (data.action === "cash") {
    if (data.paidOn < "1000-01-01" || data.paidOn > today()) return Response.json({ error: "请填写实际付款日期" }, { status: 400 });
    try {
      if (!saveCashEntry(data, data.id, creationRequest(request))) return Response.json({ error: "付款记录不存在" }, { status: 404 });
    } catch (error) {
      if (error instanceof z.ZodError) return Response.json({ error: "操作编号无效，请重新打开付款表单" }, { status: 400 });
      if (error instanceof Error && (error.message === "关联的订阅不存在" || error.message === "仅订阅扣款或退款可关联订阅")) {
        return Response.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
  } else if (!removeCashEntry(data.id)) return Response.json({ error: "付款记录不存在" }, { status: 404 });
  return Response.json({ ok: true });
});
