import { NextResponse } from "next/server";
import { todayInTimezone } from "@/lib/time";
import { withWorkspace } from "@/lib/auth";
import { getAccount, recentUsageDays } from "@/db/repositories";

export const GET = withWorkspace(async (_request, { params }: { params: Promise<{ id: string }> }) => {
  const accountId = Number((await params).id);
  const account = getAccount(accountId);
  if (!account) return NextResponse.json({ error: "账户不存在" }, { status: 404 });
  // GLM quota windows are snapshots, not daily spend data; older rows had mislabelled windows.
  if (account.adapter === "glmcoding") return NextResponse.json({ usage: [] });
  return NextResponse.json({ today: todayInTimezone(), usage: recentUsageDays(accountId, 7).reverse() });
});
