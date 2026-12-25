import { NextResponse } from "next/server";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { createSubscription, listSubscriptions, subscriptionCatalog } from "@/db/repositories";
import { assertSameOrigin, creationRequest, formatClientError, SameOriginError, subscriptionSchema } from "@/lib/validation";
import { readSubscriptionCosts } from "@/db/finance";
import { todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";

export const GET = withWorkspace((request) => {
  if (new URL(request.url).searchParams.get("summary") !== "1") return NextResponse.json({ subscriptions: listSubscriptions() });
  const today = todayInTimezone(ANALYTICS_TIMEZONE);
  const { rows } = readSubscriptionCosts(`${today.slice(0, 7)}-01`, today);
  const totals = new Map<string, number>();
  for (const { amount, currency } of rows) {
    if (currency && amount !== null) totals.set(currency, (totals.get(currency) ?? 0) + amount);
  }
  return NextResponse.json({ ...subscriptionCatalog(), today,
    costs: [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount })),
    incomplete: rows.some((row) => row.gap),
  });
});

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    const input = subscriptionSchema.parse(await readAuthBody(request, 16_384));
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    return NextResponse.json({ subscription: createSubscription({ ...input, accountId: input.accountId ?? null, renewDate: input.renewDate ?? null }, creationRequest(request)) }, { status: 201 });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    return NextResponse.json({ error: formatClientError(error, "请检查订阅信息格式") }, { status: 400 });
  }
});
