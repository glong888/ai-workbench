import { NextResponse } from "next/server";
import { z } from "zod";
import { changeCredentials, sessionUser } from "@/db/identity";
import { checkAuthOrigin, requestToken, sessionCookie } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { resolveClientIp } from "@/lib/client-ip";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";

const credentialsSchema = z.strictObject({
  username: z.string().max(256),
  currentPassword: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  newPassword: z.string().max(MAX_PASSWORD_LENGTH).optional(),
});

const errors = {
  session: [401, "登录已失效，请重新登录"],
  username: [400, "登录名须为 3–40 位字母、数字、点、短横线或下划线，并以字母或数字开头"],
  password: [400, `新密码须为 ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} 个字符`],
  unchanged: [400, "登录名未更改，且未填写新密码"],
  invalid: [403, "当前密码不正确"],
  duplicate: [409, "这个登录名已被使用"],
  limited: [429, "尝试次数过多，请稍后再试"],
} as const;

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
  let origin: URL;
  try { origin = checkAuthOrigin(request); }
  catch { return fail(403, "请求来源无效"); }
  const token = requestToken(request);
  if (!sessionUser(token)) return fail(...errors.session);

  const input = credentialsSchema.safeParse(await readAuthBody(request).catch(() => null));
  if (!input.success) return fail(400, "请求格式有误，请检查登录名和密码");
  const result = await changeCredentials(token, { ...input.data, clientIp: resolveClientIp(request) });
  if (result !== "ok") {
    const [status, error] = errors[result];
    return fail(status, error);
  }

  const response = NextResponse.json({ ok: true }, { headers });
  response.cookies.set(sessionCookie, "", { httpOnly: true, sameSite: "lax", secure: origin.protocol === "https:", path: "/", maxAge: 0 });
  return response;
}
