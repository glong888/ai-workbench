"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { SiteModelBoard } from "@/components/SiteModelBoard";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";

export default function TeamModelsPage() {
  return (
    <div style={{ display: "grid", gap: 20, minWidth: 0 }}>
      <WorkspaceHeader area="team">
        <Link className="button small" href="/discover/rankings">
          AI 能力榜与比价 <ArrowUpRight size={14} aria-hidden="true" />
        </Link>
      </WorkspaceHeader>
      <SiteModelBoard />
    </div>
  );
}
