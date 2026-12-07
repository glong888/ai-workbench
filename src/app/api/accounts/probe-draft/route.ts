import { NextResponse } from "next/server";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { sanitizeAdapterError } from "@/lib/adapters/newapi";
import { getAdapter } from "@/lib/adapters/registry";
import { isSub2ApiKey } from "@/lib/sub2api";
import type { Account } from "@/lib/types";
import {
  accountSchema,
  adapterSupportsBaseUrl,
  assertSameOrigin,
  formatClientError,
  safeUrl,
  SameOriginError,
  sub2apiBaseUrl,
} from "@/lib/validation";

const probeDraftSchema = accountSchema.extend({
  name: accountSchema.shape.name.optional().default("连接测试"),
  kind: accountSchema.shape.kind.default("relay"),
});

function buildTroubleshootingHint(adapter: Account["adapter"], secret: string, rawMessage: string): string {
  const looksLikeModelKey = /^sk-/i.test(secret.trim());
  const isAuthErr = /401|403|认证|无效|未授权|token|key/i.test(rawMessage);
  if ((adapter === "newapi" || adapter === "oneapi") && looksLikeModelKey) {
    return `${rawMessage}（提示：你填写了 sk- 模型 Key，但 New API / One API 查余额需要「系统访问令牌 / Access Token」，请在站点「个人设置 → 安全设置」中生成；若站点是 Sub2API 请切换适配器为 Sub2API）`;
  }
  if ((adapter === "newapi" || adapter === "oneapi") && isAuthErr) {
    return `${rawMessage}（请确认填的是「系统访问令牌 Access Token」而非模型调用 Key，且站点地址不含 /v1 后缀）`;
  }
  if (adapter === "sub2api" && isAuthErr) {
    return `${rawMessage}（请确认该 Sub2API 模型 Key 未被停用，且站点支持 /v1/usage 查询）`;
  }
  if (adapter === "glmcoding" && isAuthErr) {
    return `${rawMessage}（请确认该 Key 来自智谱开放平台 open.bigmodel.cn 且已开通 GLM Coding Plan）`;
  }
  if (adapter === "deepseek" && isAuthErr) {
    return `${rawMessage}（请确认该 Key 来自 DeepSeek 官方平台 platform.deepseek.com 且未被撤销）`;
  }
  return rawMessage;
}

export const POST = withWorkspace(async (request) => {
  let secret: string | undefined;
  let adapter: Account["adapter"] = "newapi";
  try {
    assertSameOrigin(request);
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const body = probeDraftSchema.parse(await readAuthBody(request, 16_384));
    adapter = body.adapter;

    if (body.adapter === "manual") {
      return NextResponse.json({ error: "手动账户不需要连接测试，直接保存即可" }, { status: 400 });
    }
    if (body.adapter === "codex") {
      return NextResponse.json({ error: "Codex 额度需通过本机同步脚本上传，请前往「Codex 本机同步」页面配置" }, { status: 400 });
    }
    if (!body.credential || body.credential.length < 4) {
      return NextResponse.json({ error: "请先填写有效的访问凭据或 API Key 再测试连接" }, { status: 400 });
    }
    secret = body.credential.trim();

    const isSub2Api = body.adapter === "sub2api";
    if (isSub2Api && !isSub2ApiKey(secret)) {
      return NextResponse.json({ error: "Sub2API 模型 Key 格式无效（通常以 sk- 开头）" }, { status: 400 });
    }

    let baseUrl: string | null = null;
    if (isSub2Api) {
      baseUrl = sub2apiBaseUrl(body.baseUrl);
    } else if (adapterSupportsBaseUrl(body.adapter)) {
      baseUrl = safeUrl(body.baseUrl);
      if (!baseUrl) return NextResponse.json({ error: "请先填写中转站地址（如 https://your-relay.example）" }, { status: 400 });
    }

    const draftAccount: Account = {
      id: 0,
      name: body.name || "连接测试",
      kind: "relay",
      adapter: body.adapter,
      baseUrl,
      currency: body.currency,
      quotaPerUnit: null,
      siteTimezone: body.siteTimezone,
      capabilities: {},
      credentialHint: null,
      credentialKind: isSub2Api ? "model_key" : body.credentialKind,
      lastOkAt: null,
      archivedAt: null,
      createdAt: new Date().toISOString(),
      usage: null,
      sub2apiUsage: null,
      glmCodingUsage: null,
      codexUsage: null,
    };

    const result = await getAdapter(body.adapter).probe(draftAccount, secret);
    if (!result.capabilities.account) {
      const msg = buildTroubleshootingHint(body.adapter, secret, "账户认证失败，请检查凭据是否正确");
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    return NextResponse.json({
      ok: true,
      capabilities: result.capabilities,
      quotaPerUnit: result.quotaPerUnit,
      normalizedBaseUrl: baseUrl,
    });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    const rawMsg = secret
      ? sanitizeAdapterError(error, secret)
      : formatClientError(error, "请检查站点地址与凭据格式");
    const friendly = secret ? buildTroubleshootingHint(adapter, secret, rawMsg) : rawMsg;
    return NextResponse.json({ error: friendly }, { status: 400 });
  }
});
