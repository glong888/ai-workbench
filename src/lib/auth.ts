import { cookies } from "next/headers";
import { sessionUser } from "@/db/identity";
import { inWorkspace, workspaceId } from "@/lib/workspace";
import { assertSameOrigin } from "@/lib/validation";

export const sessionCookie = "aiw_session";

export function requestToken(request: Request): string | undefined {
  const token = request.headers.get("cookie")?.split(/;\s*/).find((part) => part.startsWith(`${sessionCookie}=`))?.slice(sessionCookie.length + 1);
  const expected = request.headers.get("X-AIW-Workspace");
  if (expected !== null && String(sessionUser(token)?.id) !== expected) return undefined;
  return token;
}

export function isCurrentSession(request: Request): boolean {
  return sessionUser(requestToken(request))?.id === workspaceId();
}

export async function currentUser() {
  return sessionUser((await cookies()).get(sessionCookie)?.value);
}

export function checkAuthOrigin(request: Request): URL {
  assertSameOrigin(request);
  const origin = new URL(request.headers.get("origin")!);
  if (origin.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) {
    throw new Error("请使用 HTTPS 或本机 SSH 隧道");
  }
  return origin;
}

export function withWorkspace<Args extends [] | [unknown]>(handler: (request: Request, ...args: Args) => Response | Promise<Response>) {
  return async (request: Request, ...args: Args): Promise<Response> => {
    const user = sessionUser(requestToken(request));
    if (!user) return Response.json({ error: "请先登录" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    const response = await inWorkspace(user.id, () => handler(request, ...args));
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  };
}
