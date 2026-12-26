export const resourceKinds = { case: "使用案例", guide: "操作指南", channel: "AI 渠道", link: "链接", prompt: "提示词", template: "模板", skill: "Skill" } as const;
export const informationKinds = { notice: "团队公告", release: "模型与套餐变动", status: "服务状态" } as const;
export const libraryKinds = { ...resourceKinds, ...informationKinds };
export type LibraryKind = keyof typeof libraryKinds;
export type LibraryMode = "resources" | "information";
export const kindsFor = (mode: LibraryMode | "all") => mode === "all" ? libraryKinds : mode === "resources" ? resourceKinds : informationKinds;
export type LibraryFilter = LibraryKind | "updates" | "";
export function libraryFilter(value: string | null): LibraryFilter {
  return value === "updates" || (value && Object.hasOwn(libraryKinds, value)) ? value as LibraryFilter : "";
}

export const SKILL_CATEGORIES = {
  frontend: "前端 UI",
  ppt: "PPT 演示",
  video: "视频制作",
  docs: "文档报告",
  engineering: "研发提效",
  domain: "硬件 / 专业",
  other: "其他",
} as const;
export type SkillCategory = keyof typeof SKILL_CATEGORIES;

export const SKILL_DISTRIBUTIONS = {
  inline: "ZIP 即用",
  cli: "CLI 套件",
  link: "官方源码",
} as const;
export type SkillDistribution = keyof typeof SKILL_DISTRIBUTIONS;

export const DEMO_RENDER_MODES = {
  text: "文本对比",
  html: "HTML 视觉对比",
} as const;
export type DemoRenderMode = keyof typeof DEMO_RENDER_MODES;

export const SKILL_DEMO_MAX_CHARS = 24_000;

export interface LibraryFields {
  kind: LibraryKind; title: string; body: string; url: string; tags: string; tool: string; version: string; license: string;
  task: string; model: string; channel: string; outcome: string; promptExample: string; pricing: string; region: string;
  category?: SkillCategory | "";
  distribution?: SkillDistribution;
  installCmd?: string;
  prerequisites?: string;
  demoBaseline?: string;
  demoOutcome?: string;
  demoRenderMode?: DemoRenderMode;
  demoLive?: boolean;
  seedKey?: string;
  sourceCommit?: string;
  licenseText?: string;
}

export interface LibraryEntry extends LibraryFields {
  id: string; publishedAt: string | null; updatedAt: string; author: string; editable: boolean;
  hasDemo?: boolean;
  hasComparisonDemo?: boolean;
}

export type LibrarySummary = Pick<LibraryEntry,
  "id" | "kind" | "title" | "url" | "tags" | "task" | "publishedAt" | "updatedAt" | "author" | "editable"
> & { hasBody: boolean };

export function isSkillCategory(value: unknown): value is SkillCategory {
  return typeof value === "string" && Object.hasOwn(SKILL_CATEGORIES, value);
}

export function isSkillDistribution(value: unknown): value is SkillDistribution {
  return typeof value === "string" && Object.hasOwn(SKILL_DISTRIBUTIONS, value);
}

export function isDemoRenderMode(value: unknown): value is DemoRenderMode {
  return typeof value === "string" && Object.hasOwn(DEMO_RENDER_MODES, value);
}

export function effectiveSkillDistribution(entry: Pick<LibraryFields, "distribution" | "installCmd" | "body">): SkillDistribution {
  if (entry.distribution && isSkillDistribution(entry.distribution)) {
    return entry.distribution;
  }
  if (entry.installCmd?.trim()) return "cli";
  if (entry.body?.trim()) return "inline";
  return "link";
}

export function inferSkillCategory(entry: Pick<LibraryFields, "category" | "title" | "task" | "tags">): SkillCategory {
  if (entry.category && isSkillCategory(entry.category)) {
    return entry.category;
  }
  const hay = `${entry.title} ${entry.task} ${entry.tags}`.toLowerCase();
  if (/(ppt|pptx|slide|幻灯片|演示文稿|汇报)/.test(hay)) return "ppt";
  if (/(视频|剪辑|ffmpeg|remotion|manim|动效|字幕|录屏|video)/.test(hay)) return "video";
  if (/(前端|ui|ux|design|界面|网页|css|tailwind|shadcn|组件|设计系统|impeccable)/.test(hay)) return "frontend";
  if (/(文档|报告|研报|白皮书|论文|写作|润色|去\s*ai\s*味|humanizer|docx|pdf|周报|prd)/.test(hay)) return "docs";
  if (/(电赛|嵌入式|stm32|硬件|电路|pcb|信号处理|fpga|仪器|nuedc)/.test(hay)) return "domain";
  if (/(handoff|交接|源码|开源|git|代码审查|review|测试|工作流|工程|调试|架构)/.test(hay)) return "engineering";
  return "other";
}

export function hasSkillDemo(entry: Pick<LibraryEntry, "hasDemo" | "promptExample" | "outcome" | "demoBaseline" | "demoOutcome" | "demoLive">): boolean {
  if (entry.hasDemo !== undefined) return Boolean(entry.hasDemo);
  return Boolean(
    entry.promptExample?.trim()
      || entry.outcome?.trim()
      || entry.demoBaseline?.trim()
      || entry.demoOutcome?.trim()
      || entry.demoLive,
  );
}

export function isKnowledgeKind(kind: LibraryKind) {
  return kind === "case" || kind === "guide" || kind === "channel";
}

export function bodyLabel(kind: LibraryKind) {
  switch (kind) {
    case "case": return "实际操作过程";
    case "guide": return "操作步骤";
    case "channel": return "开通与使用方法";
    case "skill": return "SKILL.md 或摘要";
    case "link": return "说明";
    default: return "内容";
  }
}

export const searchFields = { all: "全部字段", task: "任务", tool: "工具", model: "模型", channel: "渠道" } as const;
export type SearchField = keyof typeof searchFields;

const normalize = (text: string) => text.normalize("NFKC").trim().toLowerCase();

export function isChannelExperience(entry: LibraryEntry, channel: string) {
  return (entry.kind === "case" || entry.kind === "guide") && Boolean(channel.trim()) && normalize(entry.channel) === normalize(channel);
}

export function entryMatches(entry: LibraryEntry, kind: LibraryFilter, query: string, field: SearchField) {
  if (kind === "updates" ? !Object.hasOwn(informationKinds, entry.kind) : kind && entry.kind !== kind) return false;
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const channel = entry.kind === "channel" ? [entry.title, entry.url].join(" ") : entry.channel;
  const text = field === "all" ? [libraryKinds[entry.kind], entry.title, entry.author, entry.tags, entry.body, entry.task, entry.tool,
    entry.model, entry.channel, entry.outcome, entry.promptExample, entry.pricing, entry.region, entry.version, entry.license, entry.url].join(" ")
    : field === "channel" ? channel : entry[field];
  const haystack = normalize(text);
  return terms.every((term) => haystack.includes(term));
}

// Only an application-generated entry ID can be a sign-in return target.
export function librarySharePath(id: unknown): string | null {
  return typeof id === "string" && id.length === 36 && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id) ? `/share/${id}` : null;
}
