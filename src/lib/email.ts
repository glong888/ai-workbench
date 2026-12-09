import nodemailer from "nodemailer";
import { Resend } from "resend";

let resend: Resend | null = null;

interface EmailPayload {
  to: string;
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function getResend(): Resend {
  if (!resend) {
    if (!process.env.RESEND_API_KEY) {
      throw new Error("RESEND_API_KEY 环境变量未设置");
    }
    resend = new Resend(process.env.RESEND_API_KEY);
  }
  return resend;
}

export function isEmailDeliveryConfigured(): boolean {
  const qqEmail = process.env.AIW_CHAMPION_QQ_EMAIL?.trim();
  const qqAuthCode = process.env.AIW_CHAMPION_QQ_AUTH_CODE?.trim();
  if (qqEmail && qqAuthCode && /^[A-Z0-9._-]+@qq\.com$/i.test(qqEmail)) {
    return true;
  }
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const resendFrom = process.env.AIW_CHAMPION_EMAIL_FROM?.trim();
  return Boolean(resendKey && resendFrom);
}

export class EmailDeliveryError extends Error {
  readonly retrySafe: boolean;
  constructor(message: string, retrySafe: boolean) {
    super(message);
    this.name = "EmailDeliveryError";
    this.retrySafe = retrySafe;
  }
}

export function emailSupportsIdempotencyKey(): boolean {
  const qqEmail = process.env.AIW_CHAMPION_QQ_EMAIL?.trim();
  const qqAuthCode = process.env.AIW_CHAMPION_QQ_AUTH_CODE?.trim();
  if (qqEmail || qqAuthCode) return false;
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.AIW_CHAMPION_EMAIL_FROM?.trim());
}

async function deliverEmail(
  message: EmailPayload,
  failureLabel: string,
  options?: { idempotencyKey?: string },
): Promise<void> {
  const qqEmail = process.env.AIW_CHAMPION_QQ_EMAIL?.trim();
  const qqAuthCode = process.env.AIW_CHAMPION_QQ_AUTH_CODE?.trim();
  if (qqEmail || qqAuthCode) {
    if (!qqEmail || !/^[A-Z0-9._-]+@qq\.com$/i.test(qqEmail)) {
      throw new Error("请配置有效的 QQ 发件邮箱 AIW_CHAMPION_QQ_EMAIL");
    }
    if (!qqAuthCode) throw new Error("AIW_CHAMPION_QQ_AUTH_CODE 环境变量未设置");
    const smtp = nodemailer.createTransport({
      host: "smtp.qq.com",
      port: 465,
      secure: true,
      auth: { user: qqEmail, pass: qqAuthCode },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    try {
      await smtp.sendMail({ ...message, from: { name: "爱之家", address: qqEmail } });
    } catch (cause) {
      const error = cause as { code?: string; responseCode?: number } | undefined;
      if (error?.code === "EAUTH") {
        throw new EmailDeliveryError("QQ 邮箱拒绝 SMTP 登录，请检查邮箱授权码和 SMTP 开关", true);
      }
      const status = typeof error?.responseCode === "number" ? `（SMTP ${error.responseCode}）` : "";
      const definitePreDataCodes = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EDNS"]);
      const retrySafe =
        (typeof error?.responseCode === "number" && error.responseCode >= 400) ||
        Boolean(error?.code && definitePreDataCodes.has(error.code));
      throw new EmailDeliveryError(`QQ 邮箱发送${failureLabel}失败${status}`, retrySafe);
    }
    return;
  }

  const from = process.env.AIW_CHAMPION_EMAIL_FROM?.trim();
  if (!from) throw new Error("AIW_CHAMPION_EMAIL_FROM 环境变量未设置");
  const { error } = options?.idempotencyKey
    ? await getResend().emails.send({ ...message, from }, { idempotencyKey: options.idempotencyKey })
    : await getResend().emails.send({ ...message, from });
  if (error) throw new EmailDeliveryError(`Resend 拒绝发送${failureLabel}（${error.name}）`, true);
}

export async function sendChampionNotification(
  userEmail: string,
  userName: string,
  quoteLink: string,
  options?: { idempotencyKey?: string },
): Promise<void> {
  const message: EmailPayload = {
    to: userEmail,
    subject: "🏆 恭喜！你成为了今日 AI 之王",
    html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <h1 style="color: #f59e0b; text-align: center;">🏆 恭喜！</h1>
          <p style="font-size: 16px; line-height: 1.6;">亲爱的 <strong>${escapeHtml(userName)}</strong>，</p>
          <p style="font-size: 16px; line-height: 1.6;">
            恭喜你成为今日 AI 之王！你在今天的 token 消费中排名第一，表现卓越！
          </p>
          <p style="font-size: 16px; line-height: 1.6;">
            作为今日冠军，你有机会留下一句名言，与所有成员分享你的智慧。
          </p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${escapeHtml(quoteLink)}"
               style="background-color: #f59e0b; color: white; padding: 12px 24px; 
                      text-decoration: none; border-radius: 6px; font-weight: bold; 
                      display: inline-block;">
              填写我的名言
            </a>
          </div>
          <p style="font-size: 14px; color: #666; line-height: 1.6;">
            温馨提示：名言限制在 50 字以内，且只能提交一次，请认真思考后再提交哦！
          </p>
          <hr style="border: none; border-top: 1px solid #eee; margin: 30px 0;" />
          <p style="font-size: 12px; color: #999; text-align: center;">
            此邮件由爱之家自动发送，请勿回复
          </p>
        </div>
    `,
    text: `
恭喜 ${userName}！

你成为了今日 AI 之王！你在今天的 token 消费中排名第一，表现卓越！

作为今日冠军，你有机会留下一句名言，与所有成员分享你的智慧。

请访问以下链接填写你的名言：
${quoteLink}

温馨提示：名言限制在 50 字以内，且只能提交一次，请认真思考后再提交哦！

此邮件由爱之家自动发送，请勿回复
    `.trim(),
  };
  await deliverEmail(message, "冠军邮件", options);
}

export async function sendVerificationCodeEmail(input: {
  to: string;
  code: string;
  purpose: "login" | "verify";
  expiresMinutes?: number;
}): Promise<void> {
  const expiresMinutes = input.expiresMinutes ?? 10;
  const actionLabel = input.purpose === "login" ? "登录验证" : "邮箱绑定验证";
  const safeCode = escapeHtml(input.code);
  const message: EmailPayload = {
    to: input.to,
    subject: `【爱之家】${actionLabel}验证码：${input.code}`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #182325;">
        <h2 style="margin: 0 0 12px; color: #123d35; font-size: 20px;">爱之家 · ${actionLabel}</h2>
        <p style="font-size: 15px; line-height: 1.6; margin: 0 0 18px;">
          你正在进行${actionLabel}，请在页面中输入以下 6 位验证码：
        </p>
        <div style="background: #e6f3ee; border: 1px solid #c6e0d7; border-radius: 12px; padding: 18px; text-align: center; margin: 0 0 18px;">
          <span style="font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 30px; font-weight: 700; letter-spacing: 8px; color: #123d35;">
            ${safeCode}
          </span>
        </div>
        <p style="font-size: 13.5px; color: #526365; line-height: 1.6; margin: 0;">
          验证码 ${expiresMinutes} 分钟内有效且仅限单次使用。如果这不是你的操作，请忽略此邮件。
        </p>
      </div>
    `,
    text: `爱之家 · ${actionLabel}\n\n验证码：${input.code}\n\n有效期 ${expiresMinutes} 分钟且仅限单次使用。如非本人操作请忽略。`,
  };
  await deliverEmail(message, "验证邮件");
}
