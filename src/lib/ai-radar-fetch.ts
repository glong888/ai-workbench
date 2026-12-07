import { Agent, ProxyAgent, fetch as dispatchFetch, type RequestInit as DispatchOptions } from "undici";
import { assertSafeFeedUrl, resolveSafeFeedProxyUrl } from "@/lib/rss";

export const MAX_RADAR_BYTES = 4 * 1024 * 1024;

export class AntiBotGateError extends Error {
  constructor(message = "目标站点触发访问校验，已跳过并保留本地数据") {
    super(message);
    this.name = "AntiBotGateError";
  }
}

export interface PublicFetchResult {
  url: string;
  status: number;
  contentType: string;
  body: string;
}

export async function fetchPublicUrl(
  initialUrl: string,
  options?: { accept?: string; timeoutMs?: number; maxRedirects?: number; maxBytes?: number },
): Promise<PublicFetchResult> {
  const proxyUrl = resolveSafeFeedProxyUrl();
  const maxRedirects = options?.maxRedirects ?? 3;
  const maxBytes = options?.maxBytes ?? MAX_RADAR_BYTES;
  const timeoutMs = options?.timeoutMs ?? 15_000;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const addresses = await assertSafeFeedUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let dispatcher: Agent | ProxyAgent | undefined;

    try {
      if (proxyUrl) {
        dispatcher = new ProxyAgent(proxyUrl);
      } else if (addresses) {
        dispatcher = new Agent({
          connectTimeout: Math.min(timeoutMs, 20_000),
          connect: {
            autoSelectFamily: true,
            lookup: (_hostname, lookupOpts, callback) => {
              const selected = lookupOpts.family
                ? addresses.filter(({ family }) => family === lookupOpts.family)
                : addresses;
              if (!selected.length) {
                return callback(Object.assign(new Error("源站无可用公网地址"), { code: "ENOTFOUND" }), "", 0);
              }
              if (lookupOpts.all) return callback(null, selected);
              callback(null, selected[0].address, selected[0].family);
            },
          },
        });
      }

      const init: RequestInit = {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: options?.accept ?? "application/json, text/html;q=0.9, */*;q=0.1",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
      };

      const response = dispatcher
        ? await dispatchFetch(currentUrl, { ...(init as DispatchOptions), dispatcher })
        : await fetch(currentUrl, init);

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location || hop === maxRedirects) {
          throw new Error("重定向次数过多或缺少跳转地址");
        }
        currentUrl = new URL(location, currentUrl).href;
        continue;
      }

      const contentType = response.headers.get("content-type") ?? "";
      const cfMitigated = response.headers.get("cf-mitigated") ?? "";
      if (cfMitigated) {
        await response.body?.cancel();
        throw new AntiBotGateError();
      }

      if (response.status < 200 || response.status >= 300) {
        const preview = await response.text().catch(() => "");
        if (
          (response.status === 403 || response.status === 503) &&
          /just a moment|cf-browser-verification|captcha|turnstile/i.test(preview)
        ) {
          throw new AntiBotGateError();
        }
        throw new Error(`源站返回 HTTP ${response.status}`);
      }

      const reader = response.body?.getReader();
      if (!reader) return { url: currentUrl, status: response.status, contentType, body: "" };
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(`响应体积超过上限（${Math.round(maxBytes / 1024 / 1024)}MB）`);
        }
        chunks.push(value);
      }
      const body = Buffer.concat(chunks).toString("utf8");
      if (/just a moment|cf-browser-verification|turnstile/i.test(body.slice(0, 4096))) {
        throw new AntiBotGateError();
      }
      return { url: currentUrl, status: response.status, contentType, body };
    } finally {
      clearTimeout(timer);
      if (dispatcher) {
        void dispatcher.close().catch(() => {});
      }
    }
  }

  throw new Error("抓取失败");
}
