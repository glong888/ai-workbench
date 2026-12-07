import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, fetch as dispatchFetch, type RequestInit as DispatchOptions } from "undici";
import ipaddr from "ipaddr.js";
import { optionalWorkspaceId } from "@/lib/workspace";

const isPublicAddress = (value: string) => ipaddr.process(value).range() === "unicast";

async function resolveTarget(urlValue: string) {
  const url = new URL(urlValue);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("站点地址只能使用 HTTP 或 HTTPS");
  const allowPrivate = optionalWorkspaceId() === 1 && process.env.AIW_ALLOW_PRIVATE_HOSTS === "true";
  if (allowPrivate) return null;
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) throw new Error("默认禁止访问本机或局域网地址");
  const literal = isIP(hostname);
  const addresses = literal ? [{ address: hostname, family: literal }] : await lookup(hostname, { all: true, order: "verbatim" });
  if (addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) throw new Error("站点地址解析到非公网地址，已拒绝连接");
  if (url.protocol !== "https:") throw new Error("为保护访问凭据，公网站点地址必须使用 HTTPS");
  return addresses;
}

export async function fetchJson(url: string, init: RequestInit = {}): Promise<{ status: number; data: unknown }> {
  const addresses = await resolveTarget(url);
  if (!addresses) return fetchJsonRaw(url, init);
  // Reuse the verified DNS answers at connection time while preserving HTTP Host and TLS SNI.
  const agent = new Agent({ connect: { autoSelectFamily: true, lookup: (_hostname, options, callback) => {
    const selected = options.family ? addresses.filter(({ family }) => family === options.family) : addresses;
    if (!selected.length) return callback(Object.assign(new Error("站点没有可用地址"), { code: "ENOTFOUND" }), "", 0);
    if (options.all) return callback(null, selected);
    callback(null, selected[0].address, selected[0].family);
  } } });
  try { return await fetchJsonRaw(url, init, agent); }
  finally { await agent.destroy(); }
}

/** Fetch from a hardcoded external URL without SSRF checking. */
export async function fetchJsonExternal(url: string, init: RequestInit = {}): Promise<{ status: number; data: unknown }> {
  return fetchJsonRaw(url, init);
}

async function fetchJsonRaw(url: string, init: RequestInit, dispatcher?: Agent): Promise<{ status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const options: RequestInit = {
      ...init,
      redirect: "error",
      signal: controller.signal,
      headers: { Accept: "application/json", "User-Agent": "ai-workbench/0.1", ...(init.headers || {}) },
    };
    const response = dispatcher ? await dispatchFetch(url, { ...options as DispatchOptions, dispatcher }) : await fetch(url, options);
    const reader = response.body?.getReader();
    let text = "";
    let size = 0;
    if (reader) {
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1_000_000) {
          await reader.cancel();
          throw new Error("站点响应超过 1 MB 限制");
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    }
    let data: unknown = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 500) }; }
    return { status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export function apiUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export function bearer(secret: string): HeadersInit {
  return { Authorization: `Bearer ${secret}` };
}

export function dataOf(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return {};
  const record = value as Record<string, unknown>;
  if (record.data && typeof record.data === "object") return record.data as Record<string, unknown>;
  return record;
}

export function responseSucceeded(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.success !== false && record.data !== null && record.data !== undefined;
}

export function responseMessage(value: unknown): string {
  if (!value || typeof value !== "object") return "站点返回无效响应";
  const message = (value as Record<string, unknown>).message;
  return typeof message === "string" ? message.slice(0, 180) : "站点请求失败";
}

export function numberOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Math.round(Number(value));
  return null;
}
