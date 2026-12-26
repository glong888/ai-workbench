import { after, NextResponse } from "next/server";
import { z } from "zod";
import { issueEmailVerificationCode, normalizeEmail } from "@/db/identity";
import { checkAuthOrigin } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { resolveClientIp } from "@/lib/client-ip";
import { isEmailDeliveryConfigured, sendVerificationCodeEmail } from "@/lib/email";

const bodySchema = z.object({
  email: z.email().max(254),
});

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    checkAuthOrigin(request);
  } catch {
    return NextResponse.json({ error: "请求来源无效" }, { status: 403, headers });
  }

  let parsedEmail: string;
  try {
    const raw = await readAuthBody(request, 2048);
    parsedEmail = normalizeEmail(bodySchema.parse(raw).email);
  } catch {
    return NextResponse.json({ error: "请输入有效的邮箱地址" }, { status: 400, headers });
  }

  if (!isEmailDeliveryConfigured()) {
    return NextResponse.json(
      { error: "站点尚未配置邮件发送服务，请先使用密码登录或联系管理员配置发信邮箱" },
      { status: 503, headers },
    );
  }

  const issued = issueEmailVerificationCode({
    email: parsedEmail,
    purpose: "login",
    clientIp: resolveClientIp(request),
  });
  if (issued.status === "limited") {
    return NextResponse.json(
      { error: issued.message, retryAfterSeconds: issued.retryAfterSeconds },
      { status: 429, headers: { ...headers, "Retry-After": String(issued.retryAfterSeconds) } },
    );
  }
  if (issued.status === "conflict") {
    return NextResponse.json({ error: issued.message }, { status: 409, headers });
  }

  if (issued.shouldDeliver) {
    // Send after responding: a slower reply or a delivery error would reveal which emails are registered.
    after(async () => {
      try {
        await sendVerificationCodeEmail({
          to: parsedEmail,
          code: issued.code,
          purpose: "login",
          expiresMinutes: issued.expiresMinutes,
        });
      } catch (cause) {
        console.error("login code email failed:", cause instanceof Error ? cause.message : "unknown error");
      }
    });
  }

  return NextResponse.json(
    {
      ok: true,
      cooldownSeconds: issued.cooldownSeconds,
      message: "如果该邮箱已完成验证绑定，6 位验证码已发送，10 分钟内有效",
    },
    { headers },
  );
}
