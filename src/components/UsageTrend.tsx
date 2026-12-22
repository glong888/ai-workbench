"use client";

import { useEffect, useState } from "react";
import { apiRequest } from "@/components/ClientPage";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import type { DailyUsage } from "@/lib/types";

export function UsageTrend({ accountId, quotaPerUnit, currency, updatedAt }: { accountId: number; quotaPerUnit: number | null; currency: string; updatedAt?: string }) {
  const [usage, setUsage] = useState<DailyUsage[]>([]);
  const [error, setError] = useState("");
  const hidden = useAmountsHidden();
  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<{ usage?: DailyUsage[] }>(`/api/accounts/${accountId}/usage`, { cache: "no-store", signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) { setUsage(result.usage || []); setError(""); }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "读取历史失败");
      });
    return () => { controller.abort(); };
  }, [accountId, updatedAt]);

  if (error) return <div className="trend-empty">{error}</div>;
  // API returns usage days in chronological order (oldest -> newest).
  const days = usage.filter((day) => day.consumedQuota !== null);
  if (days.length === 0) return <div className="trend-empty">暂无消耗记录</div>;
  const max = Math.max(1, ...days.map((day) => day.consumedQuota ?? 0));
  return <div className="usage-trend" aria-label="最近 7 日消耗">
    {days.map((day) => {
      const amount = day.consumedQuota || 0;
      const height = amount > 0 ? Math.max(8, amount / max * 60) : 3;
      const display = quotaPerUnit ? `${currency} ${(amount / quotaPerUnit).toFixed(2)}` : `${amount.toLocaleString()} quota`;
      return <div className="trend-column" key={day.usageDate} title={`${day.usageDate}: ${hidden ? amountMask : display} (${day.source})`}>
        <div className="trend-value">{hidden ? amountMask : quotaPerUnit ? (amount / quotaPerUnit).toFixed(2) : amount.toLocaleString()}</div>
        <div className={`trend-bar ${day.source === "estimate" ? "estimated" : ""}`} style={{ height }} />
        <div className="trend-date">{day.usageDate.slice(5).replace("-", "/")}</div>
      </div>;
    })}
  </div>;
}
