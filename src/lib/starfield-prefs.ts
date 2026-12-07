/**
 * 极光银河星云（Aurora Nebula）星空背景轻量偏好与校验模块
 */

export interface AuroraStarfieldPreferences {
  enabled: boolean;
  density: number;
  glassOpacity: number;
  enableNebula: boolean;
  enableConstellation: boolean;
  enableMeteors: boolean;
}

export const STARFIELD_PREFS_STORAGE_KEY = "ai-workbench:aurora-starfield:v1";
export const STARFIELD_PREFS_EVENT = "ai-workbench:aurora-starfield-prefs";
export const STARFIELD_METEOR_EVENT = "ai-workbench:aurora-starfield-meteor";

export const DEFAULT_STARFIELD_PREFS: AuroraStarfieldPreferences = {
  enabled: true,
  density: 140,
  glassOpacity: 0.74,
  enableNebula: true,
  enableConstellation: true,
  enableMeteors: true,
};

function sanitizeNumber(v: unknown, min: number, max: number, fallback: number, step?: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  const clamped = v < min ? min : v > max ? max : v;
  return step ? Math.round(clamped / step) * step : Math.round(clamped);
}

export function sanitizeStarfieldPreferences(raw: unknown): AuroraStarfieldPreferences {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_STARFIELD_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_STARFIELD_PREFS.enabled,
    density: sanitizeNumber(obj.density, 40, 240, DEFAULT_STARFIELD_PREFS.density, 10),
    glassOpacity: Number(
      sanitizeNumber(obj.glassOpacity, 0.55, 0.9, DEFAULT_STARFIELD_PREFS.glassOpacity, 0.01).toFixed(2),
    ),
    enableNebula:
      typeof obj.enableNebula === "boolean" ? obj.enableNebula : DEFAULT_STARFIELD_PREFS.enableNebula,
    enableConstellation:
      typeof obj.enableConstellation === "boolean"
        ? obj.enableConstellation
        : DEFAULT_STARFIELD_PREFS.enableConstellation,
    enableMeteors:
      typeof obj.enableMeteors === "boolean" ? obj.enableMeteors : DEFAULT_STARFIELD_PREFS.enableMeteors,
  };
}

export function loadStarfieldPreferences(): AuroraStarfieldPreferences {
  if (typeof window === "undefined") return { ...DEFAULT_STARFIELD_PREFS };
  try {
    const raw = window.localStorage.getItem(STARFIELD_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STARFIELD_PREFS };
    return sanitizeStarfieldPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_STARFIELD_PREFS };
  }
}

export function saveStarfieldPreferences(prefs: AuroraStarfieldPreferences): void {
  if (typeof window === "undefined") return;
  const clean = sanitizeStarfieldPreferences(prefs);
  try {
    window.localStorage.setItem(STARFIELD_PREFS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // 忽略隐私模式或存储配额异常
  }
  window.dispatchEvent(new CustomEvent<AuroraStarfieldPreferences>(STARFIELD_PREFS_EVENT, { detail: clean }));
}
