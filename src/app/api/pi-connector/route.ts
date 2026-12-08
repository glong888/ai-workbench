import { z } from "zod";
import { issuePiConnector, readPiConnectors, revokePiConnector, sessionUser } from "@/db/identity";
import { checkAuthOrigin, requestToken, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { piConnectorEnabled, piConnectorMode, piMockEnabled } from "@/lib/pi-connector";
import { workspaceId } from "@/lib/workspace";

const command = z.strictObject({ action: z.enum(["issue", "revoke"]), mode: piConnectorMode });

export const GET = withWorkspace(() => {
  const enabled = piConnectorEnabled();
  const connectors = readPiConnectors(workspaceId());
  return Response.json({
    enabled,
    connectors: enabled ? connectors : connectors.map(({ mode, expiresAt }) => ({ mode, expiresAt, report: null })),
  });
});

export const POST = withWorkspace(async (request) => {
  try { checkAuthOrigin(request); } catch { return Response.json({ error: "请在 HTTPS 或本机测试地址操作" }, { status: 403 }); }
  const parsed = command.safeParse(await readAuthBody(request).catch(() => null));
  if (!parsed.success) return Response.json({ error: "上报授权操作无效" }, { status: 400 });
  const { action, mode } = parsed.data;
  if (mode === "mock" && !piMockEnabled()) return Response.json({ error: "此实例未启用模拟上报" }, { status: 400 });
  const user = sessionUser(requestToken(request));
  if (user?.id !== workspaceId()) return Response.json({ error: "请先登录" }, { status: 401 });
  if (action === "revoke") {
    revokePiConnector(user.id, mode);
    return Response.json({ ok: true });
  }
  if (!piConnectorEnabled()) return Response.json({ error: "Pi Agent 本机同步尚未启用" }, { status: 403 });
  return Response.json(issuePiConnector(user.id, mode), { status: 201 });
});