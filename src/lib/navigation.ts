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
      { label: "用量分析", href: "/ai/usage" },
      { label: "Codex 本机同步", href: "/ai/codex-connector", connector: "Codex" },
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
      { label: "AI 选型与直达", href: "/discover" },
      { label: "AI 榜单与比价", href: "/discover/rankings" },
      { label: "AI 早报与渠道", href: "/discover/news" },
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
