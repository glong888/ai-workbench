import { withWorkspace } from "@/lib/auth";
import { buildWindowsSilentFixBundle } from "@/lib/windows-silent-fix";

export const runtime = "nodejs";

export const GET = withWorkspace(async (request) => {
  try {
    const bundle = await buildWindowsSilentFixBundle();
    const url = new URL(request.url);
    if (url.searchParams.get("meta") === "1") {
      return Response.json(
        { filename: bundle.filename, sha256: bundle.sha256 },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    return new Response(new Uint8Array(bundle.script), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${bundle.filename}"`,
        "Content-Length": String(bundle.script.length),
        "Cache-Control": "no-store",
        "X-AIW-Script-SHA256": bundle.sha256,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return Response.json({ error: "一键静音修复脚本暂时不可用" }, { status: 500 });
  }
});
