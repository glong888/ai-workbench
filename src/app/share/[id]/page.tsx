import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isSiteAdmin } from "@/db/site-ai";
import { AppShell } from "@/components/AppShell";
import { EntryByline, EntryCopyAction, EntrySource, LibraryEntryContent } from "@/components/LibraryEntryContent";
import { readSharedEntry } from "@/db/library";
import { currentUser } from "@/lib/auth";
import { effectiveSkillDistribution, informationKinds, librarySharePath } from "@/lib/library";
import { CopyLibraryText } from "@/components/CopyLibraryText";
import { inWorkspace } from "@/lib/workspace";

export const metadata = { title: "团队分享 · 爱之家", robots: { index: false, follow: false } };

export default async function SharedEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id.toLowerCase();
  if (!librarySharePath(id)) notFound();
  const user = await currentUser();
  if (!user) redirect(`/login?entry=${id}`);
  const entry = inWorkspace(user.id, () => readSharedEntry(id));
  if (!entry) notFound();
  const information = Object.hasOwn(informationKinds, entry.kind);
  return <AppShell username={user.username} teamAlias={user.teamAlias} userId={user.id} isAdmin={isSiteAdmin(user.id)}>
    <article className="library-reader">
      <Link className="text-link" href={information ? "/resources?kind=updates" : "/resources"}>← 返回团队空间</Link>
      <EntryByline entry={entry} /><h1>{entry.title}</h1>
      {entry.tags && <p className="secondary-text">标签 · {entry.tags}</p>}
      <LibraryEntryContent entry={entry} /><div className="library-actions">
        {entry.kind === "skill" && effectiveSkillDistribution(entry) === "inline" && entry.body.trim() && (
          <a className="button small primary" href={`/api/library/${entry.id}/download`}>下载 ZIP</a>
        )}
        {entry.kind === "skill" && effectiveSkillDistribution(entry) === "cli" && entry.installCmd && (
          <CopyLibraryText text={entry.installCmd} label="复制安装命令" />
        )}
        <EntrySource entry={entry} /><EntryCopyAction entry={entry} />
        {entry.kind === "channel" && <Link className="button small" href={`/resources?channel=${encodeURIComponent(entry.title)}`}>相关案例与指南</Link>}
      </div>
    </article>
  </AppShell>;
}
