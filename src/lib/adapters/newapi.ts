import { localDayStartUnix, nowIso, todayInTimezone } from "@/lib/time";
import type { Account } from "@/lib/types";
import { apiUrl, bearer, dataOf, fetchJson, numberOf, responseMessage, responseSucceeded } from "@/lib/adapters/http";
import type { Adapter, AdapterCapabilities, AdapterResult } from "@/lib/adapters/types";
import { emptyCapabilities } from "@/lib/adapters/types";

function value(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) if (record[key] !== undefined && record[key] !== null) return record[key];
  return undefined;
}

function timestampToIso(raw: number): string | null {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const ms = raw < 10_000_000_000 ? raw * 1000 : raw;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function parseResetAt(record: Record<string, unknown>): string | null {
  const raw = value(record, "reset_at", "reset_time", "resetAt");
  if (typeof raw === "number") return timestampToIso(raw);
  if (typeof raw === "string" && raw) {
    const timestamp = Date.parse(raw);
    return Number.isNaN(timestamp) ? raw : new Date(timestamp).toISOString();
  }
  return null;
}

function subscriptionQuota(data: Record<string, unknown>): { remaining: number | null; resetAt: string | null } {
  const subscriptions = value(data, "subscriptions", "all_subscriptions");
  if (!Array.isArray(subscriptions)) return { remaining: null, resetAt: null };
  let remaining = 0;
  let foundTotal = false;
  let nextResetMs = Number.POSITIVE_INFINITY;
  for (const item of subscriptions) {
    if (!item || typeof item !== "object") continue;
    const wrapper = item as Record<string, unknown>;
    const subscription = value(wrapper, "subscription") as Record<string, unknown> | undefined;
    if (!subscription) continue;
    const total = numberOf(value(subscription, "amount_total", "amountTotal"));
    const used = numberOf(value(subscription, "amount_used", "amountUsed"));
    if (total !== null && total > 0 && used !== null) {
      remaining += Math.max(0, total - used);
      foundTotal = true;
    }
    const reset = numberOf(value(subscription, "next_reset_time", "nextResetTime"));
    if (reset !== null && reset > 0) {
      const ms = reset < 10_000_000_000 ? reset * 1000 : reset;
      if (Number.isFinite(new Date(ms).getTime())) nextResetMs = Math.min(nextResetMs, ms);
    }
  }
  return {
    remaining: foundTotal ? remaining : null,
    resetAt: Number.isFinite(nextResetMs) ? new Date(nextResetMs).toISOString() : null,
  };
}

// A transport failure on an optional endpoint must not discard a valid account balance.
async function optionalJson(url: string, init?: RequestInit) {
  try { return await fetchJson(url, init); }
  catch { return { status: 0, data: null }; }
}

export class NewApiAdapter implements Adapter {
  async probe(account: Account, secret: string): Promise<{ capabilities: AdapterCapabilities; quotaPerUnit: number | null }> {
    const capabilities = emptyCapabilities();
    if (!account.baseUrl) throw new Error("中转站缺少地址");
    const status = await fetchJson(apiUrl(account.baseUrl, "/api/status"));
    if (status.status >= 200 && status.status < 300 && responseSucceeded(status.data)) capabilities.status = true;
    const statusData = dataOf(status.data);
    const quotaPerUnit = numberOf(value(statusData, "quota_per_unit", "quotaPerUnit"));
    const headers = bearer(secret);
    const self = await fetchJson(apiUrl(account.baseUrl, "/api/user/self"), { headers });
    capabilities.account = self.status >= 200 && self.status < 300 && responseSucceeded(self.data);
    const start = localDayStartUnix(todayInTimezone());
    const stat = await fetchJson(apiUrl(account.baseUrl, `/api/log/self/stat?type=2&start_timestamp=${start}&end_timestamp=${Math.floor(Date.now() / 1000)}`), { headers });
    capabilities.todayUsage = stat.status >= 200 && stat.status < 300 && responseSucceeded(stat.data) && numberOf(value(dataOf(stat.data), "quota", "used_quota")) !== null;
    const plan = await fetchJson(apiUrl(account.baseUrl, "/api/subscription/self"), { headers });
    capabilities.plan = plan.status >= 200 && plan.status < 300 && responseSucceeded(plan.data);
    return { capabilities, quotaPerUnit };
  }

  async fetchUsage(account: Account, secret: string): Promise<AdapterResult> {
    if (!account.baseUrl) throw new Error("中转站缺少地址");
    const headers = bearer(secret);
    const capabilities = emptyCapabilities();
    const status = await optionalJson(apiUrl(account.baseUrl, "/api/status"));
    capabilities.status = status.status >= 200 && status.status < 300 && responseSucceeded(status.data);
    const quotaPerUnit = capabilities.status ? numberOf(value(dataOf(status.data), "quota_per_unit", "quotaPerUnit")) : null;
    const self = await fetchJson(apiUrl(account.baseUrl, "/api/user/self"), { headers });
    if (self.status < 200 || self.status >= 300 || !responseSucceeded(self.data)) throw new Error(self.status < 200 || self.status >= 300 ? `账户接口返回 HTTP ${self.status}` : responseMessage(self.data));
    const selfData = dataOf(self.data);
    capabilities.account = Object.keys(selfData).length > 0;
    const balanceQuota = numberOf(value(selfData, "quota", "remain_quota", "remainQuota", "balance"));
    const usedQuota = numberOf(value(selfData, "used_quota", "usedQuota"));
    const start = localDayStartUnix(todayInTimezone());
    const stat = await optionalJson(apiUrl(account.baseUrl, `/api/log/self/stat?type=2&start_timestamp=${start}&end_timestamp=${Math.floor(Date.now() / 1000)}`), { headers });
    const statData = dataOf(stat.data);
    const consumedToday = stat.status >= 200 && stat.status < 300 && responseSucceeded(stat.data) ? numberOf(value(statData, "quota", "used_quota")) : null;
    capabilities.todayUsage = consumedToday !== null;
    const planResponse = await optionalJson(apiUrl(account.baseUrl, "/api/subscription/self"), { headers });
    const planData = dataOf(planResponse.data);
    capabilities.plan = planResponse.status >= 200 && planResponse.status < 300 && responseSucceeded(planResponse.data);
    const directRemaining = numberOf(value(planData, "remaining_quota", "remainingQuota", "remain_quota"));
    const planTotal = numberOf(value(planData, "quota", "total_quota", "totalQuota"));
    const planUsed = numberOf(value(planData, "used_quota", "usedQuota"));
    const subscription = subscriptionQuota(planData);
    const planRemainingQuota = capabilities.plan ? directRemaining ?? (planTotal !== null && planUsed !== null ? Math.max(0, planTotal - planUsed) : subscription.remaining) : null;
    const planResetAt = capabilities.plan ? parseResetAt(planData) ?? subscription.resetAt : null;
    if (!capabilities.account) throw new Error(responseMessage(self.data));
    const unavailable: string[] = [];
    if (!capabilities.status) unavailable.push("站点信息");
    if (!capabilities.todayUsage) unavailable.push("今日统计");
    // Some sites have no subscription endpoint at all. Do not warn forever for them.
    if ((!capabilities.plan && (planResponse.status !== 404 || account.capabilities?.plan))
      || (account.usage?.planRemainingQuota != null && planRemainingQuota === null)) unavailable.push("套餐");
    return { capabilities, quotaPerUnit, balanceQuota, usedQuota, consumedToday, planRemainingQuota, planResetAt, unavailable };
  }
}

export function adapterError(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "请求超时（10 秒）";
  if (error instanceof Error) return error.message.slice(0, 300);
  return `同步失败（${nowIso()}）`;
}

export function sanitizeAdapterError(error: unknown, secret?: string): string {
  const rawMessage = error instanceof Error ? error.message : `同步失败（${nowIso()}）`;
  const redacted = (secret ? rawMessage.replaceAll(secret, "[已隐藏]") : rawMessage)
    .replace(/(?:sk-|Bearer\s*)[A-Za-z0-9._-]{8,}/gi, "[已隐藏]");
  return redacted.slice(0, 300);
}
