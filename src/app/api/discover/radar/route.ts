import { NextResponse } from "next/server";
import { z } from "zod";
import { readAiRadarPayload, readBoardStatuses, readRadarSyncStatuses } from "@/db/ai-radar";
import { isSiteAdmin } from "@/db/site-ai";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { syncAiRadar } from "@/lib/ai-radar-sync";
import { invalidateDiscoverPulseCache } from "@/lib/discover-context";
import { assertSameOrigin, formatClientError, SameOriginError } from "@/lib/validation";
import { workspaceId } from "@/lib/workspace";

const syncBodySchema = z.strictObject({
  action: z.literal("sync"),
  scope: z.enum(["all", "leaderboard", "releases", "priceai", "text", "code", "vision"]).optional().default("all"),
});

export const GET = withWorkspace((request) => {
  if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const userId = workspaceId();
  const view = new URL(request.url).searchParams.get("view");
  if (view === "status") {
    return NextResponse.json({ nowIso: new Date().toISOString(), syncStatuses: readRadarSyncStatuses(), boardStatuses: readBoardStatuses() });
  }
  const data = readAiRadarPayload();
  const base = { nowIso: data.nowIso, isAdmin: isSiteAdmin(userId), syncStatuses: data.syncStatuses };
  if (view === "releases") {
    const ranks = data.boards.flatMap(board => board.rows.flatMap(row => row.modelId ? [{
      category: board.category, provider: board.provider, modelId: row.modelId, modelKey: row.modelKey,
      rank: row.rank, selected: data.defaults[board.category].provider === board.provider,
    }] : []));
    return NextResponse.json({ ...base, releases: data.releases, ranks });
  }
  if (view === "leaderboard") return NextResponse.json({ ...base, boards: data.boards, defaults: data.defaults });
  if (view === "pricing") return NextResponse.json({ ...base, prices: data.prices });
  return NextResponse.json({ ...data, ...base });
});

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const adminId = workspaceId();
    if (!isSiteAdmin(adminId)) {
      return NextResponse.json({ error: "仅站长可手动触发全站榜单与比价同步" }, { status: 403 });
    }
    const parsed = syncBodySchema.parse(await readAuthBody(request, 4 * 1024));
    const summary = await syncAiRadar(parsed.scope);
    invalidateDiscoverPulseCache();
    if (new URL(request.url).searchParams.get("view") === "status") return NextResponse.json({ summary });
    return NextResponse.json({
      summary,
      ...readAiRadarPayload(),
      isAdmin: true,
    });
  } catch (error) {
    if (error instanceof SameOriginError) {
      return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    }
    return NextResponse.json({ error: formatClientError(error, "同步榜单与比价失败") }, { status: 400 });
  }
});
