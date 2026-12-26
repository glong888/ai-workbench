import { getBoardProfiles } from "@/db/identity";
import { NextResponse } from "next/server";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readSiteModelUsage, siteModelAudience, type SiteModelUsageReport } from "@/db/site-model-usage";
import { workspaceId } from "@/lib/workspace";
import { ANALYTICS_TIMEZONE, usagePeriods, type UsagePeriod } from "@/lib/usage-analytics";
import { todayInTimezone } from "@/lib/time";
import { isCalendarDate } from "@/lib/validation";

const CACHE_TTL_MS = 60_000;
const CACHE_LIMIT = 24;
const cache = new Map<string, { at: number; report: SiteModelUsageReport }>();

export const GET = withWorkspace((request) => {
  if (!isCurrentSession(request)) {
    return NextResponse.json({ error: "请先登录" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const params = new URL(request.url).searchParams;
  const period = params.get("period") ?? "week";
  const comparison = params.get("comparison") === "full" ? "full" : "aligned";
  if (!Object.hasOwn(usagePeriods, period)) {
    return NextResponse.json({ error: "统计周期无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const today = todayInTimezone(ANALYTICS_TIMEZONE);
  const date = params.get("date") ?? today;
  if (!isCalendarDate(date) || date < "1000-01-01" || date > today) {
    return NextResponse.json({ error: "统计日期无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const audience = siteModelAudience(workspaceId());
  // A privacy change or deactivation must take effect even on a warm cache.
  const visibility = audience.users.map(({ id }) => audience.hiddenSpendIds.has(id) ? -id : id);
  const key = `${period}:${date}:${today}:${comparison}:${visibility.join(",")}`;
  const now = Date.now();
  const cached = cache.get(key);
  let report = cached && now - cached.at < CACHE_TTL_MS ? cached.report : null;
  if (report) {
    const profiles = getBoardProfiles();
    const labels = new Map(audience.users.map(user => [user.id, user.teamAlias]));
    report = { ...report, users: report.users.map(({ id }) => ({
      id, label: labels.get(id)?.trim() || `成员 ${String(id).padStart(2, "0")}`, ...profiles.get(id),
    })) };
  } else {
    report = readSiteModelUsage(period as UsagePeriod, date, today, audience, comparison);
    if (cache.size >= CACHE_LIMIT) {
      const oldest = [...cache].sort(([, a], [, b]) => a.at - b.at)[0];
      if (oldest) cache.delete(oldest[0]);
    }
    cache.set(key, { at: now, report });
  }

  return NextResponse.json(report, { headers: { "Cache-Control": "private, no-store" } });
});
