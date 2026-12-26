import { z } from "zod";
import { adapterNames, type AdapterName } from "@/lib/types";
import { MAX_MINOR } from "@/lib/finance";
import { optionalWorkspaceId } from "@/lib/workspace";

export class SameOriginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SameOriginError";
  }
}

export function adapterSupportsBaseUrl(adapter: AdapterName): boolean {
  return adapter === "newapi" || adapter === "oneapi" || adapter === "sub2api";
}

export function formatClientError(error: unknown, fallback: string): string {
  if (error instanceof z.ZodError) return fallback;
  if (error instanceof SyntaxError) return "请求 JSON 格式无效";
  if (error instanceof Error) {
    if (/SQLITE_|constraint failed|no such table/i.test(error.message)) return fallback;
    return error.message;
  }
  return fallback;
}

const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "日期无效");

export function isCalendarDate(value: string): boolean {
  return calendarDate.safeParse(value).success;
}

const accountBase = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["relay", "official"]),
  adapter: z.enum(adapterNames),
  baseUrl: z.string().trim().max(500).nullable().optional(),
  currency: z.string().trim().min(1).max(8),
  siteTimezone: z.string().trim().min(1).max(80),
  credential: z.string().trim().max(2000).optional(),
  credentialKind: z.enum(["account_token", "model_key"]),
});

export const accountSchema = accountBase.extend({
  currency: accountBase.shape.currency.default("USD"),
  siteTimezone: accountBase.shape.siteTimezone.default("Asia/Shanghai"),
  credentialKind: accountBase.shape.credentialKind.default("account_token"),
});

export function creationRequest(request: Request) {
  const key = request.headers.get("Idempotency-Key");
  return key == null ? undefined : z.uuid().parse(key);
}

export const accountPatchSchema = accountBase.partial().extend({ replaceSource: z.boolean().optional() });

export function assertCodexAccount(input: { kind?: string; credential?: string; baseUrl?: string | null }): void {
  if ((input.kind && input.kind !== "relay") || input.credential || input.baseUrl) {
    throw new Error("ChatGPT · Codex 通过服务器上的官方 Codex CLI 授权，请清空站点地址和访问凭据");
  }
}

const subscriptionBase = z.object({
  accountId: z.number().int().positive().nullable().optional(),
  includedAccountId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().min(1).max(100),
  priceMinor: z.number().int().nonnegative().max(MAX_MINOR).nullable(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).or(z.literal("")),
  billingCycle: z.enum(["monthly", "yearly", "custom"]),
  renewDate: calendarDate.nullable().optional(),
  autoRenew: z.boolean(),
  manualUsed: z.string().max(200),
  notes: z.string().max(2000),
});

export const subscriptionSchema = subscriptionBase.extend({
  billingStart: calendarDate.optional(),
  priceMinor: subscriptionBase.shape.priceMinor.default(null),
  currency: subscriptionBase.shape.currency.default(""),
  billingCycle: subscriptionBase.shape.billingCycle.default("custom"),
  autoRenew: subscriptionBase.shape.autoRenew.default(true),
  manualUsed: subscriptionBase.shape.manualUsed.default(""),
  notes: subscriptionBase.shape.notes.default(""),
});

export const subscriptionPatchSchema = subscriptionBase.partial();

export function safeUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("站点地址无效"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("站点地址只能使用 https");
  const allowPrivateHttp = optionalWorkspaceId() === 1 && process.env.AIW_ALLOW_PRIVATE_HOSTS === "true";
  if (url.protocol !== "https:" && !allowPrivateHttp) {
    throw new Error("为保护访问凭据，公网站点地址必须使用 HTTPS");
  }
  if (url.username || url.password || url.search || url.hash) throw new Error("站点地址不能包含账号、密码、查询参数或片段");
  return url.toString().replace(/\/$/, "");
}

export function sub2apiBaseUrl(value: string | null | undefined): string {
  const base = safeUrl(value);
  if (!base) throw new Error("请填写 Sub2API 站点地址");
  const url = new URL(base);
  if (url.protocol !== "https:" || !["/", "/v1"].includes(url.pathname)) {
    throw new Error("Sub2API 地址须为 HTTPS 站点根地址或以 /v1 结尾");
  }
  return url.origin;
}

export function assertSameOrigin(request: Request): void {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) return;
  const origin = request.headers.get("origin");
  if (!origin) throw new SameOriginError("缺少请求来源信息");
  const host = request.headers.get("host");
  let originUrl: URL;
  try { originUrl = new URL(origin); } catch { throw new SameOriginError("请求来源信息无效"); }
  if (!host || originUrl.host !== host) throw new SameOriginError("请求来源校验失败");
  const forwardedProtocol = process.env.AIW_TRUST_PROXY === "true"
    ? request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase()
    : undefined;
  const requestProtocol = forwardedProtocol === "http" || forwardedProtocol === "https"
    ? `${forwardedProtocol}:`
    : new URL(request.url).protocol;
  if (originUrl.protocol !== requestProtocol) throw new SameOriginError("请求来源协议校验失败");
}
