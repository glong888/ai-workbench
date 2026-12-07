import { z } from "zod";
import { issueWorkbuddyConnector, readWorkbuddyConnectors, revokeWorkbuddyConnector, sessionUser } from "@/db/identity";
import { checkAuthOrigin, requestToken, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { workbuddyConnectorEnabled, workbuddyConnectorMode, workbuddyMockEnabled } from "@/lib/workbuddy-connector";
import { workspaceId } from "@/lib/workspace";

const command = z.strictObject({ action: z.enum(["issue", "revoke"]), mode: workbuddyConnectorMode });

export const GET = withWorkspace(() => Response.json({
  enabled: workbuddyConnectorEnabled(),
  connectors: readWorkbuddyConnectors(workspaceId()),
}));

export const POST = withWorkspace(async (request) => {
  try { checkAuthOrigin(request); } catch { return Response.json({ error: "请在 HTTPS 或本机测试地址操作" }, { status: 403 }); }
  const parsed = command.safeParse(await readAuthBody(request).catch(() => null));
  if (!parsed.success) return Response.json({ error: "上报授权操作无效" }, { status: 400 });
  const { action, mode } = parsed.data;
  if (mode === "mock" && !workbuddyMockEnabled()) return Response.json({ error: "此实例未启用模拟上报" }, { status: 400 });
  // 在异步读取请求体之后重新校验会话，避免已失效的会话签发凭据。
  const user = sessionUser(requestToken(request));
  if (user?.id !== workspaceId()) return Response.json({ error: "请先登录" }, { status: 401 });
  if (action === "revoke") {
    revokeWorkbuddyConnector(user.id, mode);
    return Response.json({ ok: true });
  }
  if (!workbuddyConnectorEnabled()) return Response.json({ error: "WorkBuddy 本机同步尚未启用" }, { status: 403 });
  return Response.json(issueWorkbuddyConnector(user.id, mode), { status: 201 });
});
