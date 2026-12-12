import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAiRadarPayload, upsertModelReleases } from "@/db/ai-radar";
import { releaseStartDay, relativeDay, shanghaiDay } from "@/lib/model-timeline";
import { closeIdentity, setLogin } from "@/db/identity";
import { AntiBotGateError } from "@/lib/ai-radar-fetch";
import {
  parseArenaLeaderboardJson,
  parseArtificialAnalysisHtml,
  parseOpenLmArenaHtml,
  parseOpenRouterModelsJson,
  parsePriceAiPayload,
} from "@/lib/ai-radar-parsers";
import { syncAiRadar, type RadarFetcher } from "@/lib/ai-radar-sync";

let tempDir = "";
const prevEnv: Record<string, string | undefined> = {};

beforeEach(async () => {
  prevEnv.AIW_DATA_DIR = process.env.AIW_DATA_DIR;
  prevEnv.AIW_MASTER_KEY = process.env.AIW_MASTER_KEY;
  tempDir = mkdtempSync(join(tmpdir(), "aiw-radar-"));
  process.env.AIW_DATA_DIR = tempDir;
  process.env.AIW_MASTER_KEY = randomBytes(32).toString("base64");
  closeIdentity();
  await setLogin("owner", "owner-pass-123");
});

afterEach(() => {
  vi.useRealTimers();
  closeIdentity();
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("AI radar parsers", () => {
  it("parses Arena AI leaderboard JSON and infers vendors & licenses", () => {
    const parsed = parseArenaLeaderboardJson(
      {
        meta: { leaderboard: "text", fetched_at: "2026-12-04T02:00:00Z" },
        models: [
          { rank: 1, model: "gemini-4-carbon", vendor: "Google", license: "proprietary", score: 1528, ci: 7, votes: 14200 },
          { rank: 2, model: "claude-opus-5-5", vendor: "", license: "proprietary", score: 1516, ci: 8, votes: 11800 },
          { rank: 3, model: "deepseek-v4-pro", vendor: null, license: "MIT Open", score: 1495, ci: 9, votes: 9500 },
        ],
      },
      "text",
      "LMArena",
    );
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({ rank: 1, vendor: "Google", score: 1528, license: "proprietary" });
    expect(parsed[1]).toMatchObject({ rank: 2, vendor: "Anthropic", score: 1516 });
    const aaParsed = parseArenaLeaderboardJson(
      {
        generated_at: "2026-11-04T15:27:45.740Z",
        models: [
          { rank: 1, name: "GPT Image 2.5 Sunburst", creator: "OpenAI", score: 1199, ci95: "-11/11" },
          { rank: 2, name: "Gemini 4 Carbon", creator: "Google", score: 78.5 },
        ],
      },
      "vision",
      "Artificial Analysis",
    );
    expect(aaParsed[0]).toMatchObject({ rank: 1, vendor: "OpenAI", score: 1199, ci: 11 });
    expect(aaParsed[1]).toMatchObject({ rank: 2, vendor: "Google", score: 78.5, ci: null });
  });

  it("parses OpenRouter models, converts per-token pricing to per-1M USD, and filters router aliases", () => {
    const parsed = parseOpenRouterModelsJson({
      data: [
        {
          id: "openrouter/auto",
          name: "Auto Router",
          created: 1796300000,
          context_length: 128000,
          pricing: { prompt: "0", completion: "0" },
        },
        {
          id: "anthropic/claude-opus-5-5:nitro",
          name: "Claude Opus 5.5 (Nitro)",
          created: 1796300000,
          context_length: 200000,
          pricing: { prompt: "0.000004", completion: "0.00002" },
        },
        {
          id: "anthropic/claude-opus-5-5",
          name: "Anthropic: Claude Opus 5.5",
          created: 1796300000,
          context_length: 200000,
          pricing: { prompt: "0.000004", completion: "0.00002" },
          architecture: { input_modalities: ["text", "image"] },
          description: "Frontier coding and reasoning model.",
        },
        {
          id: "deepseek/deepseek-v4-flash",
          name: "DeepSeek: DeepSeek V4 Flash",
          created: 1796350000,
          context_length: 131072,
          pricing: { prompt: "0.00000014", completion: "0.00000028" },
          architecture: { input_modalities: ["text"] },
        },
      ],
    });

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      modelId: "deepseek/deepseek-v4-flash",
      name: "DeepSeek V4 Flash",
      vendor: "DeepSeek",
      promptPricePerM: 0.14,
      completionPricePerM: 0.28,
    });
    expect(parsed[1]).toMatchObject({
      modelId: "anthropic/claude-opus-5-5",
      name: "Claude Opus 5.5",
      vendor: "Anthropic",
      promptPricePerM: 4,
      completionPricePerM: 20,
      modalities: "文本 / 识图",
    });
  });

  it("parses PriceAI JSON, Next.js RSC embedded payloads, and HTML fallback while blocking unsafe links and OOS items", () => {
    const fromJson = parsePriceAiPayload(
      JSON.stringify({
        items: [
          { title: "ChatGPT Plus 正规代充", price_cny: 128, stock_status: "in_stock", shop_name: "A店", source_url: "https://priceai.cc/item/1" },
          { title: "ChatGPT Plus 拼车共享", price_cny: 39.9, stock_status: "in_stock", shop_name: "B店", source_url: "javascript:alert(1)" },
          { title: "ChatGPT Plus 特价断货", price_cny: 9.9, stock_status: "out_of_stock", shop_name: "C店" },
          { title: "Claude Pro 独享成品号", price_cny: 118, stock_status: "in_stock" },
        ],
      }),
      "application/json",
    );

    const gpt = fromJson.find((o) => o.slug === "chatgpt_plus");
    expect(gpt).toMatchObject({
      channelLowCny: 39.9,
      stockStatus: "有货",
      sourceUrl: "https://priceai.cc", // javascript: link rejected cleanly
    });
    expect(fromJson.find((o) => o.slug === "claude_pro")?.channelLowCny).toBe(118);

    const rscChunk = JSON.stringify('{"title":"Cursor Pro 独享月卡","price_cny":112,"stock_status":"in_stock"}');
    const htmlWithRsc = `<html><body><script>self.__next_f.push([1,${rscChunk}])</script></body></html>`;
    const fromRsc = parsePriceAiPayload(htmlWithRsc, "text/html");
    expect(fromRsc.find((o) => o.slug === "cursor_pro")?.channelLowCny).toBe(112);

    const channelsRsc = JSON.stringify(
      '{"id":"chatgpt-plus-recharge","slug":"chatgpt-plus-recharge","spec":"官方充值","platform":"ChatGPT","displayName":"ChatGPT Plus 正价代充","lowestPrice":107.93,"warrantyLowestPrice":133.64,"inStockCount":792},' +
      '{"id":"chatgpt-plus","slug":"chatgpt-plus","spec":"日抛","platform":"ChatGPT","displayName":"ChatGPT Plus 试用订阅","lowestPrice":10.19,"inStockCount":1504},' +
      '{"id":"claude-pro-month","slug":"claude-pro-month","spec":"Pro · 代充","platform":"Claude","displayName":"Claude Pro 代充","lowestPrice":140.83,"inStockCount":60}',
    );
    const fromChannels = parsePriceAiPayload(
      `<html><body><script>self.__next_f.push([1,${channelsRsc}])</script></body></html>`,
      "text/html",
    );
    // Higher-priority official recharge (with warrantyLowestPrice) beats throwaway trial listing!
    expect(fromChannels.find((o) => o.slug === "chatgpt_plus")?.channelLowCny).toBe(133.64);
    expect(fromChannels.find((o) => o.slug === "claude_pro")?.channelLowCny).toBe(140.83);

    const plainHtml = `<html><body><div>Gemini Pro 家庭车位 最低 ¥28.5 /月</div></body></html>`;
    const fromHtml = parsePriceAiPayload(plainHtml, "text/html");
    expect(fromHtml.find((o) => o.slug === "gemini_pro")?.channelLowCny).toBe(28.5);
  });

  it("parses live OpenLM Chatbot Arena HTML table into text, code, and vision leaderboards with Claude Fable 5.2 #1", () => {
    const html = `
      <table>
        <thead>
          <tr><th></th><th>Model</th><th>Arena Elo</th><th>Coding</th><th>Vision</th><th>MII</th><th>ARC-AGI</th><th>Organization</th><th>License</th></tr>
        </thead>
        <tbody>
          <tr><td>🏆</td><td><a href="https://anthropic.com">Claude Fable 5.2</a></td><td><code>1538</code></td><td><code>1585</code></td><td><code>1332</code></td><td><code>63</code></td><td><code>93.8</code></td><td>Anthropic</td><td>Proprietary</td></tr>
          <tr><td>🥇</td><td><a href="https://openai.com">GPT-6.2 Astra</a></td><td><code>1532</code></td><td><code>1580</code></td><td><code>1328</code></td><td><code>60</code></td><td><code>95.8</code></td><td>OpenAI</td><td>Proprietary</td></tr>
          <tr><td>🥇</td><td>Gemini-4-Neon</td><td><code>1530</code></td><td><code>1575</code></td><td><code>1323</code></td><td><code>59</code></td><td><code>93.8</code></td><td>Google</td><td>Proprietary</td></tr>
          <tr><td>🥇</td><td>DeepSeek-V4-Open</td><td><code>1510</code></td><td><code>1588</code></td><td><code></code></td><td><code>55</code></td><td><code>88</code></td><td>DeepSeek</td><td>MIT</td></tr>
          <tr><td>🥇</td><td>Claude Opus 5.5</td><td><code>1526</code></td><td><code>1575</code></td><td><code>1320</code></td><td><code>56</code></td><td><code>93.3</code></td><td>Anthropic</td><td>Proprietary</td></tr>
        </tbody>
      </table>
    `;
    const boards = parseOpenLmArenaHtml(html);
    expect(boards.text[0]).toMatchObject({ rank: 1, modelName: "Claude Fable 5.2", vendor: "Anthropic", score: 1538, license: "proprietary", sourceName: "Chatbot Arena (OpenLM)" });
    expect(boards.text[1]).toMatchObject({ rank: 2, modelName: "GPT-6.2 Astra", vendor: "OpenAI", score: 1532 });
    expect(boards.text.find((r) => r.modelName === "DeepSeek-V4-Open")?.license).toBe("open");
    // Code leaderboard sorts by Coding Elo independently!
    expect(boards.code[0]).toMatchObject({ rank: 1, modelName: "DeepSeek-V4-Open", score: 1588 });
    expect(boards.code[1]).toMatchObject({ rank: 2, modelName: "Claude Fable 5.2", score: 1585 });
    // Vision skips rows without Vision score
    expect(boards.vision).toHaveLength(4);
    expect(boards.vision[0]).toMatchObject({ rank: 1, modelName: "Claude Fable 5.2", score: 1332 });
  });

  it("parses Artificial Analysis SSR RSC payload and deduplicates effort variants keeping top score", () => {
    const rscChunk = JSON.stringify(
      '{"release":{"slug":"claude-fable-5-2","name":"Claude Fable 5.2"},"shortName":"Claude Fable 5.2 (medium)","isOpenWeights":false,"modelCreatorName":"Anthropic","intelligenceIndex":56.3,"scores":{"frontiercode-2-0":0.413}},' +
      '{"release":{"slug":"claude-fable-5-2","name":"Claude Fable 5.2"},"shortName":"Claude Fable 5.2 (max)","isOpenWeights":false,"modelCreatorName":"Anthropic","intelligenceIndex":65.1,"scores":{"frontiercode-2-0":0.642}},' +
      '{"release":{"slug":"gpt-6-2-astra","name":"GPT-6.2 Astra"},"shortName":"GPT-6.2 Astra (max)","isOpenWeights":false,"modelCreatorName":"OpenAI","intelligenceIndex":62.0,"scores":{"frontiercode-2-0":0.618}}',
    );
    const html = `<html><body><script>self.__next_f.push([1,${rscChunk}])</script></body></html>`;
    const parsed = parseArtificialAnalysisHtml(html);
    expect(parsed.text).toHaveLength(2);
    expect(parsed.text[0]).toMatchObject({ rank: 1, modelName: "Claude Fable 5.2 (max)", vendor: "Anthropic", score: 65.1 });
    expect(parsed.text[1]).toMatchObject({ rank: 2, modelName: "GPT-6.2 Astra (max)", vendor: "OpenAI", score: 62 });
    expect(parsed.code[0]).toMatchObject({ rank: 1, modelName: "Claude Fable 5.2 (max)", score: 64.2 });
  });
});

function openLmPage(first: string, date = "2026-12-10", vision = true) {
  const names = [first, first === "Claude Opus 5.5" ? "Gemini 4 Carbon" : "Claude Opus 5.5", "Three", "Four", "Five", "Six"];
  return `<meta property="article:modified_time" content="${date}T00:00:00Z"><table>
    <tr><th>Model</th><th>Arena Elo</th><th>Coding</th><th>${vision ? "Vision" : "Unrelated"}</th></tr>
    ${names.map((name, index) => `<tr><td>${name}</td><td>${1500 - index}</td><td>${1400 - index}</td><td>1200</td></tr>`).join("")}</table>`;
}

describe("AI radar sync orchestration & SQLite persistence", () => {
  it("preserves the last complete directory when the provider returns one page or drops most rows", async () => {
    vi.setSystemTime(new Date("2026-12-12T08:00:00Z"));
    const models = Array.from({ length: 10 }, (_, i) => ({ id: `test/model-${i}`, created: 1796300000 }));
    const sync = (body: unknown) => syncAiRadar("releases", { fetcher: async url => ({
      url, status: 200, contentType: "application/json", body: JSON.stringify(body),
    }) });
    await sync({ data: models, total_count: 10 });
    const previous = readAiRadarPayload();
    vi.setSystemTime(new Date("2026-12-12T09:00:00Z"));
    for (const partial of [
      { data: models.slice(0, 9), total_count: 10 },
      { data: models.slice(0, 9), links: { next: "/next" } },
      { data: models.slice(0, 1) },
    ]) {
      expect((await sync(partial)).releases?.ok).toBe(false);
      const current = readAiRadarPayload();
      expect(current.releases).toEqual(previous.releases);
      expect(current.syncStatuses.find(s => s.sourceKey === "releases")).toMatchObject({
        lastOkAt: previous.nowIso, lastError: "OpenRouter 目录不完整", itemCount: 10,
      });
    }
  });

  it("keeps independent scores, context, rank movement and last usable prices when a provider fails", async () => {
    vi.setSystemTime(new Date("2026-12-12T08:00:00Z"));
    let runNumber = 1;
    const mockFetcher: RadarFetcher = async (url) => {
      if (url.includes("openrouter.ai")) {
        const models = [
          {
            id: "google/gemini-4-carbon",
            name: "Google: Gemini 4 Carbon",
            created: 1796200000,
            context_length: 1000000,
            pricing: { prompt: "0.000004", completion: "0.00002" },
            architecture: { input_modalities: ["text", "image"] },
          },
          ...(runNumber >= 2
            ? [
                {
                  id: "anthropic/claude-opus-5-5",
                  name: "Anthropic: Claude Opus 5.5",
                  created: 1796340000,
                  context_length: 200000,
                  pricing: { prompt: "0.000004", completion: "0.00002" },
                },
              ]
            : []),
        ];
        return { url, status: 200, contentType: "application/json", body: JSON.stringify({ data: models }) };
      }

      if (url.includes("openlm.ai")) {
        return { url, status: 200, contentType: "text/html", body: openLmPage(runNumber === 1 ? "Gemini 4 Carbon" : "Claude Opus 5.5") };
      }

      if (url.includes("priceai.cc")) {
        if (runNumber === 1) {
          return {
            url,
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              items: [{ title: "ChatGPT Plus 代充", price_cny: 119, stock_status: "in_stock" }],
            }),
          };
        }
        throw new AntiBotGateError();
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const sum1 = await syncAiRadar("all", { fetcher: mockFetcher });
    expect(sum1.releases).toEqual({ ok: true, count: 1, newlyAdded: 1 });
    expect(sum1.leaderboard?.ok).toBe(true);
    expect(sum1.priceai).toEqual({ ok: true, count: 1 });

    const payload1 = readAiRadarPayload();
    // Leaderboard row automatically joins OpenRouter context length & pricing!
    expect(payload1.leaderboards.text[0]).toMatchObject({
      rank: 1,
      modelName: "Gemini 4 Carbon",
      contextLength: 1000000,
      promptPricePerM: 4,
      prevRank: null,
    });
    expect(payload1.prices.find((p) => p.slug === "chatgpt_plus")?.channelLowCny).toBe(119);
    expect(payload1.prices.length).toBeGreaterThanOrEqual(16);

    // Run 2: Claude rises from #2 -> #1, new model appears in OpenRouter, PriceAI hits anti-bot gracefully.
    runNumber = 2;
    const sum2 = await syncAiRadar("all", { fetcher: mockFetcher });
    expect(sum2.releases).toEqual({ ok: true, count: 2, newlyAdded: 1 });
    expect(sum2.priceai?.ok).toBe(false);
    expect(sum2.priceai?.error).toContain("校验");

    const payload2 = readAiRadarPayload();
    expect(payload2.leaderboards.text[0]).toMatchObject({
      rank: 1,
      prevRank: 2,
      modelName: "Claude Opus 5.5",
    });
    // Previously synced PriceAI offer and official baseline are preserved even when anti-bot triggers!
    expect(payload2.prices.find((p) => p.slug === "chatgpt_plus")?.channelLowCny).toBe(119);
    vi.setSystemTime(new Date("2026-12-12T10:00:00Z"));
    await syncAiRadar("text", { fetcher: mockFetcher });
    const third = readAiRadarPayload();
    expect(third.leaderboards.text[0].prevRank).toBe(2);
    expect(third.defaults.text.changedAt).toBe(payload2.defaults.text.changedAt);
    expect(third.defaults.text.checkedAt).not.toBe(payload2.defaults.text.checkedAt);
    expect(third.defaults.code.checkedAt).toBe(payload2.defaults.code.checkedAt);
  });

  it("reports missing categories and source date regressions without overwriting valid rankings", async () => {
    vi.setSystemTime(new Date("2026-12-12T08:00:00Z"));
    let body = openLmPage("First");
    const fetcher: RadarFetcher = async url => {
      if (!url.includes("openlm")) throw Error();
      return { url, status: 200, contentType: "text/html", body };
    };
    await syncAiRadar("leaderboard", { fetcher });
    body = openLmPage("New", "2026-12-11", false);
    expect((await syncAiRadar("leaderboard", { fetcher })).leaderboard).toMatchObject({ ok: false, partial: true, count: 12 });
    const data = readAiRadarPayload();
    expect(data.leaderboards.vision[0].modelName).toBe("First");
    expect(data.defaults.vision.error).toBeTruthy();
    expect(data.leaderboards.text[0]).toMatchObject({ modelName: "New", isNew: true });
    body = openLmPage("Old", "2026-12-09");
    expect((await syncAiRadar("text", { fetcher })).leaderboard?.ok).toBe(false);
    expect(readAiRadarPayload().leaderboards.text[0].modelName).toBe("New");
  });

  it("uses the OpenRouter subset for intelligence when AA times out and keeps Elo independent", async () => {
    vi.setSystemTime(new Date("2026-12-12T08:00:00Z"));
    const fetcher: RadarFetcher = async url => {
      if (url.includes("artificialanalysis")) throw Error();
      if (url.includes("openlm")) return { url, status: 200, contentType: "text/html", body: openLmPage("First") };
      const data = Array.from({ length: 6 }, (_, i) => ({ id: `test/model-${i}`, name: `Model ${i}`, created: 1796300000,
        benchmarks: { artificial_analysis: { intelligence_index: 80 - i } } }));
      return { url, status: 200, contentType: "application/json", body: JSON.stringify({ data: [...data, { ...data[0], id: "test/model-0:batch" }] }) };
    };
    expect((await syncAiRadar("leaderboard", { fetcher })).leaderboard).toMatchObject({ ok: true, partial: true });
    const data = readAiRadarPayload();
    expect(data.defaults.text.provider).toBe("router");
    expect(data.leaderboards.text).toHaveLength(6);
    expect(data.leaderboards.text[0]).toMatchObject({ score: 80, isNew: false });
    expect(data.boards.find(b => b.provider === "openlm" && b.category === "text")?.rows[0].score).toBe(1500);
    expect(data.defaults.code.provider).toBe("openlm");
  });

  it("retains the full rolling calendar window, merges variants, and still prices models outside it", async () => {
    const now = "2026-04-30T05:00:00.000Z";
    vi.setSystemTime(new Date(now));
    expect(releaseStartDay("2024-04-30")).toBe("2024-02-29");
    expect(releaseStartDay("2026-01-31")).toBe("2025-11-30");
    expect(relativeDay("2026-04-30", shanghaiDay("2026-04-29T15:59:59Z"))).toBe("昨天");
    const row = (id: string, time: string) => ({ id, name: id.split("/")[1], created: Date.parse(time) / 1000, pricing: { prompt: "0.000004" } });
    const parsed = parseOpenRouterModelsJson({ data: [
      row("test/First", "2026-02-27T15:59:59Z"), row("test/First:free", now), row("test/future", "2026-05-01T00:00:00Z"),
      row("test/edge", "2026-02-27T16:00:00Z"), row("test/edge:batch", now),
      ...Array.from({ length: 260 }, (_, i) => row(`test/m${i}`, now)),
    ] });
    upsertModelReleases(parsed, now);
    await syncAiRadar("vision", { fetcher: async url => ({ url, status: 200, contentType: "text/html", body: openLmPage("First", "2026-04-29") }) });
    const data = readAiRadarPayload(now);
    expect(data.releases).toHaveLength(261);
    expect(data.releases.at(-1)?.variants.map(row => row.modelId)).toEqual(["test/edge", "test/edge:batch"]);
    expect(data.leaderboards.vision[0].promptPricePerM).toBe(4);
    expect(readAiRadarPayload("2026-04-30T16:00:00Z").releases).toHaveLength(260);
  });
});
