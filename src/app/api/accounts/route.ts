import { NextResponse } from "next/server";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import {
  accountSchema,
  adapterSupportsBaseUrl,
  assertCodexAccount,
  assertSameOrigin,
  formatClientError,
  safeUrl,
  SameOriginError,
  sub2apiBaseUrl,
} from "@/lib/validation";
import { createAccount, listAccounts, queueSyncRequest } from "@/db/repositories";
import { readCodexConnectors, readDshConnectors, readPiConnectors, readWorkbuddyConnectors } from "@/db/identity";
import { readHomeSharedQuotas } from "@/db/shared-quota";
import { codexConnectorEnabled } from "@/lib/codex-connector";
import { dshConnectorEnabled } from "@/lib/dsh-connector";
import { piConnectorEnabled } from "@/lib/pi-connector";
import { workbuddyConnectorEnabled } from "@/lib/workbuddy-connector";
import { isSub2ApiKey } from "@/lib/sub2api";
import { workspaceId } from "@/lib/workspace";

export const GET = withWorkspace(() => {
  const userId = workspaceId();
  const workbuddyReport = workbuddyConnectorEnabled()
    ? readWorkbuddyConnectors(userId).find(({ mode }) => mode === "local")?.report ?? null
    : null;
  const dshReport = dshConnectorEnabled()
    ? readDshConnectors(userId).find(({ mode }) => mode === "local")?.report ?? null
    : null;
  const piReport = piConnectorEnabled()
    ? readPiConnectors(userId).find(({ mode }) => mode === "local")?.report ?? null
    : null;
  return NextResponse.json({
    accounts: listAccounts(),
    sharedQuotas: readHomeSharedQuotas(userId),
    personalCodex: codexConnectorEnabled()
      ? { report: readCodexConnectors(userId).find(({ mode }) => mode === "local")?.report ?? null }
      : null,
    personalDsh: dshReport ? { report: dshReport } : null,
    personalWorkbuddy: workbuddyReport ? { report: workbuddyReport } : null,
    personalPi: piReport ? { report: piReport } : null,
  });
});

export const POST = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    const body = accountSchema.parse(await readAuthBody(request, 16_384));
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    if (body.adapter === "codex") {
      assertCodexAccount(body);
      return NextResponse.json({ account: createAccount({ name: body.name, kind: "relay", adapter: "codex" }) }, { status: 201 });
    }
    if (body.adapter === "manual") {
      if (body.baseUrl) throw new Error("该适配器不支持自定义站点地址");
      if (body.credential) throw new Error("手动账户不需要访问凭据");
      const account = createAccount({ ...body, baseUrl: null, credential: undefined });
      return NextResponse.json({ account }, { status: 201 });
    }
    if (body.kind !== "relay") throw new Error("自动同步账户仅支持中转站类型");
    if (!body.credential || body.credential.length < 4) throw new Error("自动同步账户需要有效的访问凭据");
    const isSub2Api = body.adapter === "sub2api";
    if (isSub2Api && !isSub2ApiKey(body.credential)) throw new Error("Sub2API 中转站需要有效的模型 API Key");
    let baseUrl: string | null = null;
    if (isSub2Api) {
      baseUrl = sub2apiBaseUrl(body.baseUrl);
    } else if (adapterSupportsBaseUrl(body.adapter)) {
      baseUrl = safeUrl(body.baseUrl);
      if (!baseUrl) throw new Error("自动同步账户需要站点地址和账户凭据");
    } else if (body.baseUrl) {
      throw new Error("该适配器不支持自定义站点地址");
    }
    const account = createAccount({
      ...body,
      baseUrl,
      credentialKind: isSub2Api || body.adapter === "deepseek" ? "model_key" : body.credentialKind,
    });
    queueSyncRequest(account.id);
    return NextResponse.json({ account }, { status: 201 });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    return NextResponse.json({ error: formatClientError(error, "请检查账户名称、适配器与凭据格式") }, { status: 400 });
  }
});
