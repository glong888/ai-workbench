import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { closeWorkspaceDb } from "@/db/client";
import {
  createUserByAdmin,
  deleteUserByAdmin,
  generateReadablePassword,
  listAdminUsers,
  revokeUserSessions,
  setLogin,
  setUserDisabled,
} from "@/db/identity";
import { isSiteAdmin, readAllUsersTodayAiCalls } from "@/db/site-ai";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";
import { backupRoot, dataRoot } from "@/lib/paths";
import { assertSameOrigin, formatClientError, SameOriginError } from "@/lib/validation";
import { workspaceId } from "@/lib/workspace";

const createSchema = z.strictObject({
  action: z.literal("create"),
  username: z.string().trim().min(3).max(40),
  teamAlias: z.string().trim().max(32).optional().default(""),
  password: z.string().max(MAX_PASSWORD_LENGTH).optional(),
  autoGeneratePassword: z.boolean().optional().default(false),
});

const resetSchema = z.strictObject({
  action: z.literal("reset_password"),
  username: z.string().trim().min(3).max(40),
  password: z.string().max(MAX_PASSWORD_LENGTH).optional(),
  autoGeneratePassword: z.boolean().optional().default(false),
});

const toggleDisableSchema = z.strictObject({
  action: z.literal("toggle_disable"),
  userId: z.coerce.number().int().positive(),
  disabled: z.boolean(),
});

const revokeSessionsSchema = z.strictObject({
  action: z.literal("revoke_sessions"),
  userId: z.coerce.number().int().positive(),
});

const deleteSchema = z.strictObject({
  action: z.literal("delete"),
  userId: z.coerce.number().int().positive(),
  confirmUsername: z.string().trim().min(1).max(40),
});

const actionSchema = z.discriminatedUnion("action", [
  createSchema,
  resetSchema,
  toggleDisableSchema,
  revokeSessionsSchema,
  deleteSchema,
]);

function buildUsersPayload(currentAdminId: number) {
  const aiCalls = readAllUsersTodayAiCalls();
  const users = listAdminUsers().map((u) => ({
    ...u,
    isAdmin: isSiteAdmin(u.id),
    isSelf: u.id === currentAdminId,
    aiCallsToday: aiCalls[u.id] ?? 0,
  }));
  return { users };
}

export const GET = withWorkspace((request) => {
  if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const adminId = workspaceId();
  if (!isSiteAdmin(adminId)) return NextResponse.json({ error: "仅站长可访问成员管理" }, { status: 403 });
  return NextResponse.json(buildUsersPayload(adminId));
});

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const adminId = workspaceId();
    if (!isSiteAdmin(adminId)) return NextResponse.json({ error: "仅站长可执行成员管理操作" }, { status: 403 });

    const parsed = actionSchema.parse(await readAuthBody(request, 16 * 1024));

    if (parsed.action === "create") {
      const password = parsed.autoGeneratePassword || !parsed.password?.trim()
        ? generateReadablePassword(12)
        : parsed.password;
      if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
        return NextResponse.json({ error: `密码须为 ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} 个字符` }, { status: 400 });
      }
      const created = await createUserByAdmin({
        username: parsed.username,
        password,
        teamAlias: parsed.teamAlias || undefined,
      });
      return NextResponse.json({
        ...buildUsersPayload(adminId),
        provisioned: {
          userId: created.id,
          username: created.username,
          password,
        },
      });
    }

    if (parsed.action === "reset_password") {
      const password = parsed.autoGeneratePassword || !parsed.password?.trim()
        ? generateReadablePassword(12)
        : parsed.password;
      if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
        return NextResponse.json({ error: `密码须为 ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} 个字符` }, { status: 400 });
      }
      const id = await setLogin(parsed.username, password, true);
      return NextResponse.json({
        ...buildUsersPayload(adminId),
        provisioned: {
          userId: id,
          username: parsed.username.toLowerCase(),
          password,
        },
      });
    }

    if (parsed.action === "toggle_disable") {
      if (parsed.disabled && (parsed.userId === adminId || isSiteAdmin(parsed.userId))) {
        return NextResponse.json({ error: "不能停用站长账号" }, { status: 400 });
      }
      setUserDisabled(parsed.userId, parsed.disabled);
      return NextResponse.json(buildUsersPayload(adminId));
    }

    if (parsed.action === "revoke_sessions") {
      if (parsed.userId === adminId) {
        return NextResponse.json({ error: "请直接使用右上角「切换账号」退出本人会话" }, { status: 400 });
      }
      const revoked = revokeUserSessions(parsed.userId);
      return NextResponse.json({ ...buildUsersPayload(adminId), revokedSessions: revoked });
    }

    if (parsed.userId === adminId || isSiteAdmin(parsed.userId)) {
      return NextResponse.json({ error: "不能删除站长账号" }, { status: 400 });
    }
    deleteUserByAdmin(parsed.userId, parsed.confirmUsername);
    closeWorkspaceDb(parsed.userId);
    const workspaceDir = join(dataRoot(), "workspaces", String(parsed.userId));
    if (existsSync(workspaceDir)) {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
    const workspaceBackupDir = join(backupRoot(), "workspaces", String(parsed.userId));
    if (existsSync(workspaceBackupDir)) {
      rmSync(workspaceBackupDir, { recursive: true, force: true });
    }
    return NextResponse.json(buildUsersPayload(adminId));
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    return NextResponse.json({ error: formatClientError(error, "操作失败，请检查输入参数") }, { status: 400 });
  }
});
