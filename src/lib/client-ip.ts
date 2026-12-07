import { isIP } from "node:net";

function normalizeIp(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/^\[|\]$/g, "");
  if (!trimmed || !isIP(trimmed)) return undefined;
  if (trimmed.toLowerCase().startsWith("::ffff:")) {
    const v4 = trimmed.slice(7);
    if (isIP(v4) === 4) return v4;
  }
  return trimmed.toLowerCase();
}

/**
 * Extracts the trusted client IP only when running behind a trusted reverse proxy
 * (`AIW_TRUST_PROXY=true`). Prefers nginx's `X-Real-IP` and otherwise takes the
 * rightmost valid entry in `X-Forwarded-For` (appended by the proxy, immune to
 * client-spoofed leftmost entries).
 */
export function resolveClientIp(request: Request): string | undefined {
  if (process.env.AIW_TRUST_PROXY !== "true") return undefined;
  const realIp = normalizeIp(request.headers.get("x-real-ip"));
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for");
  if (!forwarded) return undefined;
  const parts = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const candidate = normalizeIp(parts[i]);
    if (candidate) return candidate;
  }
  return undefined;
}
