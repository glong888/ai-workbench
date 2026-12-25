import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, fetch as dispatchFetch, type RequestInit as DispatchOptions } from "undici";
import ipaddr from "ipaddr.js";
import type { z } from "zod";
import {
  consumeSiteAiQuota,
  readSiteAiCache,
  readUserDailyAiCalls,
  readUserDailySkillCompareCalls,
  recordSiteAiTokens,
  releaseSiteAiQuota,
  reserveSkillCompareQuota,
  resolveSiteAiConfig,
  SKILL_COMPARE_DAILY_LIMIT,
  SYSTEM_DAILY_SUMMARY_LIMIT,
  writeSiteAiCache,
  type ResolvedSiteAiConfig,
  type SiteAiFeature,
} from "@/db/site-ai";
import { SKILL_DEMO_MAX_CHARS, type DemoRenderMode } from "@/lib/library";
import { scrubSensitiveForAi } from "@/lib/redact";
import { sanitizeDemoHtml } from "@/lib/skill-demo-html";
import { todayInTimezone } from "@/lib/time";

export class SiteAiError extends Error {
  status: number;
  code: "disabled" | "quota" | "upstream" | "parse" | "config";
  /** Set when the upstream completed (and billed) the request but the reply was unusable. */
  usage?: { inputTokens: number; outputTokens: number };

  constructor(message: string, status: number, code: SiteAiError["code"], usage?: SiteAiError["usage"]) {
    super(message);
    this.name = "SiteAiError";
    this.status = status;
    this.code = code;
    this.usage = usage;
  }
}

const isPublicAddress = (value: string) => ipaddr.process(value).range() === "unicast";

async function resolveSafeAiAddresses(urlValue: string) {
  const url = new URL(urlValue);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new SiteAiError("AI 接口地址只能使用 HTTPS", 400, "config");
  }
  if (process.env.AIW_ALLOW_PRIVATE_HOSTS === "true") return null;
  if (url.protocol !== "https:") {
    throw new SiteAiError("为保护 API Key，公网 AI 接口地址必须使用 HTTPS（连接内网 HTTP 需开启 AIW_ALLOW_PRIVATE_HOSTS=true）", 400, "config");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new SiteAiError("默认禁止访问本机或局域网地址，如需连接内网中转请在 .env.local 启用 AIW_ALLOW_PRIVATE_HOSTS=true", 400, "config");
  }
  const literal = isIP(hostname);
  const addresses = literal ? [{ address: hostname, family: literal }] : await lookup(hostname, { all: true, order: "verbatim" });
  if (addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new SiteAiError("AI 接口地址解析到非公网地址，已拒绝连接", 400, "config");
  }
  return addresses;
}

/**
 * Normalizes an OpenAI-compatible base URL into the chat completions endpoint.
 * Supports:
 * - https://api.openai.com -> https://api.openai.com/v1/chat/completions
 * - https://api.deepseek.com/v1 -> https://api.deepseek.com/v1/chat/completions
 * - https://open.bigmodel.cn/api/paas/v4 -> https://open.bigmodel.cn/api/paas/v4/chat/completions
 * - https://example.com/v1/chat/completions -> unchanged
 */
export function buildChatCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  const url = new URL(clean);
  const path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/chat/completions")) return `${url.origin}${path}`;
  if (/\/v\d+(?:alpha|beta)?$/i.test(path) || /\/openai$/i.test(path)) {
    return `${url.origin}${path}/chat/completions`;
  }
  if (!path) return `${url.origin}/v1/chat/completions`;
  return `${url.origin}${path}/chat/completions`;
}

export function extractJsonFromModelText(raw: string): unknown {
  // Remove reasoning blocks produced by R1 / thinking models.
  const withoutThinking = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^[\s\S]*?<\/think>/i, "")
    .trim();
  const fenced = withoutThinking.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const candidate = (fenced ? fenced[1] : withoutThinking).trim();

  const tryParse = (text: string): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch {
      const repaired = text.replace(/,\s*([}\]])/g, "$1");
      if (repaired !== text) {
        try {
          return { ok: true, value: JSON.parse(repaired) };
        } catch {
          return { ok: false };
        }
      }
      return { ok: false };
    }
  };

  const direct = tryParse(candidate);
  if (direct.ok) return direct.value;

  // Fallback: locate outermost JSON object or array.
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const obj = tryParse(candidate.slice(firstBrace, lastBrace + 1));
    if (obj.ok) return obj.value;
  }
  const firstBracket = candidate.indexOf("[");
  const lastBracket = candidate.lastIndexOf("]");
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    const arr = tryParse(candidate.slice(firstBracket, lastBracket + 1));
    if (arr.ok) return arr.value;
  }
  throw new Error("模型未返回有效的 JSON 格式");
}

export function hashAiCacheKey(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 40);
}

export type AiFetchLike = (url: string, init: RequestInit) => Promise<{ status: number; text: string }>;

async function defaultSafeFetch(url: string, init: RequestInit): Promise<{ status: number; text: string }> {
  const addresses = await resolveSafeAiAddresses(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  let agent: Agent | undefined;
  try {
    if (addresses) {
      agent = new Agent({
        connect: {
          autoSelectFamily: true,
          lookup: (_hostname, options, callback) => {
            const selected = options.family ? addresses.filter(({ family }) => family === options.family) : addresses;
            if (!selected.length) return callback(Object.assign(new Error("接口没有可用地址"), { code: "ENOTFOUND" }), "", 0);
            if (options.all) return callback(null, selected);
            callback(null, selected[0].address, selected[0].family);
          },
        },
      });
    }
    const reqInit: RequestInit = {
      ...init,
      redirect: "error",
      signal: controller.signal,
    };
    const response = agent
      ? await dispatchFetch(url, { ...(reqInit as DispatchOptions), dispatcher: agent })
      : await fetch(url, reqInit);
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
          throw new SiteAiError("AI 接口返回内容过大", 502, "upstream");
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    }
    return { status: response.status, text };
  } catch (error) {
    if (error instanceof SiteAiError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new SiteAiError("AI 接口请求超时，请稍后再试", 504, "upstream");
    }
    throw new SiteAiError(error instanceof Error ? `AI 接口连接失败：${error.message.slice(0, 120)}` : "AI 接口连接失败", 502, "upstream");
  } finally {
    clearTimeout(timer);
    if (agent) await agent.destroy();
  }
}

interface RawChatCompletion {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | Array<{ type?: string; text?: string }> | null;
      reasoning_content?: string | null;
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
}

function readMessageContent(parsed: RawChatCompletion): { content: string; finishReason: string } {
  const choice = parsed.choices?.[0];
  const finishReason = String(choice?.finish_reason ?? "");
  const rawContent = choice?.message?.content;
  let content = "";
  if (typeof rawContent === "string") {
    content = rawContent.trim();
  } else if (Array.isArray(rawContent)) {
    content = rawContent
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("\n")
      .trim();
  }
  if (!content && typeof choice?.message?.reasoning_content === "string") {
    const reasoning = choice.message.reasoning_content.trim();
    if (reasoning.includes("{") && reasoning.includes("}")) {
      content = reasoning;
    }
  }
  return { content, finishReason };
}

function isUnsupportedJsonModeError(status: number, detail: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /response_format|json_object|json mode|unsupported|invalid.*parameter|unknown.*field/i.test(detail);
}

async function requestChatCompletion(
  config: Pick<ResolvedSiteAiConfig, "baseUrl" | "apiKey" | "model">,
  messages: Array<{ role: "system" | "user"; content: string }>,
  maxTokens: number,
  temperature: number,
  fetchImpl: AiFetchLike = defaultSafeFetch,
  options?: { jsonMode?: boolean },
): Promise<{ content: string; finishReason: string; inputTokens: number; outputTokens: number }> {
  const endpoint = buildChatCompletionsUrl(config.baseUrl);
  const send = async (useJsonMode: boolean) => {
    const payload: Record<string, unknown> = {
      model: config.model,
      temperature,
      max_tokens: maxTokens,
      messages,
    };
    if (useJsonMode) {
      payload.response_format = { type: "json_object" };
    }
    return fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${config.apiKey}`,
        "User-Agent": "ai-workbench/0.1",
      },
      body: JSON.stringify(payload),
    });
  };

  let { status, text } = await send(Boolean(options?.jsonMode));

  if (options?.jsonMode && (status === 400 || status === 422)) {
    let errText = text;
    try {
      const errJson = JSON.parse(text) as RawChatCompletion;
      if (errJson.error?.message) errText = String(errJson.error.message);
    } catch {
      // Keep raw text for error pattern check.
    }
    if (isUnsupportedJsonModeError(status, errText) || status === 400) {
      ({ status, text } = await send(false));
    }
  }

  let parsed: RawChatCompletion;
  try {
    parsed = JSON.parse(text) as RawChatCompletion;
  } catch {
    throw new SiteAiError(`AI 接口返回了非 JSON 响应（HTTP ${status}）`, 502, "upstream");
  }

  if (status < 200 || status >= 300) {
    const detail = parsed.error?.message ? `：${String(parsed.error.message).slice(0, 140)}` : "";
    throw new SiteAiError(`AI 接口返回错误（HTTP ${status}）${detail}`, status === 429 ? 429 : 502, "upstream");
  }

  const { content, finishReason } = readMessageContent(parsed);
  const inputTokens = Number(parsed.usage?.prompt_tokens ?? 0);
  const outputTokens = Number(parsed.usage?.completion_tokens ?? 0);
  if (!content) {
    const hint = finishReason === "length" ? "AI 思考过程耗尽输出长度，正在重试" : "AI 接口未返回有效文本内容";
    throw new SiteAiError(hint, 502, "upstream", { inputTokens, outputTokens });
  }

  return { content, finishReason, inputTokens, outputTokens };
}

export interface CallSiteAiJsonOptions<T> {
  userId: number;
  feature: Exclude<SiteAiFeature, "test">;
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  normalize?: (raw: unknown) => unknown;
  cacheKey?: string;
  cacheTtlMs?: number;
  bypassCache?: boolean;
  maxTokens?: number;
  temperature?: number;
  fetchImpl?: AiFetchLike;
}

export interface SiteAiJsonResult<T> {
  data: T;
  cached: boolean;
  model: string;
  createdAt: string;
  remainingToday: number;
}

function shouldRetrySiteAiError(error: unknown): boolean {
  if (!(error instanceof SiteAiError)) return false;
  if (error.code === "parse") return true;
  if (error.code === "upstream" && error.status >= 500) return true;
  return false;
}

export async function callSiteAiJson<T>(options: CallSiteAiJsonOptions<T>): Promise<SiteAiJsonResult<T>> {
  const config = resolveSiteAiConfig();
  if (!config.enabled || !config.configured) {
    throw new SiteAiError("站长尚未启用或配置站点 AI 引擎，请联系站长在系统设置中完成配置", 503, "disabled");
  }

  const nowMs = Date.now();
  const isSystem = options.userId === 0 || options.feature === "news_summary";
  const dailyLimit = isSystem ? SYSTEM_DAILY_SUMMARY_LIMIT : config.dailyUserLimit;

  if (options.cacheKey && !options.bypassCache) {
    const hit = readSiteAiCache<T>(options.feature, options.cacheKey, nowMs);
    if (hit) {
      const normalizedHit = options.normalize ? options.normalize(hit.data) : hit.data;
      const parsed = options.schema.safeParse(normalizedHit);
      if (parsed.success) {
        const used = isSystem ? 0 : readUserDailyAiCalls(options.userId);
        return {
          data: parsed.data,
          cached: true,
          model: hit.model || config.model,
          createdAt: hit.createdAt,
          remainingToday: Math.max(0, dailyLimit - used),
        };
      }
    }
  }

  // Reserve before dispatching so parallel requests cannot all pass the same check.
  const usageDate = todayInTimezone();
  const quota = consumeSiteAiQuota(options.userId, options.feature, dailyLimit, usageDate);
  if (!quota.allowed) {
    throw new SiteAiError(`今日站点 AI 使用次数已达上限（${dailyLimit} 次/天），请明天再试`, 429, "quota");
  }

  const baseMaxTokens = options.maxTokens ?? 1400;
  const baseTemp = options.temperature ?? 0.3;
  let validatedData: T | null = null;
  let billed = false;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let lastError: unknown = null;

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const retryNote = attempt === 1
        ? "\n\n【重要提醒】上一次输出未通过 JSON 校验或被截断。请不要输出任何思考过程、前缀说明或 Markdown 代码块，严格只输出一个简明完整的合法 JSON 对象。"
        : "";
      try {
        const completion = await requestChatCompletion(
          config,
          [
            { role: "system", content: `${options.systemPrompt}${retryNote}` },
            { role: "user", content: options.userPrompt },
          ],
          attempt === 0 ? baseMaxTokens : Math.min(4000, Math.round(baseMaxTokens * 1.4)),
          attempt === 0 ? baseTemp : Math.min(baseTemp, 0.15),
          options.fetchImpl,
          { jsonMode: attempt === 0 },
        );

        billed = true;
        totalInputTokens += completion.inputTokens;
        totalOutputTokens += completion.outputTokens;

        let rawJson: unknown;
        try {
          rawJson = extractJsonFromModelText(completion.content);
        } catch {
          throw new SiteAiError("AI 返回结果格式异常，请稍后重试", 502, "parse");
        }

        const candidate = options.normalize ? options.normalize(rawJson) : rawJson;
        const validated = options.schema.safeParse(candidate);
        if (!validated.success) {
          throw new SiteAiError("AI 返回字段不完整，请稍后重试", 502, "parse");
        }

        validatedData = validated.data;
        break;
      } catch (error) {
        lastError = error;
        if (error instanceof SiteAiError && error.usage) {
          billed = true;
          totalInputTokens += error.usage.inputTokens;
          totalOutputTokens += error.usage.outputTokens;
        }
        if (attempt === 0 && shouldRetrySiteAiError(error)) {
          continue;
        }
        throw error;
      }
    }

    if (validatedData === null) {
      throw lastError instanceof Error ? lastError : new SiteAiError("AI 返回结果异常，请稍后重试", 502, "parse");
    }
  } finally {
    // Unusable replies still cost money and keep the reservation. Outages do not.
    if (billed) recordSiteAiTokens(options.userId, options.feature, totalInputTokens, totalOutputTokens, usageDate);
    else releaseSiteAiQuota(options.userId, options.feature, usageDate);
  }

  const createdAt = new Date(nowMs).toISOString();
  if (options.cacheKey && options.cacheTtlMs) {
    writeSiteAiCache(options.feature, options.cacheKey, validatedData, config.model, options.cacheTtlMs, nowMs);
  }

  return {
    data: validatedData,
    cached: false,
    model: config.model,
    createdAt,
    remainingToday: quota.remaining,
  };
}

const SKILL_COMPARE_CONCURRENCY_LIMIT = 2;
const SKILL_COMPARE_CACHE_TTL_MS = 24 * 60 * 60_000;
const SKILL_BODY_PROMPT_CAP = 60_000;
let activeSkillCompareRequests = 0;

function stripThinkingAndExtractOutput(raw: string, renderMode: DemoRenderMode): string {
  const withoutThinking = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^[\s\S]*?<\/think>/i, "")
    .trim();
  const output = renderMode === "html"
    ? sanitizeDemoHtml((withoutThinking.match(/```(?:html|htm)?\s*([\s\S]*?)(?:```|$)/i)?.[1] ?? withoutThinking).trim())
    : withoutThinking;
  if (output.length > SKILL_DEMO_MAX_CHARS) {
    throw new SiteAiError(`生成的对比内容超过 ${SKILL_DEMO_MAX_CHARS.toLocaleString()} 字上限，请精简题目后重试`, 502, "parse");
  }
  return output;
}

export interface CallSiteAiSkillCompareOptions {
  userId: number;
  skillId: string;
  skillTitle: string;
  skillBody: string;
  skillVersionTag: string;
  userPrompt: string;
  renderMode: DemoRenderMode;
  dailyLimit?: number;
  bypassCache?: boolean;
  fetchImpl?: AiFetchLike;
}

export interface SiteAiSkillCompareResult {
  baseline: string;
  outcome: string;
  cached: boolean;
  model: string;
  createdAt: string;
  remainingToday: number;
  dailyLimit: number;
}

/**
 * Runs a strict 2-request parallel comparison ("without Skill" vs "with Skill")
 * using plain text completions (no JSON-mode fallback or retry amplification),
 * with pre-flight atomic quota reservation, per-user isolated caching, and a concurrency guard.
 */
export async function callSiteAiSkillCompare(
  options: CallSiteAiSkillCompareOptions,
): Promise<SiteAiSkillCompareResult> {
  const config = resolveSiteAiConfig();
  if (!config.enabled || !config.configured) {
    throw new SiteAiError("站长尚未启用或配置站点 AI 引擎，暂无法现场实测", 503, "disabled");
  }

  const dailyLimit = Math.max(1, options.dailyLimit ?? SKILL_COMPARE_DAILY_LIMIT);
  const nowMs = Date.now();
  const usageDate = todayInTimezone();
  // Scrub ALL user-authored fields (title, Skill body, and prompt) before sending to external LLM or hashing cache.
  const safeSkillTitle = scrubSensitiveForAi(options.skillTitle.trim()).text;
  const safeSkillBody = scrubSensitiveForAi(options.skillBody.trim().slice(0, SKILL_BODY_PROMPT_CAP)).text;
  const safeUserPrompt = scrubSensitiveForAi(options.userPrompt.trim()).text;
  const normalizedEndpoint = buildChatCompletionsUrl(config.baseUrl);
  const cacheKey = hashAiCacheKey({
    userId: options.userId,
    skillId: options.skillId,
    skillTitle: safeSkillTitle,
    skillVersionTag: options.skillVersionTag,
    bodyHash: hashAiCacheKey(safeSkillBody),
    prompt: safeUserPrompt,
    renderMode: options.renderMode,
    endpoint: normalizedEndpoint,
    model: config.model,
    v: 5,
  });

  if (!options.bypassCache) {
    const hit = readSiteAiCache<{ baseline: string; outcome: string }>("skill_compare", cacheKey, nowMs);
    if (
      hit
      && typeof hit.data?.baseline === "string"
      && typeof hit.data?.outcome === "string"
      && hit.data.baseline.length <= SKILL_DEMO_MAX_CHARS
      && hit.data.outcome.length <= SKILL_DEMO_MAX_CHARS
    ) {
      const used = readUserDailySkillCompareCalls(options.userId, usageDate);
      return {
        baseline: hit.data.baseline,
        outcome: hit.data.outcome,
        cached: true,
        model: hit.model || config.model,
        createdAt: hit.createdAt,
        remainingToday: Math.max(0, dailyLimit - used),
        dailyLimit,
      };
    }
  }

  if (activeSkillCompareRequests >= SKILL_COMPARE_CONCURRENCY_LIMIT) {
    throw new SiteAiError("当前同时进行在线对比的成员较多，请 10 秒后再试", 429, "quota");
  }

  // Reserve quota atomically BEFORE dispatching any upstream LLM call using the pinned usageDate.
  const reservation = reserveSkillCompareQuota(options.userId, dailyLimit, usageDate);
  if (!reservation.allowed) {
    throw new SiteAiError(`今日 Skill 现场对比次数已达上限（${dailyLimit} 次/天），请明天再试`, 429, "quota");
  }

  const isHtml = options.renderMode === "html";
  const maxTokens = isHtml ? 3200 : 1600;

  const baselineSystem = isHtml
    ? [
        "你是一个普通 AI 助手（未加载任何设计 Skill）。",
        "根据用户需求，直接输出一个自包含的 HTML 片段（仅用内联 <style> 和纯 HTML，严禁 <script>、<svg>、外部 CDN 字体、外部图片 URL 或表单提交），展示默认常见风格的页面效果。",
        "页面需适配 520px~600px 预览窗口、高度尽量控制在 440px 内完整呈现。",
        "严格只输出 HTML 代码本身，不要解释。",
      ].join("\n")
    : [
        "你是一个普通通用 AI 助手（未加载任何专项 Skill）。",
        "直接用常规方式简洁回复用户请求，输出控制在 400~800 字以内。",
      ].join("\n");

  const withSkillSystem = isHtml
    ? [
        `你现在已启用专项 Skill「${safeSkillTitle}」。请严格遵守下方 <skill_specification> 中的全部美学、版式、约束与反模板化原则来完成用户需求。`,
        "硬性渲染与沙箱约束（必须 100% 遵守，否则预览会被裁切或丢失元素）：",
        "1. 仅使用内联 <style> 与纯语义 HTML（div/span/h1-h3/p/table/ul 等），严禁使用 <svg>、<script>、<iframe>、外部字体/CSS/图片链接（沙箱会剥离 <svg>，请改用纯 CSS 色块、状态圆点、进度条、等宽数字与细线边框表达图标和数据可视化）；",
        "2. 必须面向 520px~600px 宽的并排对比视口精细排版：最外层容器 `width: 100%; max-width: 560px; margin: 0 auto;`；所有网格列加 `min-width: 0`，禁止固定宽超 520px 或文字横向溢出截断，整体高度控制在 420px~460px 内一屏完整展示；",
        "3. 用高对比度、真实业务数据、等宽数字（tabular-nums）、清晰的 1px 细线层次和唯一视觉焦点拉开与普通模板的质感差距。",
        "4. 严格只输出 HTML 代码本身，不要解释。",
        "<skill_specification>",
        safeSkillBody,
        "</skill_specification>",
      ].join("\n")
    : [
        `你现在已启用专项 Skill「${safeSkillTitle}」。请严格按照下方 <skill_specification> 中的流程、规范与输出标准来完成用户请求。`,
        "如果规范要求读取本地文件或执行本地命令，请根据用户提供的文字上下文直接交付最贴近真实使用场景的结构化产出（控制在 500~1000 字以内）。",
        "<skill_specification>",
        safeSkillBody,
        "</skill_specification>",
      ].join("\n");

  activeSkillCompareRequests += 1;
  try {
    const [baseRes, skillRes] = await Promise.allSettled([
      requestChatCompletion(
        config,
        [
          { role: "system", content: baselineSystem },
          { role: "user", content: safeUserPrompt },
        ],
        maxTokens,
        0.5,
        options.fetchImpl,
        { jsonMode: false },
      ),
      requestChatCompletion(
        config,
        [
          { role: "system", content: withSkillSystem },
          { role: "user", content: safeUserPrompt },
        ],
        maxTokens,
        0.4,
        options.fetchImpl,
        { jsonMode: false },
      ),
    ]);

    const totalInputTokens =
      (baseRes.status === "fulfilled" ? baseRes.value.inputTokens : 0)
      + (skillRes.status === "fulfilled" ? skillRes.value.inputTokens : 0);
    const totalOutputTokens =
      (baseRes.status === "fulfilled" ? baseRes.value.outputTokens : 0)
      + (skillRes.status === "fulfilled" ? skillRes.value.outputTokens : 0);
    recordSiteAiTokens(options.userId, "skill_compare", totalInputTokens, totalOutputTokens, usageDate);

    if (baseRes.status === "rejected" || skillRes.status === "rejected") {
      const firstErr = baseRes.status === "rejected" ? baseRes.reason : (skillRes as PromiseRejectedResult).reason;
      const sideLabel =
        baseRes.status === "rejected" && skillRes.status === "rejected"
          ? "两侧对比请求均失败"
          : baseRes.status === "rejected"
            ? "「未装 Skill」基线请求失败"
            : "「启用 Skill」对照请求失败";
      if (firstErr instanceof SiteAiError) {
        throw new SiteAiError(`${sideLabel}：${firstErr.message}`, firstErr.status, firstErr.code);
      }
      throw new SiteAiError(`${sideLabel}，请稍后重试`, 502, "upstream");
    }

    if (baseRes.value.finishReason === "length" || skillRes.value.finishReason === "length") {
      throw new SiteAiError("对比结果触发模型输出长度上限被截断，请缩短题目或换简洁场景后重试", 502, "upstream");
    }

    const baseline = stripThinkingAndExtractOutput(baseRes.value.content, options.renderMode);
    const outcome = stripThinkingAndExtractOutput(skillRes.value.content, options.renderMode);
    if (!baseline || !outcome) {
      throw new SiteAiError("模型返回的对比内容为空，请调整输入后重试", 502, "parse");
    }

    const createdAt = new Date(nowMs).toISOString();
    writeSiteAiCache("skill_compare", cacheKey, { baseline, outcome }, config.model, SKILL_COMPARE_CACHE_TTL_MS, nowMs);

    return {
      baseline,
      outcome,
      cached: false,
      model: config.model,
      createdAt,
      remainingToday: reservation.remaining,
      dailyLimit,
    };
  } finally {
    activeSkillCompareRequests = Math.max(0, activeSkillCompareRequests - 1);
  }
}

export async function testSiteAiConnection(
  override?: { baseUrl?: string; apiKey?: string; model?: string },
  fetchImpl: AiFetchLike = defaultSafeFetch,
): Promise<{ ok: boolean; latencyMs: number; model: string; message: string }> {
  const stored = resolveSiteAiConfig();
  const baseUrl = override?.baseUrl?.trim() || stored.baseUrl;
  const apiKey = override?.apiKey?.trim() || stored.apiKey;
  const model = override?.model?.trim() || stored.model;
  if (!baseUrl || !apiKey || !model) {
    throw new SiteAiError("请先填写完整的接口地址、模型名称和 API Key", 400, "config");
  }
  const startedAt = Date.now();
  const completion = await requestChatCompletion(
    { baseUrl, apiKey, model },
    [
      { role: "system", content: "You are a connectivity test probe. Reply strictly with JSON: {\"ok\":true}" },
      { role: "user", content: "ping" },
    ],
    32,
    0,
    fetchImpl,
  );
  const latencyMs = Date.now() - startedAt;
  return {
    ok: true,
    latencyMs,
    model,
    message: `连接成功（${latencyMs} ms，回复：${completion.content.slice(0, 40)}）`,
  };
}
