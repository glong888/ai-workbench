import { NextResponse } from "next/server";
import { getTodayChampion, getPreviousChampionQuote, latestChampionDate, type DailyChampion } from "@/db/identity";
import { withWorkspace } from "@/lib/auth";
import type { ChampionStatus } from "@/lib/champion";
import { todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate } from "@/lib/usage-analytics";
import { isCalendarDate } from "@/lib/validation";
import { workspaceId } from "@/lib/workspace";

function describeChampion(winner: DailyChampion | null, userId: number): ChampionStatus["featured"] {
  if (!winner) return null;
  const original = winner.quote?.trim();
  const quote = original || getPreviousChampionQuote(winner.userId, winner.date);
  return { date: winner.date, name: winner.userName, isMine: winner.userId === userId, quote, inherited: !original && !!quote };
}

export const GET = withWorkspace((request) => {
  const userId = workspaceId();
  const today = todayInTimezone(ANALYTICS_TIMEZONE);
  const yesterday = shiftUsageDate(today, -1);
  const date = new URL(request.url).searchParams.get("date");
  if (date !== null && (!isCalendarDate(date) || date > today)) {
    return NextResponse.json({ error: "获奖日期无效" }, { status: 400 });
  }

  const current = describeChampion(getTodayChampion(today), userId);
  const previous = describeChampion(getTodayChampion(yesterday), userId);
  const featured = !date ? current ?? previous : date === today ? current : date === yesterday ? previous
    : describeChampion(getTodayChampion(date), userId);
  const status: ChampionStatus = { today, yesterday, featured, myLatestDate: latestChampionDate(userId, today) };

  // Keep the previous response fields for tabs opened before the update.
  return NextResponse.json({
    ...status,
    isChampionToday: current?.isMine ?? false,
    hasQuote: !!(current?.isMine && current.quote && !current.inherited),
    yesterdayChampion: previous ? { name: previous.name, quote: previous.quote || "这位冠军还未留下名言" } : null,
  });
});
