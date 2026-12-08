import type { LibraryEntry } from "@/lib/library";
import { buildZip, type ZipEntryInput } from "@/lib/zip";

export const SKILL_MD_MAX_CHARS = 60_000;

export interface ParsedSkillMarkdown {
  title: string;
  task: string;
  tags: string;
  version: string;
  license: string;
  tool: string;
  body: string;
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;
const BLOCK_SCALAR_RE = /^([|>])([+-])?\s*$/;

function appendBlockLine(current: string, line: string, style: "|" | ">"): string {
  if (!current) return line;
  if (style === "|") return `${current}\n${line}`;
  return `${current} ${line}`;
}

/**
 * Parses an imported SKILL.md file (supporting standard YAML frontmatter `--- ... ---`,
 * YAML block scalars `|` / `>` / `|-` / `>-`, nested `metadata:` fields, and plain Markdown fallback)
 * into fields ready for the library editor. Rejects oversized files explicitly instead of silently truncating.
 */
export function parseSkillMarkdown(raw: string, filename = ""): ParsedSkillMarkdown {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (normalized.length > SKILL_MD_MAX_CHARS) {
    throw new Error(`SKILL.md 正文超过 ${SKILL_MD_MAX_CHARS.toLocaleString()} 字符上限（当前 ${normalized.length.toLocaleString()} 字符），请精简后再导入`);
  }

  const meta: Record<string, string> = {};
  const nestedMeta: Record<string, string> = {};
  let content = normalized;

  const fmMatch = normalized.match(FRONTMATTER_RE);
  if (fmMatch) {
    const fmLines = fmMatch[1].split("\n");
    let currentKey = "";
    let blockStyle: "|" | ">" | null = null;
    let inMetadataBlock = false;
    let currentNestedKey = "";
    let nestedKeyIndent = 0;
    let nestedBlockStyle: "|" | ">" | null = null;
    let nestedBlockContentIndent: number | null = null;

    for (const line of fmLines) {
      // Top-level key (no leading whitespace)
      const topKv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (topKv) {
        currentKey = topKv[1].toLowerCase();
        inMetadataBlock = currentKey === "metadata" && !topKv[2].trim();
        currentNestedKey = "";
        nestedKeyIndent = 0;
        nestedBlockStyle = null;
        if (inMetadataBlock) {
          blockStyle = null;
          continue;
        }
        const valRaw = topKv[2].trim();
        const blockMatch = valRaw.match(BLOCK_SCALAR_RE);
        if (blockMatch) {
          blockStyle = blockMatch[1] as "|" | ">";
          meta[currentKey] = "";
        } else {
          blockStyle = null;
          meta[currentKey] = stripQuotes(valRaw);
        }
        continue;
      }

      // Indented line inside frontmatter
      const indentPrefix = line.match(/^(\s+)/);
      if (indentPrefix) {
        const indentLen = indentPrefix[1].length;
        const trimmed = line.trim();
        if (!trimmed) continue;

        if (inMetadataBlock) {
          // Consume nested block scalar lines strictly within the block's content indent.
          if (currentNestedKey && nestedBlockStyle) {
            if (indentLen > nestedKeyIndent && (nestedBlockContentIndent === null || indentLen >= nestedBlockContentIndent)) {
              if (nestedBlockContentIndent === null) nestedBlockContentIndent = indentLen;
              nestedMeta[currentNestedKey] = appendBlockLine(nestedMeta[currentNestedKey] ?? "", trimmed, nestedBlockStyle);
              continue;
            }
            // Dedented below block content indent: close block scalar before parsing comments or sibling keys.
            nestedBlockStyle = null;
            nestedBlockContentIndent = null;
          }
          if (trimmed.startsWith("#")) continue;
          const indentMatch = line.match(/^(\s+)([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
          if (indentMatch) {
            currentNestedKey = indentMatch[2].toLowerCase();
            nestedKeyIndent = indentMatch[1].length;
            const nVal = indentMatch[3].trim();
            const nBlock = nVal.match(BLOCK_SCALAR_RE);
            if (nBlock) {
              nestedBlockStyle = nBlock[1] as "|" | ">";
              nestedBlockContentIndent = null;
              nestedMeta[currentNestedKey] = "";
            } else {
              nestedBlockStyle = null;
              nestedBlockContentIndent = null;
              nestedMeta[currentNestedKey] = stripQuotes(nVal);
            }
          }
          continue;
        }

        if (!currentKey) continue;
        if (blockStyle) {
          meta[currentKey] = appendBlockLine(meta[currentKey] ?? "", trimmed, blockStyle);
        } else if (trimmed.startsWith("#")) {
          continue;
        } else if (trimmed.startsWith("- ")) {
          const item = stripQuotes(trimmed.slice(2));
          meta[currentKey] = meta[currentKey] ? `${meta[currentKey]}, ${item}` : item;
        } else {
          meta[currentKey] = meta[currentKey] ? `${meta[currentKey]} ${trimmed}` : trimmed;
        }
      }
    }
    content = normalized.slice(fmMatch[0].length).trim();
  }

  const headingMatch = content.match(/^#\s+(.+)$/m);
  const fallbackTitle = filename
    .replace(/\.md$/i, "")
    .replace(/^skill$/i, "")
    .trim();

  const title = (meta.name || headingMatch?.[1]?.trim() || fallbackTitle || "未命名 Skill").slice(0, 120);
  const task = (meta.description || meta.summary || nestedMeta.description || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  const tags = (meta.tags || meta.keywords || nestedMeta.tags || "")
    .replace(/^\[|\]$/g, "")
    .split(/[,，]/)
    .map((part) => stripQuotes(part))
    .filter(Boolean)
    .join(", ")
    .slice(0, 160);
  const version = (meta.version || nestedMeta.version || "").slice(0, 60);
  const license = (meta.license || nestedMeta.license || "").slice(0, 100);
  const tool = (meta.tool || meta.tools || meta.compatibility || nestedMeta.tool || "").slice(0, 100);

  return {
    title,
    task,
    tags,
    version,
    license,
    tool,
    body: normalized,
  };
}

/**
 * Generates a safe ASCII directory slug for ZIP packaging without path traversal.
 */
export function buildSkillSlug(title: string, entryId: string): string {
  const ascii = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (ascii && ascii.length >= 2) return ascii;
  const idPart = entryId.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 8) || "item";
  return `skill-${idPart}`;
}

function escapeYamlScalar(value: string): string {
  const clean = value.replace(/\r?\n/g, " ").trim();
  if (!clean) return '""';
  if (/[:#[\]{}&*!|>'"%@`]/.test(clean) || clean.startsWith("-") || clean.startsWith(" ")) {
    return JSON.stringify(clean);
  }
  return clean;
}

export function renderSkillMdContent(entry: LibraryEntry, slug: string): string {
  const body = entry.body.replace(/\r\n/g, "\n").trim();
  if (FRONTMATTER_RE.test(body)) {
    return `${body}\n`;
  }
  const lines = [
    "---",
    `name: ${escapeYamlScalar(slug)}`,
    `description: ${escapeYamlScalar(entry.task || entry.title)}`,
  ];
  if (entry.version) lines.push(`version: ${escapeYamlScalar(entry.version)}`);
  if (entry.license) lines.push(`license: ${escapeYamlScalar(entry.license)}`);
  lines.push("---", "");
  if (body) {
    lines.push(body);
  } else {
    lines.push(`# ${entry.title}`, "");
    if (entry.task) lines.push(entry.task, "");
    if (entry.url) lines.push(`源码地址：${entry.url}`, "");
  }
  return `${lines.join("\n").trim()}\n`;
}

function extractFrontmatterSlug(body: string): string {
  const normalized = body.replace(/\r\n/g, "\n").trim();
  const fmMatch = normalized.match(FRONTMATTER_RE);
  if (!fmMatch) return "";
  for (const line of fmMatch[1].split("\n")) {
    const kv = line.match(/^name\s*:\s*(.*)$/i);
    if (!kv) continue;
    const rawVal = kv[1].trim();
    const quotedMatch = rawVal.match(/^(?:"([^"]*)"|'([^']*)')(?:\s+#.*)?$/);
    const unquoted = quotedMatch
      ? (quotedMatch[1] ?? quotedMatch[2] ?? "").trim()
      : rawVal.replace(/\s+#.*$/, "").trim();
    if (/^[a-z0-9](?:[a-z0-9_-]{0,63})?$/i.test(unquoted)) {
      return unquoted.toLowerCase();
    }
    return "";
  }
  return "";
}

export function packSkillZip(entry: LibraryEntry): { filename: string; slug: string; buffer: Buffer } {
  const slug = extractFrontmatterSlug(entry.body) || buildSkillSlug(entry.title, entry.id);
  const skillMd = renderSkillMdContent(entry, slug);
  const installLines = [
    `Skill: ${entry.title}`,
    `Slug: ${slug}`,
    entry.tool ? `适用工具: ${entry.tool}` : "",
    entry.version ? `版本: ${entry.version}` : "",
    entry.license ? `许可证: ${entry.license}` : "",
    entry.url ? `源码地址: ${entry.url}` : "",
    entry.sourceCommit ? `上游版本 Commit: ${entry.sourceCommit}` : "",
    entry.prerequisites ? `前置依赖: ${entry.prerequisites}` : "",
    "",
    "安装方式（解压后将整个目录放入以下任一路径即可）：",
    `  - Antigravity / 通用 Agent: ~/.agents/skills/${slug}/`,
    `  - Claude Code: ~/.claude/skills/${slug}/ 或项目内 .claude/skills/${slug}/`,
    `  - Codex CLI: ~/.codex/skills/${slug}/`,
    `  - Cursor: .cursor/skills/${slug}/`,
    "",
    "确保目录中包含 SKILL.md 文件，重启或新建会话即可生效。",
  ].filter((line, idx, arr) => line !== "" || (idx > 0 && arr[idx - 1] !== ""));

  const files: ZipEntryInput[] = [
    { name: `${slug}/SKILL.md`, data: Buffer.from(skillMd, "utf8") },
    { name: `${slug}/INSTALL.txt`, data: Buffer.from(`${installLines.join("\n")}\n`, "utf8") },
  ];

  const licenseNotice = entry.licenseText?.trim()
    || (entry.license && entry.url
      ? `License: ${entry.license}\nSource: ${entry.url}${entry.sourceCommit ? `\nCommit: ${entry.sourceCommit}` : ""}\n`
      : "");
  if (licenseNotice) {
    files.push({ name: `${slug}/LICENSE.txt`, data: Buffer.from(`${licenseNotice.trim()}\n`, "utf8") });
  }

  const buffer = buildZip(files);

  return {
    filename: `${slug}.zip`,
    slug,
    buffer,
  };
}
