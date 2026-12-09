import { NextResponse } from "next/server";
import { sessionUser, getTodayChampion, getYesterdayChampion } from "@/db/identity";
import { requestToken, withWorkspace } from "@/lib/auth";
import { todayInTimezone, dateInTimezone } from "@/lib/time";

export const GET = withWorkspace(async (request) => {
  const user = sessionUser(requestToken(request));
  if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  const timezone = process.env.AIW_TIMEZONE || "Asia/Shanghai";
  const today = todayInTimezone(timezone);
  
  // 计算昨天的日期
  const todayDate = new Date(`${today}T00:00:00Z`);
  const yesterdayDate = new Date(todayDate);
  yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
  const yesterday = dateInTimezone(yesterdayDate, timezone);

  // 检查今日冠军
  const todayChampion = getTodayChampion(today);
  const isChampionToday = todayChampion?.userId === user.id;
  const hasQuote = isChampionToday && todayChampion?.quote !== null;

  // 获取昨日冠军
  const yesterdayChampion = getYesterdayChampion(yesterday);
  const yesterdayChampionData = yesterdayChampion
    ? {
        name: yesterdayChampion.userName,
        quote: yesterdayChampion.quote || "这位冠军还未留下名言",
      }
    : null;

  return NextResponse.json({
    today,
    isChampionToday,
    hasQuote,
    yesterdayChampion: yesterdayChampionData,
  });
});
