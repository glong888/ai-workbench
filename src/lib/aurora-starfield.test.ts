import { describe, expect, it } from "vitest";
import { computeEffectiveStarCount } from "@/lib/aurora-starfield";
import { DEFAULT_STARFIELD_PREFS, sanitizeStarfieldPreferences } from "@/lib/starfield-prefs";

describe("aurora-starfield utilities", () => {
  it("sanitizes untrusted preference payloads and clamps numeric bounds", () => {
    expect(sanitizeStarfieldPreferences(null)).toEqual(DEFAULT_STARFIELD_PREFS);
    expect(
      sanitizeStarfieldPreferences({
        enabled: false,
        density: 999,
        glassOpacity: 0.1,
        enableNebula: "nope",
        enableConstellation: false,
        enableMeteors: false,
      }),
    ).toEqual({
      enabled: false,
      density: 240,
      glassOpacity: 0.55,
      enableNebula: DEFAULT_STARFIELD_PREFS.enableNebula,
      enableConstellation: false,
      enableMeteors: false,
    });

    expect(
      sanitizeStarfieldPreferences({
        density: 12,
        glassOpacity: 1.5,
      }),
    ).toEqual({
      ...DEFAULT_STARFIELD_PREFS,
      density: 40,
      glassOpacity: 0.9,
    });
  });

  it("scales star density gracefully for mobile and tablet viewports", () => {
    expect(computeEffectiveStarCount(140, 1440)).toBe(140);
    expect(computeEffectiveStarCount(140, 820)).toBe(109);
    expect(computeEffectiveStarCount(140, 390)).toBe(77);
    expect(computeEffectiveStarCount(40, 375)).toBe(36);
  });
});
