import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getLoginAccountSummary,
  normalizeEmail,
  revokeSession,
  sessionSeconds,
  setUserAvatar,
  verifyEmailLoginCode,
} from "@/db/identity";
import { checkAuthOrigin, sessionCookie } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { resolveClientIp } from "@/lib/client-ip";
import {
  AVATAR_MAX_BODY_BYTES,
  AVATAR_SIZE_ERROR,
  AvatarValidationError,
  processAvatarData,
} from "@/lib/avatar-server";

const bodySchema = z.object({
  email: z.email().max(254),
  code: z.string().trim().regex(/^\d{6}$/, "请输入 6 位数字验证码"),
  avatarData: z.string().nullable().optional(),
});

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  let origin: URL;
  try {
    origin = checkAuthOrigin(request);
  } catch {
    return NextResponse.json({ error: "登录请求来源无效" }, { status: 403, headers });
  }

  let email: string;
  let code: string;
  let avatarData: string | null | undefined;
  try {
    const parsed = bodySchema.parse(await readAuthBody(request, AVATAR_MAX_BODY_BYTES));
    email = normalizeEmail(parsed.email);
    code = parsed.code;
    avatarData = parsed.avatarData;
  } catch (error) {
    if (error instanceof Error && error.message === "请求过大") {
      return NextResponse.json({ error: AVATAR_SIZE_ERROR }, { status: 413, headers });
    }
    return NextResponse.json({ error: "请输入有效的邮箱和 6 位数字验证码" }, { status: 400, headers });
  }

  const result = verifyEmailLoginCode(email, code, undefined, resolveClientIp(request));
  if (result.status !== "ok") {
    if (result.status === "limited") {
      return NextResponse.json(
        { error: result.message, retryAfterSeconds: result.retryAfterSeconds },
        { status: 429, headers: { ...headers, "Retry-After": String(result.retryAfterSeconds) } },
      );
    }
    return NextResponse.json({ error: "邮箱或验证码不正确，或验证码已过期" }, { status: 401, headers });
  }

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
