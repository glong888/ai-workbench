import { NextResponse } from "next/server";
import { getLoginAccountSummary, sessionUser, updateMemberProfile } from "@/db/identity";
import { requestToken, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { assertSameOrigin, formatClientError, SameOriginError } from "@/lib/validation";
import { getDb } from "@/db/client";
import { z } from "zod";

const profileSchema = z.object({
  teamAlias: z.string().optional(),
  notificationEmail: z.string().trim().optional(),
  hideTeamSpend: z.boolean().optional(),
}).refine(({ teamAlias, notificationEmail, hideTeamSpend }) =>
  teamAlias !== undefined || notificationEmail !== undefined || hideTeamSpend !== undefined,
);
const emailSchema = z.email().max(254);

export const GET = withWorkspace((request) => {
  const user = sessionUser(requestToken(request));
  if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const summary = getLoginAccountSummary(user.id);
  const totals = getDb().prepare(`SELECT
    (SELECT COUNT(*) FROM accounts WHERE archived_at IS NULL) AS accounts,
    (SELECT COUNT(*) FROM subscriptions WHERE archived_at IS NULL) AS subscriptions`).get()!;
  return NextResponse.json({
    profile: {
      userId: user.id,
      username: user.username,
      teamAlias: user.teamAlias,
      avatarData: summary?.avatarData ?? null,
      notificationEmail: summary?.notificationEmail ?? "",
      emailVerifiedAt: summary?.emailVerifiedAt ?? null,
      hideTeamSpend: summary?.hideTeamSpend ?? false,
    },
    workspace: {
      accounts: Number(totals.accounts),
      subscriptions: Number(totals.subscriptions),
    },
  });
});

export const PATCH = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    const profile = profileSchema.parse(await readAuthBody(request, 4096));
    const user = sessionUser(requestToken(request));
    if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    if (profile.notificationEmail && !emailSchema.safeParse(profile.notificationEmail).success) {
      return NextResponse.json({ error: "请输入有效的收件邮箱" }, { status: 400 });
    }
    const { teamAlias, notificationEmail, emailVerifiedAt, hideTeamSpend } = updateMemberProfile(user.id, profile);
    return NextResponse.json({
      profile: {
        username: user.username,
        teamAlias,
        ...(profile.notificationEmail !== undefined && { notificationEmail, emailVerifiedAt }),
        ...(profile.hideTeamSpend !== undefined && { hideTeamSpend }),
      },
    });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    return NextResponse.json({ error: formatClientError(error, "请检查个人设置格式") }, { status: 400 });
  }
});
