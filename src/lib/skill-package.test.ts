import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "@/lib/library";
import { buildSkillSlug, packSkillZip, parseSkillMarkdown, renderSkillMdContent, SKILL_MD_MAX_CHARS } from "@/lib/skill-package";
import { buildSandboxedDemoSrcDoc, DEMO_SANDBOX_CSP, isFixedSlideHtml, sanitizeDemoHtml } from "@/lib/skill-demo-html";

const baseEntry: LibraryEntry = {
  id: randomUUID(),
  kind: "skill",
  title: "PR Code Reviewer",
  task: "自动审查 Pull Request 中的安全与性能风险",
  body: "# PR Reviewer\n\n检查边界条件与 SQL 注入。",
  url: "https://github.com/example/pr-reviewer",
  tags: "代码审查, Git",
  tool: "Claude Code, Antigravity",
  version: "1.2.0",
  license: "MIT",
  model: "",
  channel: "",
  outcome: "",
  promptExample: "",
  pricing: "",
  region: "",
  publishedAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  author: "站长",
  editable: true,
};

describe("skill-package", () => {
  it("parses YAML frontmatter from SKILL.md", () => {
    const raw = `---
name: git-commit-helper
description: "生成符合 Conventional Commits 规范的提交信息"
version: 2.0.1
license: Apache-2.0
tags: [git, workflow]
---

# Git Commit Helper

分析暂存区 diff 并产出中文提交信息。`;

    const parsed = parseSkillMarkdown(raw, "SKILL.md");
    expect(parsed.title).toBe("git-commit-helper");
    expect(parsed.task).toBe("生成符合 Conventional Commits 规范的提交信息");
    expect(parsed.version).toBe("2.0.1");
    expect(parsed.license).toBe("Apache-2.0");
    expect(parsed.tags).toBe("git, workflow");
    expect(parsed.body).toContain("# Git Commit Helper");
  });

  it("falls back to heading or filename when frontmatter is absent", () => {
    const parsed = parseSkillMarkdown("# 电路原理图核对\n\n检查电源去耦电容。", "schematic-check.md");
    expect(parsed.title).toBe("电路原理图核对");
    const noHeading = parseSkillMarkdown("纯文本规则", "pcb-review.md");
    expect(noHeading.title).toBe("pcb-review");
  });

  it("sanitizes slugs safely against traversal and non-ASCII titles", () => {
    expect(buildSkillSlug("../../etc/passwd", "12345678-aaaa-4bbb-8ccc-111111111111")).toBe("etc-passwd");
    expect(buildSkillSlug("嵌入式排查助手", "abcdef12-3456-4789-8abc-111111111111")).toBe("skill-abcdef12");
    expect(buildSkillSlug("PR Code Reviewer", baseEntry.id)).toBe("pr-code-reviewer");
  });

  it("generates a valid PKZIP containing SKILL.md with frontmatter and INSTALL.txt", () => {
    const md = renderSkillMdContent(baseEntry, "pr-code-reviewer");
    expect(md.startsWith("---\nname: pr-code-reviewer\n")).toBe(true);

    const packed = packSkillZip(baseEntry);
    expect(packed.filename).toBe("pr-code-reviewer.zip");
    // PKZIP local file header magic
    expect(packed.buffer.readUInt32LE(0)).toBe(0x04034b50);
    const contentText = packed.buffer.toString("utf8");
    expect(contentText).toContain("pr-code-reviewer/SKILL.md");
    expect(contentText).toContain("pr-code-reviewer/INSTALL.txt");
    expect(contentText).toContain("pr-code-reviewer/LICENSE.txt");
    expect(contentText).toContain("检查边界条件与 SQL 注入");
  });

  it("parses YAML block scalars (|, >, >-) and nested metadata without leaving markers", () => {
    const folded = `---
name: humanizer-test
description: >-
  Rewrite AI-sounding text so it reads
  naturally without adding fake facts.
metadata:
  version: "3.1.0"
  license: MIT
---

# Humanizer`;
    const parsedFolded = parseSkillMarkdown(folded, "SKILL.md");
    expect(parsedFolded.task).toBe("Rewrite AI-sounding text so it reads naturally without adding fake facts.");
    expect(parsedFolded.task.startsWith(">")).toBe(false);
    expect(parsedFolded.version).toBe("3.1.0");
    expect(parsedFolded.license).toBe("MIT");

    const literal = `---
name: literal-test
version: 2.0.0
description: |
  Line one summary
  Line two detail
metadata:
  version: "1.0.0"
---

Body text`;
    const parsedLiteral = parseSkillMarkdown(literal, "SKILL.md");
    expect(parsedLiteral.task).toBe("Line one summary Line two detail");
    expect(parsedLiteral.task.startsWith("|")).toBe(false);
    // Top-level version wins over nested metadata.version
    expect(parsedLiteral.version).toBe("2.0.0");
    const nestedBlock = `---
name: nested-block-test
metadata:
  version: "1.5.0"
  description: >-
    Notice: key-like text inside block scalar
    should stay part of description.
---

Body`;
    const parsedNested = parseSkillMarkdown(nestedBlock, "SKILL.md");
    expect(parsedNested.task).toBe("Notice: key-like text inside block scalar should stay part of description.");
    expect(parsedNested.version).toBe("1.5.0");
  });

  it("rejects oversized SKILL.md instead of silently truncating", () => {
    const oversized = `# Huge\n\n${"a".repeat(SKILL_MD_MAX_CHARS + 10)}`;
    expect(() => parseSkillMarkdown(oversized, "SKILL.md")).toThrow(/上限/);
  });

  it("includes explicit licenseText and sourceCommit in packed ZIP", () => {
    const packed = packSkillZip({
      ...baseEntry,
      sourceCommit: "2026-09-23",
      licenseText: "MIT License\nCopyright (c) Example Author",
    });
    const text = packed.buffer.toString("utf8");
    expect(text).toContain("pr-code-reviewer/LICENSE.txt");
    expect(text).toContain("Copyright (c) Example Author");
    expect(text).toContain("2026-09-23");
  });
});

describe("skill-demo-html sandbox", () => {
  it("strips scripts, forms, event handlers, meta refresh, and external URLs while keeping safe data images", () => {
    const dirty = `<!DOCTYPE html>
<html>
<head>
  <meta http-equiv="refresh" content="0;url=https://evil.test">
  <link rel="stylesheet" href="https://evil.test/x.css">
  <style>
    @import url("https://evil.test/font.css");
    .bg { background: url("https://evil.test/track.png"); color: #111; }
    .ok { background: url("data:image/png;base64,iVBORw0KGgo="); }
  </style>
</head>
<body>
  <script>alert(1)</script>
  <iframe src="https://evil.test"></iframe>
  <form action="https://evil.test/steal"><button onclick="alert(2)">Go</button></form>
  <img src="https://evil.test/pixel.gif" onerror="alert(3)">
  <img src="data:image/png;base64,iVBORw0KGgo=">
  <a href="javascript:alert(4)">bad</a>
  <div class="card">Safe Content</div>
</body>
</html>`;

    const clean = sanitizeDemoHtml(dirty);
    expect(clean).not.toMatch(/<script|alert\(|evil\.test|@import|<iframe|<link|<meta|<form|onclick|onerror|javascript:/i);
    expect(clean).toContain("data:image/png;base64,iVBORw0KGgo=");
    expect(clean).toContain("Safe Content");

    const srcDoc = buildSandboxedDemoSrcDoc(dirty);
    expect(srcDoc).toContain(`<meta http-equiv="Content-Security-Policy" content="${DEMO_SANDBOX_CSP}">`);
    expect(srcDoc.indexOf("Content-Security-Policy")).toBeLessThan(srcDoc.indexOf("Safe Content"));
  });

  it("blocks iframe self-navigation via anchor links, SVG animation, CSS </style> formation, and stays idempotent", () => {
    const navPayload = `<style>.x{color:red}</st@import url("https://evil.test/a.css");yle><a href="https://evil.test">Escape</a></style><embed src="https://evil.test/x.swf"><svg><a href="https://evil.test"><animate attributeName="href" to="https://evil.test"/>Click</a></svg><a href="https://phish.test"class="x">LinkText</a><p>1 < 2</p><div title="A &amp; B">Keep</div>`;
    const once = sanitizeDemoHtml(navPayload);
    const twice = sanitizeDemoHtml(once);
    const bodyOnly = once.replace(/<style>[\s\S]*?<\/style>/g, "");
    const cssOnly = once.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
    expect(once).not.toMatch(/<svg|<animate|<a\b|<embed|evil\.test|phish\.test/i);
    expect(cssOnly).not.toContain("<");
    expect(bodyOnly).not.toMatch(/href=/i);
    expect(once).toContain("LinkText");
    expect(once).toContain("<p>1 &lt; 2</p>");
    expect(once).toContain("Keep");
    expect(once).toContain('title="A &amp; B"');
    expect(twice).toBe(once);
  });

  it("detects fixed 1920x1080 16:9 slide stage HTML", () => {
    expect(isFixedSlideHtml('<div class="slide" data-slide-stage="16x9">Hello</div>')).toBe(true);
    expect(isFixedSlideHtml('<div style="width:1920px;height:1080px">Slide</div>')).toBe(true);
    expect(isFixedSlideHtml('<div class="card">Regular card</div>')).toBe(false);
  });
});
