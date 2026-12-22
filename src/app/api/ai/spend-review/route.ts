import { NextResponse } from "next/server";
import { z } from "zod";
import { readMonthBill } from "@/db/finance";
import { readLibrary } from "@/db/library";
import { listSubscriptions } from "@/db/repositories";
import { listOverviewUsageAccounts, readAnalyticsDays } from "@/db/usage-analytics";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { billingMoney, effectiveBillCurrencies, minorToCost, relayBillingCurrency } from "@/lib/finance";
import { callSiteAiJson, hashAiCacheKey, SiteAiError } from "@/lib/site-ai";
import { scrubSensitiveForAi } from "@/lib/redact";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import { todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";
import { assertSameOrigin, formatClientError, SameOriginError } from "@/lib/validation";
import { workspaceId } from "@/lib/workspace";

const requestSchema = z.strictObject({
  force: z.boolean().optional().default(false),
  // The hide-amounts preference lives in the browser; the client reports it
  // so the server never generates amount-quoting text for a hidden screen.
  amountsHidden: z.boolean().optional().default(false),
});

const spendReviewSchema = z.object({
  verdict: z.string().trim().min(4).max(200),
  healthLabel: z.string().trim().min(2).max(24),
  highlights: z.array(z.string().trim().min(2).max(200)).min(1).max(4),
  suggestions: z.array(z.string().trim().min(4).max(260)).min(2).max(4),
  channelTips: z.array(z.string().trim().min(2).max(220)).max(3).default([]),
});

function scrubSensitive(text: string): string {
  return scrubSensitiveForAi(text).text;
}

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const raw = await readAuthBody(request, 4096).catch(() => ({}));
    const { force, amountsHidden } = requestSchema.parse(raw ?? {});
    if (amountsHidden) {
      return NextResponse.json(
        { error: "金额隐藏中，显示金额后可生成 AI 账单体检" },
        { status: 409 },
      );
    }

    const userId = workspaceId();
    const today = todayInTimezone(ANALYTICS_TIMEZONE);
    const month = today.slice(0, 7);
    const bill = readMonthBill(month, today);
    const subscriptions = listSubscriptions()
      .filter((s) => !s.archivedAt)
      .map((s) => ({
        name: scrubSensitive(s.name).slice(0, 60),
        cycle: s.billingCycle,
        price: s.priceMinor === null ? "未知" : billingMoney(minorToCost(s.priceMinor), s.currency || ""),
        autoRenew: s.autoRenew,
        renewDate: s.renewDate,
      }));

    const start = bill.start;
    const usageAccounts = listOverviewUsageAccounts(start, today);
    const modelTotals = new Map<string, { requests: number; costScaled: number; currency: string }>();
    for (const acc of usageAccounts) {
      const days = readAnalyticsDays(acc.id, start, today);
      for (const day of days) {
        const currency = relayBillingCurrency(day.currency);
        if (!day.modelsCurrent || !currency) continue;
        for (const m of day.models) {
          if (m.actualCost === null || m.currency !== day.currency) continue;
          const key = `${m.model}::${currency}`;
          const cur = modelTotals.get(key) ?? { requests: 0, costScaled: 0, currency };
          cur.requests += m.requests ?? 0;
          cur.costScaled += m.actualCost;
          modelTotals.set(key, cur);
        }
      }
    }
    const topModels = [...modelTotals.entries()]
      .map(([key, val]) => ({
        model: key.split("::")[0],
        currency: val.currency,
        requests: val.requests,
        cost: Number((val.costScaled / SUB2API_MONEY_SCALE).toFixed(2)),
      }))
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 8);

    const channels = readLibrary("resources", "team")
      .filter((e) => e.kind === "channel" && e.publishedAt)
      .slice(0, 10)
      .map((c) => ({ title: c.title, pricing: c.pricing || "未知", region: c.region || "未知" }));

    const scaleToMajor = (value: number | null) => (value === null ? null : Number((value / SUB2API_MONEY_SCALE).toFixed(2)));
    const digest = {
      month,
      currencies: effectiveBillCurrencies(bill).map((c) => ({
        currency: c.currency,
        partial: c.partial,
        budget: c.budgetMinor === null ? null : Number((c.budgetMinor / 100).toFixed(2)),
        totalCost: scaleToMajor(c.cost),
        apiCost: scaleToMajor(c.api),
        subscriptionAmortized: scaleToMajor(c.subscriptions),
        cashPaid: scaleToMajor(c.cash),
      })),
      activeSubscriptions: subscriptions,
      recentModelSpend: topModels,
    };

    const systemPrompt = [
      "你是爱之家的订阅与成本优化顾问。基于用户脱敏后的本月账单、在用订阅与近期模型花费汇总，给出一份克制、务实、可直接落地的省钱与提效体检报告。",
      "严格只输出一个 JSON 对象：",
      '{"verdict":"一句话总评（当前花费结构是否健康、最核心问题）","healthLabel":"健康/偏紧/可优化/数据较少","highlights":["关键观察1","关键观察2"],"suggestions":["具体可执行优化建议1","建议2","建议3"],"channelTips":["若站内便宜渠道清单里有更划算的替代品则点名说明，否则返回空数组"]}',
      "要求：不要泛泛而谈；若发现重复同质订阅（如多个通用聊天包月）或单一高价模型占大头，直接指出来；若数据很少就如实说明建议先记录 1–2 周。",
    ].join("\n");

    const userPrompt = JSON.stringify({ userSummary: digest, verifiedSiteChannels: channels });

    const result = await callSiteAiJson({
      userId,
      feature: "spend_review",
      systemPrompt,
      userPrompt,
      schema: spendReviewSchema,
      cacheKey: hashAiCacheKey({ userId, digest, channels: channels.map((c) => c.title), v: 2 }),
      cacheTtlMs: 24 * 60 * 60_000,
      bypassCache: force,
      maxTokens: 900,
      temperature: 0.25,
    });

    return NextResponse.json({
      review: result.data,
      cached: result.cached,
      model: result.model,
      createdAt: result.createdAt,
      remainingToday: result.remainingToday,
    });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    if (error instanceof SiteAiError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: formatClientError(error, "账单体检生成失败") }, { status: 400 });
  }
});
