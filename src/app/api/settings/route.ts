import { NextResponse } from "next/server";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { readAuthBody } from "@/lib/auth-body";
import { getSettings, updateSettings } from "@/db/repositories";
import { resourceOrderSchema } from "@/lib/resource-order";
import { assertSameOrigin, formatClientError, SameOriginError } from "@/lib/validation";
import { z } from "zod";

const settingsSchema = z.union([
  z.strictObject({ usdRate: z.number().min(4).max(12) }),
  z.strictObject({ syncIntervalMinutes: z.coerce.number().int().min(1).max(1440) }),
  z.strictObject({ resourceOrder: resourceOrderSchema }),
  // 三种主题都可保存；未知值由 zod 拒绝，读取侧再归一化回退经典。
  z.strictObject({ theme: z.enum(["classic", "black-orange", "liquid-glass"]) }),
]);

export const GET = withWorkspace(() => {
  return NextResponse.json({ settings: { timezone: process.env.AIW_TIMEZONE || "Asia/Shanghai", syncIntervalMinutes: process.env.AIW_SYNC_INTERVAL_MINUTES || "10", ...getSettings() } });
});

export const PATCH = withWorkspace(async (request) => {
  try {
    assertSameOrigin(request);
    const body = settingsSchema.parse(await readAuthBody(request, 16_384));
    if (!isCurrentSession(request)) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const settings = "resourceOrder" in body
      ? updateSettings({ resourceOrder: JSON.stringify(body.resourceOrder) })
      : "theme" in body
        ? updateSettings({ theme: body.theme })
        : "usdRate" in body ? updateSettings({ usdRate: String(body.usdRate) })
        : updateSettings({ syncIntervalMinutes: String(body.syncIntervalMinutes) });
    return NextResponse.json({ settings: { timezone: process.env.AIW_TIMEZONE || "Asia/Shanghai", ...settings } });
  } catch (error) {
    if (error instanceof SameOriginError) return NextResponse.json({ error: "请求来源无效" }, { status: 403 });
    return NextResponse.json({ error: formatClientError(error, "请检查汇率（4–12）、主题、账户排序或同步间隔（1–1440 分钟）") }, { status: 400 });
  }
});
