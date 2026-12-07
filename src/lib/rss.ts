import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, ProxyAgent, fetch as dispatchFetch, type RequestInit as DispatchOptions } from "undici";
import ipaddr from "ipaddr.js";

export interface DigestVideoLink {
  label: string;
  url: string;
}

export interface DigestEntry {
  number: string;
  section: string;
  title: string;
  url: string;
  summary: string;
  paragraphs: string[];
  links: string[];
}

export interface ParsedDailyDigest {
  issueTitle: string;
  videos: DigestVideoLink[];
  sections: string[];
  entries: DigestEntry[];
}

export interface ParsedFeedItem {
  externalId: string;
  title: string;
  titleZh?: string;
  url: string;
  publishedAt: string;
  rawExcerpt: string;
  contentJson: string;
}

const MAX_FEED_BYTES = 2 * 1024 * 1024;
const isPublicAddress = (value: string) => ipaddr.process(value).range() === "unicast";

export function resolveSafeFeedProxyUrl(): string {
  const raw = process.env.AIW_FEED_PROXY_URL?.trim() || "";
  if (!raw) return "";
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("AIW_FEED_PROXY_URL 代理地址无效");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("AIW_FEED_PROXY_URL 仅支持 HTTP 或 HTTPS 代理");
  }
  return parsed.href;
}

export async function assertSafeFeedUrl(urlValue: string) {
  const url = new URL(urlValue);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("订阅源仅支持 HTTP 或 HTTPS 协议");
  }
  if (url.username || url.password) {
    throw new Error("订阅源地址不能包含账号或密码");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname === "metadata.google.internal" ||
    hostname === "metadata.goog"
  ) {
    throw new Error("禁止抓取本机或局域网地址");
  }
  const literal = isIP(hostname);
  if (literal) {
    if (!isPublicAddress(hostname)) {
      throw new Error("订阅源解析到非公网地址，已拒绝连接");
    }
    return process.env.AIW_FEED_PROXY_URL?.trim() ? null : [{ address: hostname, family: literal }];
  }
  if (process.env.AIW_FEED_PROXY_URL?.trim()) {
    return null;
  }
  const addresses = await lookup(hostname, { all: true, order: "verbatim" });
  if (addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("订阅源解析到非公网地址，已拒绝连接");
  }
  return addresses;
}

export async function fetchFeedXml(initialUrl: string, maxRedirects = 3): Promise<string> {
  const proxyUrl = resolveSafeFeedProxyUrl();
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const addresses = await assertSafeFeedUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let dispatcher: Agent | ProxyAgent | undefined;

    try {
      if (proxyUrl) {
        dispatcher = new ProxyAgent(proxyUrl);
      } else if (addresses) {
        dispatcher = new Agent({
          connect: {
            autoSelectFamily: true,
            lookup: (_hostname, options, callback) => {
              const selected = options.family ? addresses.filter(({ family }) => family === options.family) : addresses;
              if (!selected.length) return callback(Object.assign(new Error("源站无可用公网地址"), { code: "ENOTFOUND" }), "", 0);
              if (options.all) return callback(null, selected);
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
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1",
          "User-Agent": "ai-workbench-feed/0.2 (+https://github.com)",
        },
      };

      const response = dispatcher
        ? await dispatchFetch(currentUrl, { ...(init as DispatchOptions), dispatcher })
        : await fetch(currentUrl, init);

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location || hop === maxRedirects) {
          throw new Error("订阅源重定向次数过多或缺少跳转地址");
        }
        currentUrl = new URL(location, currentUrl).href;
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel();
        throw new Error(`源站返回 HTTP ${response.status}`);
      }

      const reader = response.body?.getReader();
      let xml = "";
      let size = 0;
      if (reader) {
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_FEED_BYTES) {
            await reader.cancel();
            break;
          }
          xml += decoder.decode(value, { stream: true });
        }
        xml += decoder.decode();
      }
      return xml;
    } finally {
      clearTimeout(timer);
      if (dispatcher) await dispatcher.close();
    }
  }

  throw new Error("订阅源抓取失败");
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function stripHtml(input: string): string {
  return decodeXmlEntities(input)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function readTag(block: string, names: string[]): string {
  for (const name of names) {
    const escaped = name.replace(":", "\\:");
    const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
    const match = block.match(regex);
    if (match && match[1].trim()) return match[1].trim();
  }
  return "";
}

function readAtomLink(block: string): string {
  const linkTags = [...block.matchAll(/<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi)];
  let fallback = "";
  for (const match of linkTags) {
    const attrs = match[1] ?? "";
    const inner = match[2]?.trim() ?? "";
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const href = decodeXmlEntities(hrefMatch?.[1] ?? hrefMatch?.[2] ?? inner).trim();
    if (!href) continue;
    const relMatch = attrs.match(/\brel\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const rel = (relMatch?.[1] ?? relMatch?.[2] ?? "alternate").toLowerCase();
    if (rel === "alternate") return href;
    if (!fallback) fallback = href;
  }
  return fallback;
}

function safeItemUrl(raw: string, fallbackBase?: string): string | null {
  const clean = decodeXmlEntities(raw).trim();
  if (!clean) return null;
  try {
    const resolved = fallbackBase ? new URL(clean, fallbackBase) : new URL(clean);
    if (!["http:", "https:"].includes(resolved.protocol)) return null;
    if (resolved.username || resolved.password) return null;
    return resolved.href;
  } catch {
    return null;
  }
}

function normalizePublishedAt(raw: string, nowMs: number): string {
  const clean = stripHtml(raw);
  if (!clean) return new Date(nowMs).toISOString();
  const parsed = Date.parse(clean);
  if (!Number.isFinite(parsed)) return new Date(nowMs).toISOString();
  const clamped = Math.min(parsed, nowMs + 86_400_000);
  return new Date(clamped).toISOString();
}

function extractFirstHref(htmlFragment: string, fallbackBase?: string): string {
  const m = htmlFragment.match(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  if (!m) return "";
  return safeItemUrl(m[1] ?? m[2] ?? "", fallbackBase) ?? "";
}

function extractAllAnchors(htmlFragment: string, fallbackBase?: string): { label: string; url: string }[] {
  const out: { label: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const match of htmlFragment.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = safeItemUrl(match[1] ?? match[2] ?? "", fallbackBase);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ label: stripHtml(match[3] ?? "").slice(0, 80) || url, url });
  }
  return out;
}

/**
 * Parses Juya AI Daily's structured HTML inside <content:encoded> into pure, XSS-safe JSON.
 * Returns null if the HTML does not match a multi-section daily digest format.
 */
export function parseJuyaDigestHtml(rawEncoded: string, issueUrl?: string): ParsedDailyDigest | null {
  if (!rawEncoded || rawEncoded.length < 120) return null;
  const html = decodeXmlEntities(rawEncoded);
  if (!/<h2\b/i.test(html) || !/<h3\b/i.test(html)) return null;

  const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const issueTitle = stripHtml(h1Match?.[1] ?? "").slice(0, 120);

  // Extract optional video edition links (e.g. YouTube / Bilibili)
  const videos: DigestVideoLink[] = [];
  const videoParaMatch = html.match(/<p\b[^>]*>[\s\S]*?视频版[\s\S]*?<\/p>/i);
  if (videoParaMatch) {
    for (const a of extractAllAnchors(videoParaMatch[0], issueUrl)) {
      if (a.label) videos.push(a);
    }
  }

  const entries: DigestEntry[] = [];
  const sectionsOrder: string[] = [];
  const addSection = (name: string) => {
    if (name && !sectionsOrder.includes(name)) sectionsOrder.push(name);
  };

  // Juya places an <hr> between the top overview list and the detailed section-by-section entries.
  const firstHr = html.search(/<hr\b[^>]*\/?>/i);
  const detailHtml = firstHr >= 0 ? html.slice(firstHr) : "";

  if (detailHtml) {
    const headingRegex = /<(h2|h3)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    const markers: { tag: "h2" | "h3"; inner: string; start: number; end: number }[] = [];
    for (const m of detailHtml.matchAll(headingRegex)) {
      markers.push({
        tag: m[1].toLowerCase() as "h2" | "h3",
        inner: m[2] ?? "",
        start: m.index ?? 0,
        end: (m.index ?? 0) + m[0].length,
      });
    }

    let currentSection = "要闻";
    for (let i = 0; i < markers.length; i += 1) {
      const marker = markers[i];
      if (marker.tag === "h2") {
        const sec = stripHtml(marker.inner).slice(0, 40);
        if (sec && sec !== "概览") {
          currentSection = sec;
          addSection(currentSection);
        }
        continue;
      }

      const nextStart = markers[i + 1]?.start ?? detailHtml.length;
      const bodySlice = detailHtml.slice(marker.end, nextStart);
      const codeMatch = marker.inner.match(/<code\b[^>]*>([\s\S]*?)<\/code>/i);
      const num = stripHtml(codeMatch?.[1] ?? "").slice(0, 12);
      const titleClean = stripHtml(marker.inner.replace(/<code\b[^>]*>[\s\S]*?<\/code>/gi, " "))
        .replace(/↗/g, "")
        .trim()
        .slice(0, 200);
      if (!titleClean) continue;

      const primaryUrl = extractFirstHref(marker.inner, issueUrl);
      const quoteMatch = bodySlice.match(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/i);
      const summary = stripHtml(quoteMatch?.[1] ?? "").slice(0, 500);

      const paragraphs: string[] = [];
      for (const pMatch of bodySlice.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
        const pHtml = pMatch[1] ?? "";
        if (/<img\b/i.test(pHtml) && !stripHtml(pHtml)) continue;
        const text = stripHtml(pHtml);
        if (!text || text === "相关链接：" || text === "相关链接:") continue;
        paragraphs.push(text.slice(0, 900));
        if (paragraphs.length >= 6) break;
      }

      const links: string[] = [];
      const linkSeen = new Set<string>();
      for (const ulMatch of bodySlice.matchAll(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi)) {
        for (const a of extractAllAnchors(ulMatch[1] ?? "", issueUrl)) {
          if (!linkSeen.has(a.url)) {
            linkSeen.add(a.url);
            links.push(a.url);
          }
        }
      }

      const finalUrl = primaryUrl || links[0] || issueUrl || "";
      addSection(currentSection);
      entries.push({
        number: num || `#${entries.length + 1}`,
        section: currentSection,
        title: titleClean,
        url: finalUrl,
        summary: summary || paragraphs[0] || "",
        paragraphs,
        links: links.slice(0, 5),
      });
    }
  }

  // Fallback: if no detailed entries after <hr>, parse overview <h3>Section</h3><ul><li>...</li></ul>
  if (entries.length === 0) {
    const overviewBlock = firstHr >= 0 ? html.slice(0, firstHr) : html;
    const secRegex = /<h3\b[^>]*>([\s\S]*?)<\/h3>\s*<ul\b[^>]*>([\s\S]*?)<\/ul>/gi;
    for (const m of overviewBlock.matchAll(secRegex)) {
      const sec = stripHtml(m[1] ?? "").slice(0, 40) || "要闻";
      addSection(sec);
      for (const li of (m[2] ?? "").matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        const inner = li[1] ?? "";
        const codeMatch = inner.match(/<code\b[^>]*>([\s\S]*?)<\/code>/i);
        const num = stripHtml(codeMatch?.[1] ?? "").slice(0, 12);
        const url = extractFirstHref(inner, issueUrl) || issueUrl || "";
        const title = stripHtml(inner.replace(/<code\b[^>]*>[\s\S]*?<\/code>/gi, " ").replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, " "))
          .replace(/↗/g, "")
          .trim()
          .slice(0, 200);
        if (!title) continue;
        entries.push({
          number: num || `#${entries.length + 1}`,
          section: sec,
          title,
          url,
          summary: "",
          paragraphs: [],
          links: url ? [url] : [],
        });
      }
    }
  }

  if (entries.length < 2) return null;

  return {
    issueTitle,
    videos,
    sections: sectionsOrder,
    entries: entries.slice(0, 60),
  };
}

export function parseDigestJson(raw: string): ParsedDailyDigest | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ParsedDailyDigest;
    if (!parsed || !Array.isArray(parsed.entries) || parsed.entries.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseFeedXml(xml: string, fallbackBaseUrl?: string, nowMs = Date.now()): ParsedFeedItem[] {
  const results: ParsedFeedItem[] = [];
  const seen = new Set<string>();

  const rssItems = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => ({ kind: "rss" as const, body: m[1] }));
  const atomEntries = rssItems.length
    ? []
    : [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map((m) => ({ kind: "atom" as const, body: m[1] }));
  const blocks = rssItems.length ? rssItems : atomEntries;

  for (const block of blocks) {
    const rawTitle = readTag(block.body, ["title"]);
    const title = stripHtml(rawTitle).slice(0, 220);
    if (!title) continue;

    const rawLink = block.kind === "rss"
      ? readTag(block.body, ["link"]) || readAtomLink(block.body)
      : readAtomLink(block.body) || readTag(block.body, ["link"]);
    const url = safeItemUrl(rawLink, fallbackBaseUrl);
    if (!url) continue;

    const rawGuid = stripHtml(readTag(block.body, ["guid", "id"]));
    const externalSeed = rawGuid || url;
    const externalId = createHash("sha256").update(externalSeed).digest("hex").slice(0, 32);
    if (seen.has(externalId)) continue;
    seen.add(externalId);

    const rawDate = readTag(block.body, ["pubDate", "published", "updated", "dc:date"]);
    const publishedAt = normalizePublishedAt(rawDate, nowMs);

    const rawEncoded = readTag(block.body, ["content:encoded", "content"]);
    const digest = rawEncoded ? parseJuyaDigestHtml(rawEncoded, url) : null;
    const contentJson = digest ? JSON.stringify(digest) : "";

    const rawDesc = readTag(block.body, ["description", "summary"]) || rawEncoded;
    const rawExcerpt = stripHtml(rawDesc).slice(0, 700);

    results.push({
      externalId,
      title,
      titleZh: digest?.issueTitle || undefined,
      url,
      publishedAt,
      rawExcerpt,
      contentJson,
    });
  }

  return results;
}
