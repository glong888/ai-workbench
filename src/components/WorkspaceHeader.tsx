"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useIsAdmin } from "@/components/AdminContext";
import { workspaces, type Workspace } from "@/lib/navigation";

export function WorkspaceHeader({ area, children, activeHref }: { area: Workspace; children?: ReactNode; activeHref?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const isAdmin = useIsAdmin();
  const { label, views } = workspaces[area];
  const visibleViews = views.filter((view) => !view.adminOnly || isAdmin);
  const connectors = visibleViews.filter((view) => view.connector);
  const activeConnector = connectors.find((view) => view.href === pathname);
  return (
    <header className="workspace-header">
      <div className="workspace-title">
        <h1>{label}</h1>
        {children && <div className="workspace-actions">{children}</div>}
      </div>
      {visibleViews.length > 0 && (
        <nav className={`workspace-views${connectors.length ? " workspace-views-ai" : ""}${area === "discover" ? " workspace-discover" : ""}`} aria-label={`${label}栏目`}>
          {visibleViews.map((view) => (
            <Link href={view.href} key={view.href} className={view.connector ? "workspace-connector-link" : undefined} aria-current={(activeHref ?? pathname) === view.href ? "page" : undefined}>
              {view.label}
            </Link>
          ))}
          {connectors.length > 0 && (
            <select className="workspace-connector-select" aria-label="本机同步栏目" value={activeConnector?.href ?? ""} onChange={(event) => router.push(event.target.value)}>
              <option value="" disabled>本机同步</option>
              {connectors.map((view) => <option key={view.href} value={view.href}>{view.connector}</option>)}
            </select>
          )}
        </nav>
      )}
    </header>
  );
}
