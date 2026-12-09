import { NextResponse } from "next/server";
import { sessionUser, getTodayChampion, getYesterdayChampion, getPreviousChampionQuote } from "@/db/identity";
import { requestToken, withWorkspace } from "@/lib/auth";
import { todayInTimezone } from "@/lib/time";

export const GET = withWorkspace(async (request) => {
  const user = sessionUser(requestToken(request));
  if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  const timezone = process.env.AIW_TIMEZONE || "Asia/Shanghai";
  const today = todayInTimezone(timezone);
  
  // 计算昨天的日期
  const yesterdayDate = new Date(`${today}T12:00:00Z`);
  yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
  const yesterday = yesterdayDate.toISOString().slice(0, 10);

  // 检查今日冠军
  const todayChampion = getTodayChampion(today);
  const isChampionToday = todayChampion?.userId === user.id;
  const hasQuote = isChampionToday && todayChampion?.quote !== null;

  // 获取昨日冠军（连冠当天若未重填名言，沿用该成员上一句冠军名言）
  const yesterdayChampion = getYesterdayChampion(yesterday);
  const yesterdayChampionData = yesterdayChampion
    ? {
        name: yesterdayChampion.userName,
        quote:
          yesterdayChampion.quote?.trim() ||
          getPreviousChampionQuote(yesterdayChampion.userId, yesterday) ||
          "这位冠军还未留下名言",
      }
    : null;

  return NextResponse.json({
    today,
    isChampionToday,
    hasQuote,
    yesterdayChampion: yesterdayChampionData,
  });
});
