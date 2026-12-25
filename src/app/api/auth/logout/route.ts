import { NextResponse } from "next/server";
import { revokeSession } from "@/db/identity";
import { checkAuthOrigin, requestToken, sessionCookie } from "@/lib/auth";

export function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  let origin: URL;
  try { origin = checkAuthOrigin(request); } catch {
    return NextResponse.json({ error: "退出请求来源无效" }, { status: 403, headers });
  }
  const token = requestToken(request);
  if (!token && request.headers.has("X-AIW-Workspace")) return NextResponse.json({ error: "登录状态已改变，请刷新页面" }, { status: 409 });
  revokeSession(token);
  const response = NextResponse.redirect(new URL("/login", origin), { status: 303, headers });
  response.cookies.set(sessionCookie, "", { httpOnly: true, sameSite: "lax", secure: origin.protocol === "https:", path: "/", maxAge: 0 });
  return response;
}
