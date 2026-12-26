import { headers } from "next/headers";
import { loginPath, workbenchTitle } from "@/lib/navigation";
import { redirect } from "next/navigation";
import { isSiteAdmin } from "@/db/site-ai";
import { currentUser } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";

export async function generateMetadata() {
  const destination = (await headers()).get("x-aiw-destination") ?? "/";
  return { title: workbenchTitle(destination) };
}

export default async function WorkbenchLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  if (!user) redirect(loginPath((await headers()).get("x-aiw-destination") ?? "/"));
  return (
    <AppShell username={user.username} teamAlias={user.teamAlias} userId={user.id} isAdmin={isSiteAdmin(user.id)}>
      {children}
    </AppShell>
  );
}
