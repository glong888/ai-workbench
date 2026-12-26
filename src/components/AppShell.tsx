"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { notifySessionChange, sessionChangeKey, workspaceHeaders } from "@/lib/workspace-client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AdminProvider } from "@/components/AdminContext";
import { CommandPalette } from "@/components/CommandPalette";
import { AmountsPrivacyProvider, useAmountsHiddenControl } from "@/components/HomePrivacy";
import { AntigravityCursorMount } from "@/components/AntigravityCursor";
import { FeedbackModal } from "@/components/FeedbackModal";
import { ReleaseNotice } from "@/components/ReleaseNotice";
import { ToastProvider } from "@/components/ToastProvider";
import { WallpaperProvider } from "@/components/WallpaperProvider";
import { SelectionMarker } from "@/components/WorkbenchMotion";
import { WorkbenchBrand } from "@/components/WorkbenchBrand";
import { activeWorkspace, primaryWorkspaces, PROJECT_GITHUB_ISSUES_URL, PROJECT_GITHUB_PULLS_URL, PROJECT_GITHUB_REPO, PROJECT_GITHUB_URL, workspaces } from "@/lib/navigation";
import { ChartNoAxesCombined, Trophy, Blocks, Bot, Compass, ExternalLink, Eye, EyeOff, LayoutDashboard, LogOut, MessageSquarePlus, MoreHorizontal, Search, Settings2, Shield, UsersRound, Wallet } from "lucide-react";
import paletteStyles from "@/components/CommandPalette.module.css";

const icons = { home: LayoutDashboard, ai: Bot, finance: Wallet, discover: Compass, team: UsersRound };
const mobileLabels = { home: "总览", ai: "账户", finance: "账单", discover: "发现", team: "团队" };

const shortcuts = [
  { label: "用量分析", href: "/ai/usage", Icon: ChartNoAxesCombined },
  { label: "模型调用榜", href: "/team/models", Icon: Trophy },
  { label: "Skill 仓库", href: "/discover/skills", Icon: Blocks },
];

function MainNavigation({ pathname, mobile = false }: { pathname: string; mobile?: boolean }) {
  const active = activeWorkspace(pathname);
  return <nav className={mobile ? "mobile-nav" : "nav"} aria-label="主导航">
    <SelectionMarker selection={pathname} />
    {primaryWorkspaces.map((key) => {
      const { href, label } = workspaces[key];
      const Icon = icons[key];
      return <Link key={key} href={href} title={label} className={mobile ? "mobile-nav-link" : "nav-link"}
        aria-current={active === key && (mobile || !shortcuts.some((item) => item.href === pathname)) ? (href === pathname ? "page" : "location") : undefined}>
        <Icon size={20} aria-hidden="true" /><span>{mobile ? mobileLabels[key] : label}</span>
      </Link>;
    })}
  </nav>;
}

function GitHubMark({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.11.78-.25.78-.55 0-.27-.01-1.17-.02-2.13-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a10.9 10.9 0 0 1 5.76 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.58.24 2.75.12 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.67.79.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

// Rendered inside AmountsPrivacyProvider so the eye button shares state with
// the home eye, the command palette and the settings switch.
function SessionPrivacyButtons({ onOpenPalette }: { onOpenPalette: () => void }) {
  const { hidden, toggle } = useAmountsHiddenControl();
  return <>
    <button
      type="button"
      className={`button small shell-palette-btn ${paletteStyles.sessionBtn}`}
      data-ag-magnetic="0.14"
      onClick={onOpenPalette}
      aria-haspopup="dialog"
      title="打开指令面板（Ctrl/⌘+K）"
      aria-label="打开指令面板"
    >
      <Search size={18} aria-hidden="true" />
      <span>指令<kbd>⌘K</kbd></span>
    </button>
    <button
      type="button"
      className={`button small shell-amounts-btn ${paletteStyles.sessionBtn}`}
      data-ag-magnetic="0.14"
      onClick={toggle}
      aria-pressed={hidden}
      title={hidden ? "显示金额" : "隐藏金额"}
      aria-label={hidden ? "显示金额" : "隐藏金额"}
    >
      {hidden ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      <span>{hidden ? "显示金额" : "隐藏金额"}</span>
    </button>
  </>;
}

export function AppShell({ children, username, teamAlias, userId, isAdmin = false }: { children?: React.ReactNode; username: string; teamAlias: string; userId: number; isAdmin?: boolean }) {
  const pathname = usePathname();
  const active = activeWorkspace(pathname);
  const [signingOut, setSigningOut] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [lastPathname, setLastPathname] = useState(pathname);
  const moreWrapRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const moreMenuId = `shell-more-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  if (pathname !== lastPathname) {
    setLastPathname(pathname);
    if (moreOpen) setMoreOpen(false);
  }

  useEffect(() => {
    function onSessionChange(event: StorageEvent) {
      if (event.key === sessionChangeKey) window.location.replace("/login");
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("storage", onSessionChange);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("storage", onSessionChange);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  // Global Ctrl/⌘+K toggles the command palette, including while typing in a
  // field (matching the prototype); preventDefault keeps browsers from
  // treating it as their own search shortcut.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (document.querySelector("dialog[open]:not([data-command-palette])")) return;
        setMoreOpen(false);
        setPaletteOpen((value) => !value);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!moreOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!moreWrapRef.current?.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        if (document.querySelector("dialog[open]")) return;
        setMoreOpen(false);
        moreButtonRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  async function handleLogout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (signingOut) return;
    setSigningOut(true);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin", headers: workspaceHeaders() });
      if (response.ok) {
        notifySessionChange();
        window.location.replace("/login");
        return;
      }
    } catch {
      // Fall through to re-enable the button so the user can retry.
    }
    setSigningOut(false);
  }

  return (
    <ToastProvider position="top-right">
      <AdminProvider isAdmin={isAdmin}>
       <AmountsPrivacyProvider workspaceId={userId}>
       <WallpaperProvider userId={userId}>
        <AntigravityCursorMount />
        <div className="app-shell" data-workspace-id={userId}>
          <a className="skip-link" href="#workspace-content">跳到主要内容</a>
          <header className="shell-header">
            <div className="shell-inner">
              <Link className="brand-link" href="/" data-ag-magnetic="0.16"><WorkbenchBrand /></Link>
              <div className="shell-sections">
                <p>工作空间</p>
                <MainNavigation pathname={pathname} />
                <p>快捷访问</p>
                <nav className="nav" aria-label="快捷访问">
                  <SelectionMarker selection={pathname} />
                  {shortcuts.map(({ label, href, Icon }) => (
                    <Link key={href} href={href} className="nav-link" title={label} aria-current={pathname === href ? "page" : undefined}>
                      <Icon size={20} aria-hidden="true" /><span>{label}</span>
                    </Link>
                  ))}
                </nav>
              </div>
              <div className="shell-session">
                <SessionPrivacyButtons onOpenPalette={() => setPaletteOpen(true)} />
                <a
                  href={PROJECT_GITHUB_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="button small shell-github-btn"
                  data-ag-magnetic="0.14"
                  title={`GitHub 源码仓库（${PROJECT_GITHUB_REPO}）· 欢迎一起维护与提交 PR`}
                  aria-label={`GitHub 源码仓库 ${PROJECT_GITHUB_REPO}`}
                >
                  <GitHubMark size={18} />
                  <span>GitHub</span>
                </a>
                <button
                  type="button"
                  className="button small shell-feedback-btn"
                  data-ag-magnetic="0.14"
                  onClick={() => setFeedbackOpen(true)}
                  title="反馈体验问题或功能建议"
                  aria-label="意见反馈"
                >
                  <MessageSquarePlus size={18} aria-hidden="true" />
                  <span>反馈</span>
                </button>
                {isAdmin && (
                  <Link
                    href="/settings/admin"
                    className="button small shell-admin-btn"
                    title="站长管理后台：成员分配、用户反馈、邀请链接与站点 AI 配置"
                    aria-label="站长管理后台"
                    aria-current={pathname === "/settings/admin" ? "page" : undefined}
                  >
                    <Shield size={18} aria-hidden="true" />
                    <span>管理</span>
                  </Link>
                )}
                <Link href="/settings" className="shell-profile" title={`个人设置 · @${username}`} aria-label={`个人设置，${teamAlias || username}`} aria-current={active === "settings" && pathname !== "/settings/admin" ? "location" : undefined}>
                  <span className="shell-avatar" aria-hidden="true">{Array.from(teamAlias || username)[0]?.toUpperCase()}</span>
                  <span className="shell-identity"><strong>{teamAlias || username}</strong><small>{isAdmin ? "站长 · 设置" : "个人设置"}</small></span><Settings2 size={17} aria-hidden="true" />
                </Link>
                <form action="/api/auth/logout" method="post" onSubmit={handleLogout}><button className="button shell-switch" type="submit" disabled={signingOut} title="退出当前账号并切换登录用户" aria-label="退出并切换账号"><LogOut size={16} /><span>{signingOut ? "正在退出…" : "切换账号"}</span></button></form>
                <div className="shell-more-wrap" ref={moreWrapRef}>
                  <button
                    ref={moreButtonRef}
                    type="button"
                    className="button small shell-more-btn"
                    aria-label="更多操作"
                    title={isAdmin ? "更多操作（指令面板、管理后台、反馈与 GitHub）" : "更多操作（指令面板、反馈与 GitHub）"}
                    aria-haspopup="menu"
                    aria-expanded={moreOpen}
                    aria-controls={moreMenuId}
                    aria-current={isAdmin && pathname === "/settings/admin" ? "location" : undefined}
                    onClick={() => setMoreOpen((open) => !open)}
                  >
                    <MoreHorizontal size={18} aria-hidden="true" />
                    <span>更多</span>
                  </button>
                  {moreOpen && (
                    <div id={moreMenuId} className="shell-more-menu" role="menu" aria-label="更多操作">
                      <button
                        type="button"
                        role="menuitem"
                        className="shell-more-item"
                        onClick={() => {
                          setMoreOpen(false);
                          setPaletteOpen(true);
                        }}
                      >
                        <Search size={17} aria-hidden="true" />
                        <span>指令面板</span>
                      </button>
                      {isAdmin && (
                        <Link
                          href="/settings/admin"
                          role="menuitem"
                          className="shell-more-item"
                          aria-current={pathname === "/settings/admin" ? "page" : undefined}
                          onClick={() => setMoreOpen(false)}
                        >
                          <Shield size={17} aria-hidden="true" />
                          <span>站长管理后台</span>
                        </Link>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        className="shell-more-item"
                        onClick={() => {
                          setMoreOpen(false);
                          setFeedbackOpen(true);
                        }}
                      >
                        <MessageSquarePlus size={17} aria-hidden="true" />
                        <span>意见反馈</span>
                      </button>
                      <a
                        href={PROJECT_GITHUB_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        role="menuitem"
                        className="shell-more-item"
                        onClick={() => setMoreOpen(false)}
                      >
                        <GitHubMark size={17} />
                        <span>GitHub 仓库</span>
                        <ExternalLink size={13} className="shell-more-ext" aria-hidden="true" />
                      </a>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </header>
          <MainNavigation pathname={pathname} mobile />
          <main className="main" id="workspace-content" tabIndex={-1}>{children}</main>
          <footer className="shell-footer">
            <div className="shell-footer-inner">
              <div className="shell-footer-note">
                <strong>爱之家</strong>
                <span>团队开源共建 · 欢迎一起维护源码、提 Issue 或提交 PR</span>
              </div>
              <div className="shell-footer-links">
                <ReleaseNotice />
                <a
                  href={PROJECT_GITHUB_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shell-footer-repo"
                >
                  <GitHubMark size={14} />
                  <span>{PROJECT_GITHUB_REPO}</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
                <a
                  href={PROJECT_GITHUB_ISSUES_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shell-footer-link"
                >
                  提 Issue
                </a>
                <a
                  href={PROJECT_GITHUB_PULLS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shell-footer-link"
                >
                  提交 PR
                </a>
              </div>
            </div>
          </footer>
          {feedbackOpen && <FeedbackModal pathname={pathname} onClose={() => setFeedbackOpen(false)} />}
          <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
        </div>
       </WallpaperProvider>
       </AmountsPrivacyProvider>
      </AdminProvider>
    </ToastProvider>
  );
}
