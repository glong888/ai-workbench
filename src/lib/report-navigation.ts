import type { UsagePeriod } from "@/lib/usage-analytics";

export function selectedBillMonth(raw: string | null, today: string) {
  return raw && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(raw) && raw <= today.slice(0, 7) ? raw : "";
}

export function usageSelection(params: Pick<URLSearchParams, "get">, today: string) {
  const raw = params.get("period");
  const period: UsagePeriod = raw === "day" || raw === "month" ? raw : "week";
  const date = params.get("date") ?? "";
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= "2000-01-01" && date <= today
    && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
  return { period, date: valid ? date : "" };
}

// Only expose the filters required to return to this view, never form contents.
export function usageDestination(account: string, period: UsagePeriod, date: string, today?: string, firstDate?: string | null) {
  const query = new URLSearchParams();
  if (account) query.set("account", account);
  if (period !== "week") query.set("period", period);
  const bounded = date && firstDate && date < firstDate ? firstDate : date;
  if (bounded && bounded !== today) query.set("date", bounded);
  return query.size ? `/ai/usage?${query}` : "/ai/usage";
}
