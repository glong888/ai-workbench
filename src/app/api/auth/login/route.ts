import { NextResponse } from "next/server";
import { getLoginAccountSummary, login, revokeSession, sessionSeconds, setUserAvatar } from "@/db/identity";
import { checkAuthOrigin, sessionCookie } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { resolveClientIp } from "@/lib/client-ip";
import {
  AVATAR_MAX_BODY_BYTES,
  AVATAR_SIZE_ERROR,
  AvatarValidationError,
  processAvatarData,
} from "@/lib/avatar-server";

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  let origin: URL;
  try { origin = checkAuthOrigin(request); } catch {
    return NextResponse.json({ error: "登录请求来源无效" }, { status: 403, headers });
  }
  let username: unknown;
  let password: unknown;
  let avatarData: unknown;
  try {
    ({ username, password, avatarData } = await readAuthBody(request, AVATAR_MAX_BODY_BYTES) as {
      username?: unknown;
      password?: unknown;
      avatarData?: unknown;
    });
  } catch (error) {
    if (error instanceof Error && error.message === "请求过大") {
      return NextResponse.json({ error: AVATAR_SIZE_ERROR }, { status: 413, headers });
    }
    return NextResponse.json({ error: "登录请求格式有误" }, { status: 400, headers });
  }
  if (typeof username !== "string" || typeof password !== "string") {
    return NextResponse.json({ error: "请输入用户名和密码" }, { status: 400, headers });
  }
  if (avatarData !== undefined && avatarData !== null && typeof avatarData !== "string") {
    return NextResponse.json({ error: "头像数据格式有误" }, { status: 400, headers });
  }
  const result = await login(username, password, { clientIp: resolveClientIp(request) });
  if (result.status !== "ok") {
    if (result.status === "limited") {
      return NextResponse.json(
        { error: result.message, retryAfterSeconds: result.retryAfterSeconds },
        { status: 429, headers: { ...headers, "Retry-After": String(result.retryAfterSeconds) } },
      );
    }
    return NextResponse.json({ error: "用户名或密码不正确" }, { status: 401, headers });
  }

  // 仅在身份验证通过后处理可选的头像更新，避免未认证请求消耗图片处理资源或篡改资料
  if (avatarData !== undefined) {
    try {
      const storedAvatar = await processAvatarData(avatarData);
      setUserAvatar(result.userId, storedAvatar);
    } catch (error) {
      revokeSession(result.token);
      if (error instanceof AvatarValidationError) {
        return NextResponse.json({ error: error.message }, { status: error.status, headers });
      }
      return NextResponse.json({ error: "更新头像失败，请检查图片格式后重试" }, { status: 400, headers });
    }
  }

  const profile = getLoginAccountSummary(result.userId);
  const response = NextResponse.json({ ok: true, profile }, { headers });
  response.cookies.set(sessionCookie, result.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.protocol === "https:",
    path: "/",
    maxAge: sessionSeconds,
  });
  return response;
}
