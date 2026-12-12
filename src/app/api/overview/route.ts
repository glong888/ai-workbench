import { NextResponse } from "next/server";
import { withWorkspace } from "@/lib/auth";
import { listAccounts, listSubscriptions } from "@/db/repositories";
import { readMonthBill } from "@/db/finance";
import { readCodexConnectors, readDshConnectors, readPiConnectors, readWorkbuddyConnectors } from "@/db/identity";
import { listNewsItems } from "@/db/news";
import { readUserCodexAnalyticsDays } from "@/db/codex-usage";
import { readUserWorkbuddyAnalyticsDays } from "@/db/workbuddy-usage";
import { readUserDshAnalyticsDays } from "@/db/dsh-usage";
import { readUserPiAnalyticsDays } from "@/db/pi-usage";
import { readHomeSharedQuotas, readUserGeminiAnalyticsDays } from "@/db/shared-quota";
import { codexConnectorEnabled } from "@/lib/codex-connector";
import { workbuddyConnectorEnabled } from "@/lib/workbuddy-connector";
import { dshConnectorEnabled } from "@/lib/dsh-connector";
import { piConnectorEnabled } from "@/lib/pi-connector";
import { workspaceId } from "@/lib/workspace";
import { listOverviewGlmAccounts, listOverviewUsageAccounts, readAnalyticsDays } from "@/db/usage-analytics";
import { dateInTimezone, todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";
import { previousCalendarMonth } from "@/lib/usage-coverage";
import { summarizeUsage } from "@/lib/usage-overview";

function readNewsHighlights() {
  const newsItems = listNewsItems({ limit: 4 });
  const topDigest = newsItems.find((item) => item.digest && item.digest.entries.length > 0);
  return topDigest?.digest
    ? topDigest.digest.entries.slice(0, 3).map((entry, idx) => ({
        id: `${topDigest.id}-${idx}`,
        sourceName: topDigest.digest?.issueTitle || topDigest.titleZh || topDigest.title,
        section: entry.section,
        title: entry.title,
        titleZh: entry.title,
        url: entry.url || topDigest.url,
        publishedAt: topDigest.publishedAt,
        summary: entry.summary.slice(0, 110),
      }))
    : newsItems.slice(0, 3).map(({ id, sourceName, category, title, titleZh, url, publishedAt, aiSummary, rawExcerpt }) => ({
        id: String(id),
        sourceName,
        section: category === "model_release" ? "模型发布" : "AI 资讯",
        title,
        titleZh,
        url,
        publishedAt,
        summary: aiSummary || rawExcerpt.slice(0, 110),
      }));
}

export const GET = withWorkspace((request) => {
  const section = new URL(request.url).searchParams.get("section");
  if (section === "news") return NextResponse.json({ latestNews: readNewsHighlights() });
  const analyticsToday = todayInTimezone(ANALYTICS_TIMEZONE);
  const billing = () => ({ subscriptions: listSubscriptions(), bill: readMonthBill(analyticsToday.slice(0, 7), analyticsToday) });
  if (section === "billing") return NextResponse.json(billing());
  const today = todayInTimezone();
  const accounts = listAccounts();
  const start = previousCalendarMonth(analyticsToday).start;
  const usageAccounts = listOverviewUsageAccounts(start, analyticsToday);
  const glmAccounts = listOverviewGlmAccounts(start, analyticsToday);
  const geminiDays = readUserGeminiAnalyticsDays(workspaceId(), start, analyticsToday);
  const codexDays = readUserCodexAnalyticsDays(workspaceId(), start, analyticsToday);
  const workbuddyDays = readUserWorkbuddyAnalyticsDays(workspaceId(), start, analyticsToday);
  const dshDays = readUserDshAnalyticsDays(workspaceId(), start, analyticsToday);
  const piDays = piConnectorEnabled() ? readUserPiAnalyticsDays(workspaceId(), start, analyticsToday) : [];
  const usage = summarizeUsage(analyticsToday, usageAccounts.map(({ id, name, adapter, createdAt, archivedAt, firstDate }) => ({
    id,
    name,
    createdDate: dateInTimezone(new Date(createdAt), ANALYTICS_TIMEZONE),
    archivedDate: archivedAt ? dateInTimezone(new Date(archivedAt), ANALYTICS_TIMEZONE) : null,
    active: adapter === "sub2api",
    firstDate,
    days: readAnalyticsDays(id, start, analyticsToday),
  })), geminiDays, codexDays, glmAccounts, workbuddyDays, dshDays, piDays);

  const codex = codexConnectorEnabled() ? readCodexConnectors(workspaceId()).find(({ mode }) => mode === "local") : null;
  const waitingForCodex = codex?.expiresAt && Date.parse(codex.expiresAt) > Date.now();
  const workbuddyReport = workbuddyConnectorEnabled()
    ? readWorkbuddyConnectors(workspaceId()).find(({ mode }) => mode === "local")?.report ?? null
    : null;
  const dshReport = dshConnectorEnabled()
    ? readDshConnectors(workspaceId()).find(({ mode }) => mode === "local")?.report ?? null
    : null;
  const piReport = piConnectorEnabled()
    ? readPiConnectors(workspaceId()).find(({ mode }) => mode === "local")?.report ?? null
    : null;

  return NextResponse.json({ today, timezone: process.env.AIW_TIMEZONE || "Asia/Shanghai", accounts,
    personalCodex: codex && (section !== "core" || codex.report || waitingForCodex) ? { report: codex.report } : null,
    personalWorkbuddy: workbuddyReport ? { report: workbuddyReport } : null,
    personalDsh: dshReport ? { report: dshReport } : null,
    personalPi: piReport ? { report: piReport } : null,
    sharedQuotas: readHomeSharedQuotas(workspaceId()),
    usage,
    ...(section === "core" ? {} : { ...billing(), latestNews: readNewsHighlights() }) });
});
