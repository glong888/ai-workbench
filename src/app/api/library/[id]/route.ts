import { readAccessibleEntry } from "@/db/library";
import { withWorkspace } from "@/lib/auth";
import { librarySharePath } from "@/lib/library";

export const GET = withWorkspace(async (_request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const entry = librarySharePath(id) ? readAccessibleEntry(id.toLowerCase()) : null;
  return entry ? Response.json(entry) : Response.json({ error: "条目已撤回或不存在" }, { status: 404 });
});
