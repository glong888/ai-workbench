import { NextResponse } from "next/server";
import { z } from "zod";
import { inspectInviteToken, redeemInviteToken, sessionSeconds } from "@/db/identity";
import { checkAuthOrigin, sessionCookie } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { resolveClientIp } from "@/lib/client-ip";
import { MAX_PASSWORD_LENGTH } from "@/lib/password-policy";

const redeemSchema = z.strictObject({
  token: z.string().trim().min(1).max(128),
  username: z.string().max(80),
  teamAlias: z.string().trim().max(64).optional().default(""),
  password: z.string().max(MAX_PASSWORD_LENGTH + 16),
});

export function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const token = new URL(request.url).searchParams.get("token") ?? "";
  return NextResponse.json(inspectInviteToken(token), { headers });
}

export async function POST(request: Request) {
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  let origin: URL;
  try {
    origin = checkAuthOrigin(request);
  } catch {
    return NextResponse.json({ error: "注册请求来源无效" }, { status: 403, headers });
  }

  let body: unknown;
  try {
    body = await readAuthBody(request, 8 * 1024);
  } catch {
    return NextResponse.json({ error: "请求格式有误" }, { status: 400, headers });
  }

  const parsed = redeemSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "注册信息格式有误，请重新填写后提交" }, { status: 400, headers });
  }

  const result = await redeemInviteToken(parsed.data.token, {
    username: parsed.data.username,
    password: parsed.data.password,
    teamAlias: parsed.data.teamAlias || undefined,
    clientIp: resolveClientIp(request),
  });

  if (result.status !== "ok") {
    if (result.status === "limited") {
      return NextResponse.json(
        { error: result.message, retryAfterSeconds: result.retryAfterSeconds },
        {
          status: 429,
          headers: { ...headers, "Retry-After": String(result.retryAfterSeconds) },
        },
      );
    }
    const status =
      result.status === "duplicate" || result.status === "alias_error" ? 409 :
      result.status === "invalid_invite" ? 410 :
      400;
    const field =
      result.status === "username" || result.status === "duplicate" ? "username" :
      result.status === "password" ? "password" :
      result.status === "alias_error" ? "teamAlias" :
      undefined;
    return NextResponse.json({ error: result.message, field }, { status, headers });
  }

  const response = NextResponse.json({ ok: true, username: result.username }, { headers });
  response.cookies.set(sessionCookie, result.sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.protocol === "https:",
    path: "/",
    maxAge: sessionSeconds,
  });
  return response;
}
