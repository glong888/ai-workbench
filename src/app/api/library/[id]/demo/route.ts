import { readAccessibleEntry } from "@/db/library";
import { withWorkspace } from "@/lib/auth";
import { effectiveSkillDistribution, inferSkillCategory, librarySharePath } from "@/lib/library";

export const GET = withWorkspace(async (_request, context: unknown) => {
  const { id } = await (context as { params: Promise<{ id: string }> }).params;
  if (!librarySharePath(id)) {
    return Response.json({ error: "Skill 编号无效" }, { status: 400 });
  }
  const entry = readAccessibleEntry(id.toLowerCase());
  if (!entry || entry.kind !== "skill") {
    return Response.json({ error: "找不到可查看的 Skill" }, { status: 404 });
  }
  const distribution = effectiveSkillDistribution(entry);
  return Response.json({
    id: entry.id,
    title: entry.title,
    task: entry.task,
    tool: entry.tool,
    model: entry.model,
    channel: entry.channel,
    tags: entry.tags,
    url: entry.url,
    version: entry.version,
    license: entry.license,
    author: entry.author,
    category: inferSkillCategory(entry),
    rawCategory: entry.category ?? "",
    body: entry.body,
    distribution,
    installCmd: entry.installCmd ?? "",
    prerequisites: entry.prerequisites ?? "",
    promptExample: entry.promptExample,
    demoBaseline: entry.demoBaseline ?? "",
    demoOutcome: entry.demoOutcome?.trim() ? entry.demoOutcome : entry.outcome,
    outcome: entry.outcome,
    demoRenderMode: entry.demoRenderMode ?? "text",
    demoLive: Boolean(entry.demoLive && distribution === "inline" && entry.body.trim()),
    canDownloadZip: distribution === "inline" && Boolean(entry.body.trim()),
    updatedAt: entry.updatedAt,
  });
});
