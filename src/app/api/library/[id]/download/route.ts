import { readAccessibleEntry } from "@/db/library";
import { withWorkspace } from "@/lib/auth";
import { effectiveSkillDistribution, librarySharePath } from "@/lib/library";
import { packSkillZip } from "@/lib/skill-package";

export const GET = withWorkspace(async (_request, context: unknown) => {
  const { id } = await (context as { params: Promise<{ id: string }> }).params;
  if (!librarySharePath(id)) {
    return Response.json({ error: "Skill 编号无效" }, { status: 400 });
  }
  const entry = readAccessibleEntry(id.toLowerCase());
  if (!entry || entry.kind !== "skill") {
    return Response.json({ error: "找不到可下载的 Skill" }, { status: 404 });
  }
  const distribution = effectiveSkillDistribution(entry);
  if (distribution !== "inline" || !entry.body.trim()) {
    return Response.json(
      { error: "该 Skill 为 CLI 多文件套件或官方外链，不支持单文件 ZIP 下载，请复制安装命令或前往官方源码仓库安装" },
      { status: 400 },
    );
  }
  const { filename, buffer } = packSkillZip(entry);
  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
});
