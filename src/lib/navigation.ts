export interface WorkspaceView {
  label: string;
  href: string;
  adminOnly?: boolean;
  connector?: string;
}

export const PROJECT_GITHUB_REPO = "glong888/ai-workbench";
export const PROJECT_GITHUB_URL = `https://github.com/${PROJECT_GITHUB_REPO}`;
export const PROJECT_GITHUB_ISSUES_URL = `${PROJECT_GITHUB_URL}/issues`;
export const PROJECT_GITHUB_PULLS_URL = `${PROJECT_GITHUB_URL}/pulls`;

export const workspaces = {
  home: { label: "总览", href: "/", views: [] as readonly WorkspaceView[] },
  ai: {
    label: "账户与用量",
    href: "/ai",
    views: [
      { label: "账户额度", href: "/ai" },
      { label: "Gemini 额度", href: "/ai/quota" },
      { label: "Codex 额度", href: "/ai/codex-connector" },
      { label: "用量分析", href: "/ai/usage" },
      { label: "WorkBuddy 本机同步", href: "/ai/workbuddy-connector", connector: "WorkBuddy" },
      { label: "DeepSeek 本机同步", href: "/ai/dsh-connector", connector: "DeepSeek" },
      { label: "Pi Agent 本机同步", href: "/ai/pi-connector", connector: "Pi Agent" },
    ] as readonly WorkspaceView[],
  },
  finance: { label: "订阅与账单", href: "/finance", views: [] as readonly WorkspaceView[] },
  discover: {
    label: "AI 发现",
    href: "/discover",
    views: [
      { label: "发现首页", href: "/discover" },
      { label: "新模型上线", href: "/discover/rankings?tab=releases" },
      { label: "AI 排行榜", href: "/discover/rankings" },
      { label: "模型实测", href: "/discover/modeldial" },
      { label: "订阅比价", href: "/discover/rankings?tab=pricing" },
      { label: "AI 早报", href: "/discover/news" },
      { label: "Skill 仓库", href: "/discover/skills" },
    ] as readonly WorkspaceView[],
  },
  team: {
    label: "团队空间",
    href: "/resources",
    views: [
      { label: "资料与动态", href: "/resources" },
      { label: "团队排行", href: "/team" },
      { label: "模型调用榜", href: "/team/models" },
    ] as readonly WorkspaceView[],
  },
  settings: {
    label: "设置",
    href: "/settings",
    views: [
      { label: "资料与安全", href: "/settings" },
      { label: "同步与备份", href: "/settings/system" },
      { label: "管理后台", href: "/settings/admin", adminOnly: true },
    ] as readonly WorkspaceView[],
  },
} as const;

export type Workspace = keyof typeof workspaces;
export const primaryWorkspaces = ["home", "ai", "finance", "discover", "team"] as const;

export function activeWorkspace(pathname: string): Workspace | undefined {
  if (pathname === "/") return "home";
  switch (pathname.split("/")[1]) {
    case "ai": return "ai";
    case "finance": case "subscriptions": return "finance";
    case "discover": return "discover";
    case "resources": case "information": case "team": case "share": return "team";
    case "settings": return "settings";
  }
}

export function workbenchTitle(destination: string): string {
  const { pathname, searchParams } = new URL(workbenchDestination(destination), "https://workbench.invalid");
  const key = activeWorkspace(pathname);
  if (!key) return "爱之家 · AI 工作台";
  const area = workspaces[key];
  const tab = searchParams.get("tab");
  const active = tab && area.views.find(view => view.href === `${pathname}?tab=${tab}`);
  const label = (active || area.views.find(view => view.href === pathname))?.label ?? area.label;
  return `${label} · 爱之家`;
}

const destinations = new Set<string>(["/subscriptions", "/information", "/team/quota"]);
for (const area of Object.values(workspaces)) {
  destinations.add(area.href);
  for (const view of area.views) destinations.add(view.href.split("?")[0]);
}

export function workbenchDestination(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048 || !value.startsWith("/") || value.startsWith("//")) return "/";
  try {
    const url = new URL(value, "https://workbench.invalid");
    if (url.origin !== "https://workbench.invalid" || !destinations.has(url.pathname)) return "/";
    url.searchParams.delete("_rsc");
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}

export function loginPath(destination: string) {
  const path = workbenchDestination(destination);
  return path === "/" ? "/login" : `/login?returnTo=${encodeURIComponent(path)}`;
}
