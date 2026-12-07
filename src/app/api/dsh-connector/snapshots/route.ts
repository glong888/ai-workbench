import { hasActiveDshToken, recordDshReport, takeSnapshotInvalidAttempt } from "@/db/identity";
import { readAuthBody } from "@/lib/auth-body";
import {
  dshConnectorEnabled,
  dshFreshnessMs,
  dshFutureSkewMs,
  dshMockEnabled,
  dshReportSchema,
  dshTokenPattern,
} from "@/lib/dsh-connector";

function reply(body: object, status: number) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!dshConnectorEnabled()) return reply({ error: "DeepSeek Harness 本机同步尚未启用" }, 404);
  const auth = request.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const now = Date.now();
  if (!dshTokenPattern.test(token) || !hasActiveDshToken(token, now)) {
    if (!takeSnapshotInvalidAttempt("dsh-snapshot-invalid")) return reply({ error: "尝试次数过多，请稍后再试" }, 429);
    return reply({ error: "上报授权无效" }, 401);
  }
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return reply({ error: "仅接受 JSON 快照" }, 415);
  const parsed = dshReportSchema.safeParse(await readAuthBody(request, 262_144).catch(() => null));
  if (!parsed.success) return reply({ error: "用量快照格式无效" }, 400);
  if (parsed.data.mode === "mock" && !dshMockEnabled()) return reply({ error: "此实例未启用模拟上报" }, 400);
  const sampledAt = Date.parse(parsed.data.sampledAt);
  if (sampledAt > now + dshFutureSkewMs || sampledAt <= now - dshFreshnessMs) {
    return reply({ error: "采样时间超出允许范围" }, 400);
  }
  const result = recordDshReport(token, parsed.data, Date.now());
  if (result === "unauthorized") return reply({ error: "上报授权无效" }, 401);
  return reply({ status: result }, result === "stored" ? 201 : 200);
}
