import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db/client";
import { closeIdentity, setLogin } from "@/db/identity";
import { readAllUsersTodayAiCalls, readTodaySiteAiSummary, readUserDailyAiCalls, readUserDailySkillCompareCalls, saveSiteAiConfig } from "@/db/site-ai";
import { effectiveSkillDistribution, inferSkillCategory } from "@/lib/library";
import { callSiteAiSkillCompare, type AiFetchLike } from "@/lib/site-ai";

const tempDirs: string[] = [];
const originalDataDir = process.env.AIW_DATA_DIR;
const originalMasterKey = process.env.AIW_MASTER_KEY;

function setupIsolatedDataDir() {
  const dir = mkdtempSync(join(tmpdir(), "aiw-skill-compare-"));
  tempDirs.push(dir);
  closeDb();
  closeIdentity();
  process.env.AIW_DATA_DIR = dir;
  process.env.AIW_MASTER_KEY = randomBytes(32).toString("base64");
  return dir;
}

afterEach(() => {
  closeDb();
  closeIdentity();
  if (originalDataDir === undefined) delete process.env.AIW_DATA_DIR;
  else process.env.AIW_DATA_DIR = originalDataDir;
  if (originalMasterKey === undefined) delete process.env.AIW_MASTER_KEY;
  else process.env.AIW_MASTER_KEY = originalMasterKey;
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("skill warehouse migrations and helpers", () => {
  it("applies workspace migration 015 on top of 010/011 preserving legacy rows", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(readFileSync("src/db/migrations/010_library.sql", "utf8"));
      db.exec(readFileSync("src/db/migrations/011_library_knowledge.sql", "utf8"));
      const id = randomUUID();
      db.prepare(
        `INSERT INTO library_entries(id, kind, title, body, url, tags, tool, version, license, published_at, updated_at)
         VALUES (?, 'skill', 'Legacy Skill', '# Old', '', '前端', 'Codex', '1.0', 'MIT', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
      ).run(id);

      db.exec(readFileSync("src/db/migrations/015_library_skill_meta.sql", "utf8"));
      const row = db.prepare("SELECT * FROM library_entries WHERE id = ?").get(id) as Record<string, unknown>;
      expect(row.title).toBe("Legacy Skill");
      expect(row.distribution).toBe("inline");
      expect(row.demo_render_mode).toBe("text");
      expect(row.demo_live).toBe(0);
      expect(row.seed_key).toBe("");
      expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
    } finally {
      db.close();
    }
  });

  it("applies identity migration 020 preserving historical usage and allowing skill_compare", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE);");
      db.exec(readFileSync("src/db/identity-migrations/005_site_ai_and_feeds.sql", "utf8"));
      db.prepare(
        `INSERT INTO site_ai_usage(user_id, usage_date, feature, calls, input_tokens, output_tokens, updated_at)
         VALUES (1, '2026-12-08', 'advisor', 3, 1200, 400, '2026-12-08T01:00:00Z')`,
      ).run();

      // Before migration 020, skill_compare violates CHECK constraint.
      expect(() =>
        db.prepare(
          `INSERT INTO site_ai_usage(user_id, usage_date, feature, calls, input_tokens, output_tokens, updated_at)
           VALUES (1, '2026-12-08', 'skill_compare', 1, 100, 50, '2026-12-08T01:05:00Z')`,
        ).run(),
      ).toThrow();

      db.exec(readFileSync("src/db/identity-migrations/020_site_ai_skill_compare.sql", "utf8"));

      db.prepare(
        `INSERT INTO site_ai_usage(user_id, usage_date, feature, calls, input_tokens, output_tokens, updated_at)
         VALUES (1, '2026-12-08', 'skill_compare', 1, 100, 50, '2026-12-08T01:05:00Z')`,
      ).run();

      db.exec(readFileSync("src/db/identity-migrations/026_site_ai_attempts.sql", "utf8"));
      expect(db.prepare("SELECT * FROM site_ai_usage WHERE feature = 'advisor'").get()).toMatchObject({
        calls: 3, input_tokens: 1200, output_tokens: 400, attempts: 0, retries: 0, failed_operations: 0,
      });
      const rows = db.prepare("SELECT feature, calls FROM site_ai_usage ORDER BY feature").all();
      expect(rows).toEqual([
        { feature: "advisor", calls: 3 },
        { feature: "skill_compare", calls: 1 },
      ]);
      expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
    } finally {
      db.close();
    }
  });

  it("infers scenario categories and effective distribution accurately", () => {
    expect(inferSkillCategory({ category: "", title: "Frontend Slides", task: "HTML PPT", tags: "幻灯片" })).toBe("ppt");
    expect(inferSkillCategory({ category: "", title: "FFmpeg Skill", task: "视频剪辑", tags: "" })).toBe("video");
    expect(inferSkillCategory({ category: "", title: "Humanizer-zh", task: "中文润色去AI味", tags: "" })).toBe("docs");
    expect(inferSkillCategory({ category: "", title: "Impeccable", task: "前端 UI 设计", tags: "" })).toBe("frontend");
    expect(inferSkillCategory({ category: "domain", title: "Frontend Test", task: "", tags: "" })).toBe("domain");

    expect(effectiveSkillDistribution({ distribution: undefined, installCmd: "npx foo", body: "" })).toBe("cli");
    expect(effectiveSkillDistribution({ distribution: undefined, installCmd: "", body: "# MD" })).toBe("inline");
    expect(effectiveSkillDistribution({ distribution: undefined, installCmd: "", body: "" })).toBe("link");
  });
});

describe("callSiteAiSkillCompare", () => {
  it("runs exactly 2 plain requests, isolates per-user cache, enforces pre-reserved independent quota, and sanitizes HTML", async () => {
    setupIsolatedDataDir();
    await setLogin("owner", "StrongPass123!");
    await setLogin("member", "StrongPass456!");
    saveSiteAiConfig(1, {
      enabled: true,
      baseUrl: "https://mock-ai.example/v1",
      apiKey: "sk-test-1234567890",
      model: "gpt-test",
      dailyUserLimit: 20,
    });

    const sentPayloads: Array<Record<string, unknown>> = [];
    const fetchMock: AiFetchLike = async (_url, init) => {
      const parsed = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      sentPayloads.push(parsed);
      const sys = String((parsed.messages as Array<{ content: string }>)[0]?.content ?? "");
      const withSkill = sys.includes("<skill_specification>");
      const reply = withSkill
        ? '```html\n<script>alert(1)</script><div class="pro">Pro Design</div>\n```'
        : '<div class="basic"><img src="https://evil.test/x.png">Basic Design</div>';
      return {
        status: 200,
        text: JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: reply } }],
          usage: { prompt_tokens: 300, completion_tokens: 120 },
        }),
      };
    };

    // First call by user 2 -> exactly 2 requests, no response_format JSON mode
    const first = await callSiteAiSkillCompare({
      userId: 2,
      skillId: "skill-1",
      skillTitle: "UI Lite",
      skillBody: "# Rules\nNo purple gradients.",
      skillVersionTag: "v1",
      userPrompt: "做一个账单卡片",
      renderMode: "html",
      dailyLimit: 2,
      fetchImpl: fetchMock,
    });
    expect(sentPayloads.length).toBe(2);
    expect(sentPayloads.every((p) => p.response_format === undefined)).toBe(true);
    expect(first.cached).toBe(false);
    expect(first.remainingToday).toBe(1);
    expect(first.baseline).not.toContain("evil.test");
    expect(first.outcome).not.toContain("<script>");
    expect(first.outcome).toContain("Pro Design");

    // Independent quota: regular advisor/extract quota for user 2 stays 0, while skill_compare is 1
    expect(readUserDailyAiCalls(2)).toBe(0);
    expect(readUserDailySkillCompareCalls(2)).toBe(1);
    expect(readAllUsersTodayAiCalls()[2]).toBe(1);
    expect(readTodaySiteAiSummary().byFeature.skill_compare).toEqual({
      calls: 1, attempts: 2, retries: 0, failedOperations: 0, inputTokens: 600, outputTokens: 240,
    });

    // Same user, same prompt -> cache hit (0 extra requests, quota unchanged)
    const cached = await callSiteAiSkillCompare({
      userId: 2,
      skillId: "skill-1",
      skillTitle: "UI Lite",
      skillBody: "# Rules\nNo purple gradients.",
      skillVersionTag: "v1",
      userPrompt: "做一个账单卡片",
      renderMode: "html",
      dailyLimit: 2,
      fetchImpl: fetchMock,
    });
    expect(cached.cached).toBe(true);
    expect(sentPayloads.length).toBe(2);

    // Different user (user 1) with SAME prompt -> MUST NOT hit user 2's cache!
    const otherUser = await callSiteAiSkillCompare({
      userId: 1,
      skillId: "skill-1",
      skillTitle: "UI Lite",
      skillBody: "# Rules\nNo purple gradients.",
      skillVersionTag: "v1",
      userPrompt: "做一个账单卡片",
      renderMode: "html",
      dailyLimit: 2,
      fetchImpl: fetchMock,
    });
    expect(otherUser.cached).toBe(false);
    expect(sentPayloads.length).toBe(4);

    // Second unique prompt by user 2 consumes last slot (2/2)
    await callSiteAiSkillCompare({
      userId: 2,
      skillId: "skill-1",
      skillTitle: "UI Lite",
      skillBody: "# Rules\nNo purple gradients.",
      skillVersionTag: "v1",
      userPrompt: "做一个登录表单",
      renderMode: "html",
      dailyLimit: 2,
      fetchImpl: fetchMock,
    });
    expect(readUserDailySkillCompareCalls(2)).toBe(2);

    // Third unique prompt by user 2 rejected BEFORE any upstream call
    await expect(
      callSiteAiSkillCompare({
        userId: 2,
        skillId: "skill-1",
        skillTitle: "UI Lite",
        skillBody: "# Rules\nNo purple gradients.",
        skillVersionTag: "v1",
        userPrompt: "做一个价格表",
        renderMode: "html",
        dailyLimit: 2,
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/已达上限/);
    expect(sentPayloads.length).toBe(6);
  });

  it("fails cleanly without writing partial cache when one side errors", async () => {
    setupIsolatedDataDir();
    await setLogin("owner", "StrongPass123!");
    saveSiteAiConfig(1, {
      enabled: true,
      baseUrl: "https://mock-ai.example/v1",
      apiKey: "sk-test-1234567890",
      model: "gpt-test",
      dailyUserLimit: 20,
    });

    let calls = 0;
    const partialFailFetch: AiFetchLike = async () => {
      calls += 1;
      if (calls === 2) {
        return { status: 502, text: JSON.stringify({ error: { message: "upstream overloaded" } }) };
      }
      return {
        status: 200,
        text: JSON.stringify({ choices: [{ message: { content: "ok baseline" } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }),
      };
    };

    await expect(
      callSiteAiSkillCompare({
        userId: 1,
        skillId: "skill-partial",
        skillTitle: "Test",
        skillBody: "Body",
        skillVersionTag: "v1",
        userPrompt: "测试部分失败",
        renderMode: "text",
        dailyLimit: 5,
        fetchImpl: partialFailFetch,
      }),
    ).rejects.toThrow(/失败/);

    expect(readTodaySiteAiSummary().byFeature.skill_compare).toMatchObject({
      calls: 1, attempts: 2, retries: 0, failedOperations: 1, inputTokens: 10, outputTokens: 10,
    });
    // Subsequent call must NOT hit a partial cache (invokes upstream again)
    let okCalls = 0;
    const okFetch: AiFetchLike = async () => {
      okCalls += 1;
      return {
        status: 200,
        text: JSON.stringify({ choices: [{ message: { content: "fresh ok" } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }),
      };
    };
    const retry = await callSiteAiSkillCompare({
      userId: 1,
      skillId: "skill-partial",
      skillTitle: "Test",
      skillBody: "Body",
      skillVersionTag: "v1",
      userPrompt: "测试部分失败",
      renderMode: "text",
      dailyLimit: 5,
      fetchImpl: okFetch,
    });
    expect(retry.cached).toBe(false);
    expect(okCalls).toBe(2);
  });
});
