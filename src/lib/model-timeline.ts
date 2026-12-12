import type { ModelReleaseEntry, ModelReleaseGroup } from "@/lib/ai-radar";

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export const shanghaiDay = (iso: string) => dayFormat.format(new Date(iso));
export const shanghaiTime = (iso: string) => timeFormat.format(new Date(iso));
export const dayDifference = (today: string, day: string) => (Date.parse(today) - Date.parse(day)) / 86_400_000;
export const shiftDay = (day: string, offset: number) => new Date(Date.parse(day) + offset * 86_400_000).toISOString().slice(0, 10);

export function relativeDay(today: string, day: string) {
  const age = dayDifference(today, day);
  return age === 0 ? "今天" : age === 1 ? "昨天" : `${age} 天前`;
}

// Both endpoints are inclusive Beijing calendar days. Clamp e.g. April 30 → February 28/29.
export function releaseStartDay(today: string) {
  const [year, month, day] = today.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month - 2, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 3, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

export function freeTokens(row: ModelReleaseEntry) {
  return row.promptPricePerM === 0 && row.completionPricePerM === 0;
}

export function modelGroups(entries: ModelReleaseEntry[], nowIso: string): ModelReleaseGroup[] {
  const start = releaseStartDay(shanghaiDay(nowIso));
  const now = Date.parse(nowIso);
  const groups = new Map<string, ModelReleaseEntry[]>();
  for (const entry of entries) {
    const time = Date.parse(entry.releasedAt);
    if (!Number.isFinite(time) || time > now) continue;
    const key = entry.canonicalSlug || entry.modelId.replace(/:(batch|tee|free)$/i, "");
    const variants = groups.get(key) ?? [];
    variants.push(entry);
    groups.set(key, variants);
  }
  const result: ModelReleaseGroup[] = [];
  for (const variants of groups.values()) {
    variants.sort((a, b) => Number(a.modelId.includes(":")) - Number(b.modelId.includes(":")) || a.modelId.localeCompare(b.modelId));
    const primary = variants[0];
    const releasedAt = variants.reduce((date, v) => v.releasedAt < date ? v.releasedAt : date, primary.releasedAt);
    if (shanghaiDay(releasedAt) < start) continue;
    result.push({ ...primary, name: primary.name.replace(/\s*\((batch|tee|free)\)$/i, ""), releasedAt, variants });
  }
  return result.sort((a, b) => b.releasedAt.localeCompare(a.releasedAt) || a.modelId.localeCompare(b.modelId));
}
