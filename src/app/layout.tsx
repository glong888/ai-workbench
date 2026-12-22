import type { Metadata } from "next";
import { currentUser } from "@/lib/auth";
import { inWorkspace } from "@/lib/workspace";
import { getSettings } from "@/db/repositories";
import { resolveAppliedTheme, type AppliedThemeId } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: "爱之家 · AI 工作台",
  description: "爱之家 — AI 账户额度、账单订阅、选型发现与团队空间",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // 主题按账号保存在各自 workspace 的 settings 中，服务端渲染时直接写到
  // <html data-theme>，避免首屏闪烁。未登录或读取失败一律回退经典；
  // 经典不输出 data-theme 属性，页面与改版前完全一致。
  // 这里只把主题名写进 HTML，不输出任何用户数据。
  let theme: AppliedThemeId = "classic";
  try {
    const user = await currentUser();
    theme = user ? resolveAppliedTheme(inWorkspace(user.id, () => getSettings().theme)) : "classic";
  } catch {
    theme = "classic";
  }
  return (
    <html lang="zh-CN" data-theme={theme === "classic" ? undefined : theme}>
      <body>{children}</body>
    </html>
  );
}
