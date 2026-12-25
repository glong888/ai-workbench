import { readUserCodexAnalyticsDays, readUserCodexAnalyticsMeta } from "@/db/codex-usage";
import { readUserWorkbuddyAnalyticsDays, readUserWorkbuddyAnalyticsMeta } from "@/db/workbuddy-usage";
import { readUserDshAnalyticsDays, readUserDshAnalyticsMeta } from "@/db/dsh-usage";
import { readUserPiAnalyticsDays, readUserPiAnalyticsMeta } from "@/db/pi-usage";
import { readUserGeminiAnalyticsDays, readUserGeminiAnalyticsMeta } from "@/db/shared-quota";
import { isGlmAnalyticsAccount, listAnalyticsAccounts, readAnalyticsDays, readGlmAnalyticsDays } from "@/db/usage-analytics";
import { withWorkspace } from "@/lib/auth";
import { piConnectorEnabled } from "@/lib/pi-connector";
import { todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, CODEX_ANALYTICS_ACCOUNT_ID, DSH_ANALYTICS_ACCOUNT_ID, GEMINI_ANALYTICS_ACCOUNT_ID, PI_ANALYTICS_ACCOUNT_ID, WORKBUDDY_ANALYTICS_ACCOUNT_ID, usagePeriods, usageRange, type UsagePeriod } from "@/lib/usage-analytics";
import { isCalendarDate } from "@/lib/validation";
import { workspaceId } from "@/lib/workspace";

export const GET = withWorkspace((request) => {
  const params = new URL(request.url).searchParams;
  const today = todayInTimezone(ANALYTICS_TIMEZONE);
  const date = params.get("date") ?? today;
  const period = params.get("period") ?? "month";
  const account = params.get("account");
  const validAccountParam = account === null
    || account === String(GEMINI_ANALYTICS_ACCOUNT_ID)
    || account === String(CODEX_ANALYTICS_ACCOUNT_ID)
    || account === String(WORKBUDDY_ANALYTICS_ACCOUNT_ID)
    || account === String(DSH_ANALYTICS_ACCOUNT_ID)
    || account === String(PI_ANALYTICS_ACCOUNT_ID)
    || (/^\d+$/.test(account) && Number.isSafeInteger(Number(account)));
  if (!isCalendarDate(date) || date < "2000-01-01" || date > today || !Object.hasOwn(usagePeriods, period) || !validAccountParam) {
    return Response.json({ error: "账户或日期范围无效" }, { status: 400 });
  }
  const userId = workspaceId();
  const sub2apiAccounts = listAnalyticsAccounts();
  const geminiMeta = readUserGeminiAnalyticsMeta(userId);
  const codexMeta = readUserCodexAnalyticsMeta(userId);
  const workbuddyMeta = readUserWorkbuddyAnalyticsMeta(userId);
  const dshMeta = readUserDshAnalyticsMeta(userId);
  const piMeta = piConnectorEnabled()
    ? readUserPiAnalyticsMeta(userId)
    : { firstDate: null, hasData: false, estimatedCost30dUsd: null };
  const accounts = [
    ...sub2apiAccounts,
    ...(geminiMeta.hasData
      ? [{
          id: GEMINI_ANALYTICS_ACCOUNT_ID,
          name: "Gemini（Antigravity 同步）",
          archived: false,
          canRefresh: false,
          firstDate: geminiMeta.firstDate,
        }]
      : []),
    ...(codexMeta.hasData
      ? [{
          id: CODEX_ANALYTICS_ACCOUNT_ID,
          name: "Codex（本机同步）",
          archived: false,
          canRefresh: false,
          firstDate: codexMeta.firstDate,
        }]
      : []),
    ...(workbuddyMeta.hasData || account === String(WORKBUDDY_ANALYTICS_ACCOUNT_ID)
      ? [{
          id: WORKBUDDY_ANALYTICS_ACCOUNT_ID,
          name: "WorkBuddy（本机同步）",
          archived: false,
          canRefresh: false,
          firstDate: workbuddyMeta.firstDate,
        }]
      : []),
    ...(dshMeta.hasData || account === String(DSH_ANALYTICS_ACCOUNT_ID)
      ? [{
          id: DSH_ANALYTICS_ACCOUNT_ID,
          name: "DeepSeek Harness（本机同步）",
          archived: false,
          canRefresh: false,
          firstDate: dshMeta.firstDate,
        }]
      : []),
    ...(piMeta.hasData || (piConnectorEnabled() && account === String(PI_ANALYTICS_ACCOUNT_ID))
      ? [{
          id: PI_ANALYTICS_ACCOUNT_ID,
          name: "Pi Agent（本机同步）",
          archived: false,
          canRefresh: false,
          firstDate: piMeta.firstDate,
        }]
      : []),
  ];
  const accountId = account === null ? accounts[0]?.id ?? null : Number(account);
  if (accountId !== null && !accounts.some(({ id }) => id === accountId)) return Response.json({ error: "找不到用量账户" }, { status: 404 });
  const { start, end } = usageRange(period as UsagePeriod, date, today);
  const days = accountId === null
    ? []
    : accountId === GEMINI_ANALYTICS_ACCOUNT_ID
      ? readUserGeminiAnalyticsDays(userId, start, end, { includeEquivalentUsd: true })
      : accountId === CODEX_ANALYTICS_ACCOUNT_ID
        ? readUserCodexAnalyticsDays(userId, start, end)
        : accountId === WORKBUDDY_ANALYTICS_ACCOUNT_ID
          ? readUserWorkbuddyAnalyticsDays(userId, start, end)
          : accountId === DSH_ANALYTICS_ACCOUNT_ID
            ? readUserDshAnalyticsDays(userId, start, end)
            : accountId === PI_ANALYTICS_ACCOUNT_ID
              ? readUserPiAnalyticsDays(userId, start, end)
              : isGlmAnalyticsAccount(accountId)
          ? readGlmAnalyticsDays(accountId, start, end)
          : readAnalyticsDays(accountId, start, end);
  return Response.json({ accounts, accountId, today, start, end, days }, { headers: { "Cache-Control": "no-store" } });
});
