import { workbenchDestination } from "@/lib/navigation";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { LoginForm } from "@/components/LoginForm";
import { ToastProvider } from "@/components/ToastProvider";
import { WorkbenchBrand } from "@/components/WorkbenchBrand";
import { isEmailDeliveryConfigured } from "@/lib/email";
import { librarySharePath } from "@/lib/library";
import { isCalendarDate } from "@/lib/validation";

export const metadata = { title: "登录 · 爱之家" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ updated?: string; returnTo?: string | string[]; entry?: string | string[]; quote?: string | string[] }> }) {
  const { updated, entry, quote, returnTo } = await searchParams;
  const awardDate = typeof quote === "string" && isCalendarDate(quote) ? quote : null;
  const share = librarySharePath(entry);
  const destination = awardDate ? `/team?quote=${awardDate}` : share ?? workbenchDestination(returnTo);
  if (await currentUser()) redirect(destination);
  const emailVerificationAvailable = isEmailDeliveryConfigured();
  return <main className="login-page">
    <div className="login-card">
      <div className="login-identity">
        <WorkbenchBrand />
        <div className="login-copy">
          <strong>AI Workbench</strong>
          <p>跟踪模型用量，管理额度与订阅。</p>
        </div>
        <svg className="login-art" viewBox="0 0 400 360" preserveAspectRatio="none" fill="none" aria-hidden="true">
          {Array.from({ length: 38 }, (_, i) => (
            <path key={i} d={`M-20 ${140 + i * 5} C105 ${380 - i * 7} 200 ${-90 + i * 12} 430 ${130 + i * 3}`}
              stroke="#c4f2ff" strokeOpacity={0.85 - i / 64} />
          ))}
        </svg>
      </div>
      <div className="login-content">
        <h1>登录工作台</h1>
        <p>{awardDate ? `使用获奖账号登录，即可编辑 ${awardDate} 的冠军名言。`
          : share ? "使用自己的工作台账号登录后，即可查看团队分享。" : "查看你的 AI 用量、额度和账单。"}</p>
        {updated === "1" && <div className="notice" role="status">登录信息已更新，请重新登录。</div>}
        <ToastProvider>
          <LoginForm destination={destination} emailVerificationAvailable={emailVerificationAvailable} />
        </ToastProvider>
        <p className="login-invite">首次使用？请联系管理员开通账户。</p>
      </div>
    </div>
  </main>;
}
