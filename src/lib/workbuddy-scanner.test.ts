import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanWorkbuddyUsage, workbuddyDate } from "@/lib/workbuddy-scanner";

function fixture(files: Record<string, object[]>) {
  const root = mkdtempSync(join(tmpdir(), "wb-scan-"));
  const directory = join(root, "projects", "c-Users-you-WorkBuddy-demo");
  mkdirSync(directory, { recursive: true });
  for (const [name, lines] of Object.entries(files)) {
    writeFileSync(join(directory, name), lines.map((line) => JSON.stringify(line)).join("\n"), "utf8");
  }
  return root;
}

describe("workbuddy scanner", () => {
  it("按 Asia/Shanghai 切分日期", () => {
    expect(workbuddyDate(Date.parse("2026-12-07T15:59:00.000Z"))).toBe("2026-12-07");
    expect(workbuddyDate(Date.parse("2026-12-07T16:30:00.000Z"))).toBe("2026-12-08");
  });

  it("聚合按天 × 模型的 Token、缓存与积分，并忽略消息内容", async () => {
    const now = Date.parse("2026-12-08T02:00:00.000Z");
    const root = fixture({
      "session.jsonl": [
        { type: "message", role: "user", timestamp: now - 3_600_000, content: [{ type: "input_text", text: "别读我" }] },
        {
          type: "model-usage",
          timestamp: now - 3_600_000,
          providerData: {
            conversationRequestId: "req-1",
            stepSeq: 1,
            model: "deepseek-v4.1-flash",
            requestModelName: "DeepSeek-V4.1-Flash",
            credit: 0.5,
            usage: {
              requests: 1,
              inputTokens: 1000,
              outputTokens: 200,
              totalTokens: 1200,
              inputTokensDetails: [{ cached_tokens: 800 }],
              outputTokensDetails: [{ reasoning_tokens: 50 }],
            },
          },
        },
        // Duplicate step event must be ignored.
        {
          type: "message",
          timestamp: now - 3_599_000,
          providerData: {
            conversationRequestId: "req-1",
            stepSeq: 1,
            model: "deepseek-v4.1-flash",
            usage: { requests: 1, inputTokens: 1000, outputTokens: 200, totalTokens: 1200 },
          },
        },
        {
          type: "model-usage",
          timestamp: now - 600_000,
          providerData: {
            model: "glm-5.3-flash",
            requestModelName: "GLM-5.3-Flash",
            usage: { requests: 2, inputTokens: 500, outputTokens: 100, totalTokens: 600, inputTokensDetails: [{ cached_tokens: 0 }] },
          },
        },
        { type: "credit-usage", timestamp: now - 600_000, providerData: { credit: 25.5 } },
        { type: "context-usage", timestamp: now - 60_000, contextTokens: 99_322 },
      ],
    });
    try {
      const scan = await scanWorkbuddyUsage(root, { now });
      expect(scan.filesScanned).toBe(1);
      expect(scan.eventsScanned).toBe(5);
      expect(scan.rows).toHaveLength(2);
      const deepseek = scan.rows.find((row) => row.model === "deepseek-v4.1-flash");
      expect(deepseek).toMatchObject({ requests: 1, inputTokens: 1000, cachedInputTokens: 800, outputTokens: 200, reasoningOutputTokens: 50, totalTokens: 1200, credits: 0.5 });
      const glm = scan.rows.find((row) => row.model === "glm-5.3-flash");
      expect(glm).toMatchObject({ requests: 2, inputTokens: 500, outputTokens: 100, totalTokens: 600 });
      expect(scan.quota.contextTokens).toBe(99_322);
      expect(scan.quota.creditsWindow).toBe(26);
      expect(scan.quota.windowDays).toBe(31);
      expect(JSON.stringify(scan)).not.toContain("别读我");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("跨会话文件按时间戳取最新的 contextTokens", async () => {
    const now = Date.parse("2026-12-08T02:00:00.000Z");
    const root = fixture({
      "a-newer.jsonl": [{ type: "context-usage", timestamp: now - 10_000, contextTokens: 42_000 }],
      "z-older.jsonl": [{ type: "context-usage", timestamp: now - 500_000, contextTokens: 12_000 }],
    });
    try {
      const scan = await scanWorkbuddyUsage(root, { now });
      expect(scan.quota.contextTokens).toBe(42_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("丢弃窗口外的数据与坏行", async () => {
    const now = Date.parse("2026-12-08T02:00:00.000Z");
    const root = fixture({
      "session.jsonl": [
        { type: "model-usage", timestamp: now - 80 * 86_400_000, providerData: { requestModelName: "old", usage: { requests: 1, inputTokens: 10, outputTokens: 10, totalTokens: 20 } } },
        { type: "model-usage", timestamp: now - 1000, providerData: { requestModelName: "now", credit: 1, usage: { requests: 1, inputTokens: 10, outputTokens: 10, totalTokens: 20 } } },
      ],
    });
    try {
      writeFileSync(join(root, "projects", "c-Users-you-WorkBuddy-demo", "broken.jsonl"), "{not-json}\n", "utf8");
      const scan = await scanWorkbuddyUsage(root, { now });
      expect(scan.rows).toHaveLength(1);
      expect(scan.rows[0]!.model).toBe("now");
      expect(scan.filesScanned).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
