import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { accountChangeImpact, acquireSyncLock, archiveAccount, createAccount, getAccount, queueSyncRequest, releaseSyncLock, updateAccount } from "@/db/repositories";
import {
  accountPatchSchema,
  adapterSupportsBaseUrl,
  assertCodexAccount,
  assertSameOrigin,
  formatClientError,
  safeUrl,
  SameOriginError,
  sub2apiBaseUrl,
} from "@/lib/validation";
import { isSub2ApiKey } from "@/lib/sub2api";

type Context = { params: Promise<{ id: string }> };

export const GET = withWorkspace(async (request, context: Context) => {
  const account = getAccount(Number((await context.params).id));
  if (account && new URL(request.url).searchParams.has("impact")) {
    return NextResponse.json({ impact: accountChangeImpact(account.id) });
  }
  return account ? NextResponse.json({ account }) : NextResponse.json({ error: "账户不存在" }, { status: 404 });
});

export const PATCH = withWorkspace(async (request, context: Context) => {
  try {
    assertSameOrigin(request);
    const body = accountPatchSchema.parse(await readAuthBody(request, 16_384));
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const id = Number((await context.params).id);
    const current = getAccount(id);
    if (!current) return NextResponse.json({ error: "账户不存在" }, { status: 404 });
    const adapter = body.adapter ?? current.adapter;
    const kind = body.kind ?? current.kind;
    if (adapter === "codex" || current.adapter === "codex") {
      if (adapter !== current.adapter) throw new Error("请为不同的数据来源创建新账户");
      assertCodexAccount(body);
      return NextResponse.json({ account: updateAccount(id, { name: body.name }) });
    }
    if (adapter === "manual" && body.credential) throw new Error("手动账户不需要访问凭据");
    if (adapter !== "manual" && kind !== "relay") throw new Error("自动同步账户仅支持中转站类型");
    if (body.credential && body.credential.length < 4) throw new Error("凭据长度无效");
    let resolvedBaseUrl: string | null;
    if (adapter === "sub2api") {
      resolvedBaseUrl = sub2apiBaseUrl(body.baseUrl === undefined ? current.baseUrl : body.baseUrl);
    } else if (adapterSupportsBaseUrl(adapter)) {
      const nextUrl = body.baseUrl === undefined ? current.baseUrl : safeUrl(body.baseUrl);
      if (!nextUrl) throw new Error("请填写站点地址");
      resolvedBaseUrl = nextUrl;
    } else {
      if (body.baseUrl) throw new Error("该适配器不支持自定义站点地址");
      resolvedBaseUrl = null;
    }
    if (adapter === "sub2api" && body.credential && !isSub2ApiKey(body.credential)) throw new Error("Sub2API 模型 Key 格式无效");
    const targetChanged = adapter !== current.adapter || resolvedBaseUrl !== current.baseUrl;
    if (adapter !== "manual" && (targetChanged || !current.credentialHint) && !body.credential) {
      throw new Error("更换适配器或站点时，请输入对应的 API Key");
    }
    if (targetChanged && !body.replaceSource) {
      return NextResponse.json({ error: "更换来源需确认归档旧账户并创建新账户，请刷新后重试" }, { status: 409 });
    }
    const reconfigure = targetChanged || Boolean(body.credential);
    const lockOwner = reconfigure ? randomUUID() : undefined;
    if (reconfigure && !acquireSyncLock(id, 90, lockOwner)) return NextResponse.json({ error: "该账户正在同步，请稍后再保存" }, { status: 409 });
    let account;
    try {
      const credentialKind = adapter === "sub2api" || adapter === "deepseek" ? "model_key" : body.credentialKind;
      if (targetChanged) {
        account = createAccount({
          ...body, name: body.name ?? current.name, kind, adapter, baseUrl: resolvedBaseUrl, credentialKind,
          currency: body.currency ?? current.currency, siteTimezone: body.siteTimezone ?? current.siteTimezone,
        }, { replaceId: id, sync: adapter !== "manual" });
      } else {
        account = updateAccount(id, { ...body, baseUrl: resolvedBaseUrl, credentialKind });
        if (reconfigure && account) queueSyncRequest(id);
      }
    } finally {
      if (reconfigure) releaseSyncLock(id, lockOwner);
    }
    return account ? NextResponse.json({ account }) : NextResponse.json({ error: "账户不存在" }, { status: 404 });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    return NextResponse.json({ error: formatClientError(error, "请检查账户更新参数") }, { status: 400 });
  }
});

export const DELETE = withWorkspace(async (request, context: Context) => {
  try {
    assertSameOrigin(request);
    archiveAccount(Number((await context.params).id));
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    return NextResponse.json({ error: formatClientError(error, "归档失败") }, { status: 400 });
  }
});
