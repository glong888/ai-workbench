import { NextResponse } from "next/server";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { archiveSubscription, deleteSubscriptionPermanently, restoreSubscription, updateSubscription } from "@/db/repositories";
import { assertSameOrigin, formatClientError, SameOriginError, subscriptionPatchSchema } from "@/lib/validation";

export const PATCH = withWorkspace(async (request, { params }: { params: Promise<{ id: string }> }) => {
  try {
    assertSameOrigin(request);
    const body = await readAuthBody(request, 16_384);
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const id = Number((await params).id);
    const action = body && typeof body === "object" && "action" in body ? body.action : null;
    if (action === "restore" || action === "undo_archive") {
      const restored = restoreSubscription(id, action === "undo_archive");
      return restored ? NextResponse.json({ subscription: restored }) : NextResponse.json({ error: "已归档订阅不存在" }, { status: 404 });
    }
    const input = subscriptionPatchSchema.parse(body);
    const subscription = updateSubscription(id, input);
    return subscription ? NextResponse.json({ subscription }) : NextResponse.json({ error: "订阅不存在" }, { status: 404 });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    return NextResponse.json({ error: formatClientError(error, "请检查订阅更新参数") }, { status: 400 });
  }
});

export const DELETE = withWorkspace(async (request, { params }: { params: Promise<{ id: string }> }) => {
  try {
    assertSameOrigin(request);
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const id = Number((await params).id);
    if (new URL(request.url).searchParams.get("permanent") === "1") {
      const deleted = deleteSubscriptionPermanently(id);
      return deleted ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "仅可彻底删除已归档的订阅" }, { status: 404 });
    }
    archiveSubscription(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    return NextResponse.json({ error: formatClientError(error, "归档失败") }, { status: 400 });
  }
});
