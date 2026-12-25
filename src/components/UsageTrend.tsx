"use client";

import { useEffect, useState } from "react";
import { apiRequest } from "@/components/ClientPage";
import { useAmountsHidden } from "@/components/HomePrivacy";
import { shiftUsageDate, usageDates } from "@/lib/usage-analytics";
import type { DailyUsage } from "@/lib/types";

export function UsageTrend({ accountId, quotaPerUnit, currency, updatedAt }: { accountId: number; quotaPerUnit: number | null; currency: string; updatedAt?: string }) {
  const [{ usage, today }, setUsage] = useState<{ usage: DailyUsage[]; today: string }>({ usage: [], today: "" });
  const [error, setError] = useState("");
  const hidden = useAmountsHidden();
  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<{ usage: DailyUsage[]; today: string }>(`/api/accounts/${accountId}/usage`, { cache: "no-store", signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) { setUsage(result); setError(""); }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "读取历史失败");
      });
    return () => { controller.abort(); };
  }, [accountId, updatedAt]);

  if (error) return <div className="trend-empty">{error}</div>;
  if (hidden) return <div className="trend-empty">金额已隐藏</div>;
  const days = usage.filter((day) => day.consumedQuota !== null);
  if (days.length === 0) return <div className="trend-empty">暂无消耗记录</div>;
  const max = Math.max(1, ...days.map((day) => day.consumedQuota ?? 0));
  return <div className="usage-trend" aria-label="最近 7 日消耗">
    {usageDates(shiftUsageDate(today, -6), today).map((date) => {
      const day = days.find((item) => item.usageDate === date);
      if (!day) return <div className="trend-column" key={date} title={`${date} 无记录`}>
        <div className="trend-value">—</div><div className="trend-date">{date.slice(5).replace("-", "/")}</div>
      </div>;
      const amount = day.consumedQuota || 0;
      const height = amount > 0 ? Math.max(8, amount / max * 60) : 3;
      const display = quotaPerUnit ? `${currency} ${(amount / quotaPerUnit).toFixed(2)}` : `${amount.toLocaleString()} quota`;
      return <div className="trend-column" key={day.usageDate} title={`${day.usageDate}: ${display} (${day.source})`}>
        <div className="trend-value">{quotaPerUnit ? (amount / quotaPerUnit).toFixed(2) : amount.toLocaleString()}</div>
        <div className={`trend-bar ${day.source === "estimate" ? "estimated" : ""}`} style={{ height }} />
        <div className="trend-date">{day.usageDate.slice(5).replace("-", "/")}</div>
      </div>;
    })}
  </div>;
}
