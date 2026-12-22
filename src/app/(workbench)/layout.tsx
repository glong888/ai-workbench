import { redirect } from "next/navigation";
import { isSiteAdmin } from "@/db/site-ai";
import { currentUser } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";

export default async function WorkbenchLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  if (!user) redirect("/login");
  return (
    <AppShell username={user.username} teamAlias={user.teamAlias} userId={user.id} isAdmin={isSiteAdmin(user.id)}>
      {children}
    </AppShell>
  );
}
