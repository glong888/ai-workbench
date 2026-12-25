import { z } from "zod";
import { listWorkspaceUsers, sessionUser } from "@/db/identity";
import {
  addSharedQuotaMember,
  archiveSharedQuotaPool,
  createSharedQuotaPool,
  issueSharedQuotaToken,
  leaveSharedQuotaPool,
  readSharedQuotaPoolsForUser,
  recordManualQuotaSnapshot,
  removeSharedQuotaMember,
  revokeSharedQuotaToken,
  updateSharedQuotaPool,
} from "@/db/shared-quota";
import { checkAuthOrigin, requestToken, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { modelPoolSchema, windowKindSchema } from "@/lib/shared-quota";
import { workspaceId } from "@/lib/workspace";

const positiveInt = z.number().int().positive();

const commandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create_pool"),
    name: z.string().trim().min(1).max(48),
    memberUserIds: z.array(positiveInt).max(32).optional(),
    cnyRate: z.number().finite().min(3).max(15).optional(),
  }),
  z.strictObject({
    action: z.literal("update_pool"),
    poolId: positiveInt,
    name: z.string().trim().min(1).max(48).optional(),
    cnyRate: z.number().finite().min(3).max(15).optional(),
  }),
  z.strictObject({
    action: z.literal("leave_pool"),
    poolId: positiveInt,
  }),
  z.strictObject({
    action: z.literal("archive_pool"),
    poolId: positiveInt,
  }),
  z.strictObject({
    action: z.literal("add_member"),
    poolId: positiveInt,
    userId: positiveInt,
  }),
  z.strictObject({
    action: z.literal("remove_member"),
    poolId: positiveInt,
    userId: positiveInt,
  }),
  z.strictObject({
    action: z.literal("issue_token"),
    poolId: positiveInt,
  }),
  z.strictObject({
    action: z.literal("revoke_token"),
    poolId: positiveInt,
  }),
  z.strictObject({
    action: z.literal("record_manual_quota"),
    poolId: positiveInt,
    modelPool: modelPoolSchema,
    windowKind: windowKindSchema,
    remainingPercent: z.number().finite().min(0).max(100),
    resetAt: z.string().refine((v) => Number.isFinite(Date.parse(v)), "重置时间无效"),
  }),
]);

export const GET = withWorkspace(() => {
  const userId = workspaceId();
  const now = Date.now();
  const workspaceUsers = listWorkspaceUsers().map(({ id, teamAlias }) => ({
    id,
    label: teamAlias || `成员 ${String(id).padStart(2, "0")}`,
  }));
  return Response.json({
    currentUserId: userId,
    now: new Date(now).toISOString(),
    workspaceUsers,
    pools: readSharedQuotaPoolsForUser(userId, now),
  });
});

export const POST = withWorkspace(async (request) => {
  try {
    checkAuthOrigin(request);
  } catch {
    return Response.json({ error: "请在 HTTPS 或本机 SSH 隧道地址操作" }, { status: 403 });
  }

  const parsed = commandSchema.safeParse(await readAuthBody(request, 16_384).catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "共享额度操作参数无效" }, { status: 400 });
  }

  // Recheck session after async body read so a revoked session cannot mutate pool state or issue tokens.
  const user = sessionUser(requestToken(request));
  if (user?.id !== workspaceId()) {
    return Response.json({ error: "请先登录" }, { status: 401 });
  }

  const cmd = parsed.data;
  try {
    switch (cmd.action) {
      case "create_pool": {
        const poolId = createSharedQuotaPool(user.id, {
          name: cmd.name,
          memberUserIds: cmd.memberUserIds,
          cnyRate: cmd.cnyRate,
        });
        return Response.json({ ok: true, poolId }, { status: 201 });
      }
      case "update_pool":
        updateSharedQuotaPool(user.id, cmd.poolId, { name: cmd.name, cnyRate: cmd.cnyRate });
        return Response.json({ ok: true });
      case "leave_pool":
        leaveSharedQuotaPool(user.id, cmd.poolId);
        return Response.json({ ok: true });
      case "archive_pool":
        archiveSharedQuotaPool(user.id, cmd.poolId);
        return Response.json({ ok: true });
      case "add_member":
        addSharedQuotaMember(user.id, cmd.poolId, cmd.userId);
        return Response.json({ ok: true });
      case "remove_member":
        removeSharedQuotaMember(user.id, cmd.poolId, cmd.userId);
        return Response.json({ ok: true });
      case "issue_token":
        return Response.json(issueSharedQuotaToken(user.id, cmd.poolId), { status: 201 });
      case "revoke_token":
        revokeSharedQuotaToken(user.id, cmd.poolId);
        return Response.json({ ok: true });
      case "record_manual_quota": {
        const resetMs = Date.parse(cmd.resetAt);
        const now = Date.now();
        if (resetMs <= now || resetMs > now + 14 * 24 * 60 * 60 * 1000) {
          return Response.json({ error: "请选择未来 14 天内的重置时间（北京时间）" }, { status: 400 });
        }
        recordManualQuotaSnapshot(user.id, cmd.poolId, {
          modelPool: cmd.modelPool,
          windowKind: cmd.windowKind,
          remainingPercent: cmd.remainingPercent,
          resetAt: new Date(resetMs).toISOString(),
        }, now);
        return Response.json({ ok: true });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "操作失败";
    const status = message.includes("无访问权限") || message.includes("管理员") ? 403 : 400;
    return Response.json({ error: message }, { status });
  }
});
