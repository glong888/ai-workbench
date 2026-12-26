import { z } from "zod";
import { channelTitles, changeLibrary, readLibrary, readLibraryPage, saveLibrary } from "@/db/library";
import { sessionUser } from "@/db/identity";
import { isSiteAdmin } from "@/db/site-ai";
import { requestToken, withWorkspace } from "@/lib/auth";
import { workspaceId } from "@/lib/workspace";
import { readAuthBody } from "@/lib/auth-body";
import {
  bodyLabel,
  DEMO_RENDER_MODES,
  effectiveSkillDistribution,
  isKnowledgeKind,
  kindsFor,
  libraryKinds, searchFields, type SearchField,
  SKILL_CATEGORIES,
  SKILL_DEMO_MAX_CHARS,
  SKILL_DISTRIBUTIONS,
} from "@/lib/library";
import { sanitizeDemoHtml } from "@/lib/skill-demo-html";
import { assertSameOrigin } from "@/lib/validation";

const categoryValues = ["", ...Object.keys(SKILL_CATEGORIES)] as [string, ...string[]];
const distributionValues = Object.keys(SKILL_DISTRIBUTIONS) as [keyof typeof SKILL_DISTRIBUTIONS, ...(keyof typeof SKILL_DISTRIBUTIONS)[]];
const renderModeValues = Object.keys(DEMO_RENDER_MODES) as [keyof typeof DEMO_RENDER_MODES, ...(keyof typeof DEMO_RENDER_MODES)[]];

const save = z.strictObject({
  action: z.literal("save"),
  id: z.uuid().optional(),
  kind: z.enum(Object.keys(libraryKinds) as (keyof typeof libraryKinds)[]),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().max(60_000),
  url: z.string().trim().max(1000),
  tags: z.string().trim().max(160),
  tool: z.string().trim().max(100),
  version: z.string().trim().max(60),
  license: z.string().trim().max(100),
  task: z.string().trim().max(300).default(""),
  model: z.string().trim().max(100).default(""),
  channel: z.string().trim().max(160).default(""),
  outcome: z.string().trim().max(4000).default(""),
  promptExample: z.string().trim().max(4000).default(""),
  pricing: z.string().trim().max(500).default(""),
  region: z.string().trim().max(500).default(""),
  category: z.enum(categoryValues).optional().default(""),
  distribution: z.enum(distributionValues).optional(),
  installCmd: z.string().trim().max(400).optional().default(""),
  prerequisites: z.string().trim().max(240).optional().default(""),
  demoBaseline: z.string().trim().max(SKILL_DEMO_MAX_CHARS).optional().default(""),
  demoOutcome: z.string().trim().max(SKILL_DEMO_MAX_CHARS).optional().default(""),
  demoRenderMode: z.enum(renderModeValues).optional().default("text"),
  demoLive: z.boolean().optional().default(false),
});
const modify = z.strictObject({ action: z.enum(["publish", "withdraw", "delete"]), id: z.uuid() });

export const GET = withWorkspace((request) => {
  const params = new URL(request.url).searchParams;
  const mode = params.get("mode") ?? "resources";
  const scope = params.get("scope") ?? "team";
  if ((mode !== "resources" && mode !== "information" && mode !== "all") || (scope !== "team" && scope !== "mine")) {
    return Response.json({ error: "资源类别无效" }, { status: 400 });
  }
  const kind = params.get("kind");
  if (kind !== null && !Object.hasOwn(kindsFor(mode), kind)) {
    return Response.json({ error: "资源类型不属于所选类别" }, { status: 400 });
  }
  if (kind === "channel" && params.get("titles") === "1") {
    return Response.json({ mode, scope, entries: channelTitles(scope) });
  }
  if (params.has("page")) {
    const page = Number(params.get("page"));
    const field = params.get("field") ?? "all";
    const query = params.get("q")?.trim() ?? "";
    const channel = params.get("channel") ?? "";
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || !Object.hasOwn(searchFields, field)
        || query.length > 256 || channel.length > 160) {
      return Response.json({ error: "请检查页码和搜索条件" }, { status: 400 });
    }
    return Response.json({ mode, scope, ...readLibraryPage(mode, scope, kind, page, query, field as SearchField, channel) });
  }
  return Response.json({ mode, scope, entries: readLibrary(mode, scope, kind) });
});

export const POST = withWorkspace(async (request) => {
  try { assertSameOrigin(request); } catch { return Response.json({ error: "请求来源无效" }, { status: 403 }); }
  let rawBody: unknown;
  try {
    // 60k body + 24k baseline + 24k outcome in UTF-8 CJK + JSON escapes can reach ~380 KiB.
    rawBody = await readAuthBody(request, 512 * 1024);
  } catch (cause) {
    const message = cause instanceof Error && /过大|too large|size/i.test(cause.message)
      ? "提交内容体积超过 512 KB 上限，请适当精简正文或对比演示内容"
      : "请求体格式无效";
    return Response.json({ error: message }, { status: 400 });
  }
  const parsed = z.union([save, modify]).safeParse(rawBody);
  if (!parsed.success) return Response.json({ error: "请检查标题和内容长度" }, { status: 400 });
  if (sessionUser(requestToken(request))?.id !== workspaceId()) return Response.json({ error: "请先登录" }, { status: 401 });
  const input = parsed.data;
  let found: boolean;
  if (input.action === "save") {
    let url: URL | undefined;
    try { if (input.url) url = new URL(input.url); } catch { return Response.json({ error: "来源链接无效" }, { status: 400 }); }
    if (url && (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)) {
      return Response.json({ error: "请使用不含登录凭据的 HTTP(S) 链接" }, { status: 400 });
    }
    if (input.kind === "link" && !url) return Response.json({ error: "请填写来源链接" }, { status: 400 });
    if (input.kind === "skill") {
      const admin = isSiteAdmin(workspaceId());
      if (!admin && (input.distribution === "cli" || input.installCmd.length > 0)) {
        return Response.json({ error: "仅站长可配置 CLI 一键安装命令，普通成员请填源码地址或导入单文件 SKILL.md" }, { status: 403 });
      }
      if (!admin && input.demoLive) {
        return Response.json({ error: "仅站长审核后可开放 Skill 现场 AI 实测对比" }, { status: 403 });
      }
      const distribution = effectiveSkillDistribution({
        distribution: input.distribution,
        installCmd: admin ? input.installCmd : "",
        body: input.body,
      });
      if (distribution === "cli" && !input.installCmd) {
        return Response.json({ error: "CLI 套件模式必须填写官方安装命令" }, { status: 400 });
      }
      if (distribution === "inline" && !input.body) {
        return Response.json({ error: "ZIP 即用模式必须填写 SKILL.md 正文" }, { status: 400 });
      }
      if (distribution === "link" && !url) {
        return Response.json({ error: "官方源码模式必须填写来源网址" }, { status: 400 });
      }
      if (!url && !input.body && !input.installCmd) {
        return Response.json({ error: "Skill 请填写 SKILL.md 内容、安装命令或源码地址" }, { status: 400 });
      }
      const cleanBaseline = input.demoRenderMode === "html" ? sanitizeDemoHtml(input.demoBaseline) : input.demoBaseline;
      const cleanOutcome = input.demoRenderMode === "html" ? sanitizeDemoHtml(input.demoOutcome) : input.demoOutcome;
      if (cleanBaseline.length > SKILL_DEMO_MAX_CHARS) {
        return Response.json(
          { error: `「未装 Skill 基准对照」清洗转义后超过 ${SKILL_DEMO_MAX_CHARS.toLocaleString()} 字上限（当前 ${cleanBaseline.length.toLocaleString()} 字），请精简后保存` },
          { status: 400 },
        );
      }
      if (cleanOutcome.length > SKILL_DEMO_MAX_CHARS) {
        return Response.json(
          { error: `「启用 Skill 产出预览」清洗转义后超过 ${SKILL_DEMO_MAX_CHARS.toLocaleString()} 字上限（当前 ${cleanOutcome.length.toLocaleString()} 字），请精简后保存` },
          { status: 400 },
        );
      }
      found = saveLibrary(
        {
          ...input,
          url: url?.href ?? "",
          category: input.category as keyof typeof SKILL_CATEGORIES | "",
          distribution,
          installCmd: admin && distribution === "cli" ? input.installCmd : "",
          prerequisites: input.prerequisites,
          demoBaseline: cleanBaseline,
          demoOutcome: cleanOutcome,
          demoRenderMode: input.demoRenderMode,
          demoLive: admin && distribution === "inline" && Boolean(input.demoLive),
        },
        input.id,
      );
    } else {
      if (input.kind === "channel" && !url) return Response.json({ error: "请填写服务入口网址" }, { status: 400 });
      if (input.kind === "channel" && url) {
        const keys = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()];
        if (keys.some((key) => /^(?:access[-_]?token|refresh[-_]?token|id[-_]?token|token|api[-_]?key|client[-_]?secret|password)$/i.test(key))) {
          return Response.json({ error: "请填写服务的公开入口网址，移除个人认证参数。" }, { status: 400 });
        }
      }
      if (isKnowledgeKind(input.kind) && !input.task) return Response.json({ error: "请填写适用任务" }, { status: 400 });
      if (input.kind !== "link" && !input.body) return Response.json({ error: `请填写${bodyLabel(input.kind)}` }, { status: 400 });
      if (input.kind === "case" && !input.outcome) return Response.json({ error: "请填写实际效果与经验" }, { status: 400 });
      found = saveLibrary({ ...input, url: url?.href ?? "", category: "", distribution: "inline", installCmd: "", demoLive: false }, input.id);
    }
  } else found = changeLibrary(input.action, input.id);
  return found ? Response.json({ ok: true }) : Response.json({ error: "条目不存在" }, { status: 404 });
});
