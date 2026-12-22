import { describe, expect, it } from "vitest";
import {
  SELECTABLE_THEME_IDS,
  THEME_IDS,
  isSelectableThemeId,
  isThemeId,
  normalizeTheme,
  resolveAppliedTheme,
} from "@/lib/theme";

describe("theme ids", () => {
  it("lists all known themes and only classic/black-orange as selectable in #41", () => {
    expect(THEME_IDS).toEqual(["classic", "black-orange", "liquid-glass"]);
    expect(SELECTABLE_THEME_IDS).toEqual(["classic", "black-orange"]);
  });

  it("recognizes known theme ids and rejects anything else", () => {
    expect(isThemeId("classic")).toBe(true);
    expect(isThemeId("black-orange")).toBe(true);
    expect(isThemeId("liquid-glass")).toBe(true);
    expect(isThemeId("dark")).toBe(false);
    expect(isThemeId("")).toBe(false);
    expect(isThemeId(undefined)).toBe(false);
    expect(isThemeId(null)).toBe(false);
    expect(isThemeId(42)).toBe(false);
  });

  it("treats liquid-glass as not selectable until #42", () => {
    expect(isSelectableThemeId("classic")).toBe(true);
    expect(isSelectableThemeId("black-orange")).toBe(true);
    expect(isSelectableThemeId("liquid-glass")).toBe(false);
    expect(isSelectableThemeId("unknown")).toBe(false);
    expect(isSelectableThemeId(undefined)).toBe(false);
  });
});

describe("normalizeTheme", () => {
  it("keeps valid theme ids as-is", () => {
    expect(normalizeTheme("classic")).toBe("classic");
    expect(normalizeTheme("black-orange")).toBe("black-orange");
    expect(normalizeTheme("liquid-glass")).toBe("liquid-glass");
  });

  it("falls back to classic for empty or invalid values", () => {
    expect(normalizeTheme(undefined)).toBe("classic");
    expect(normalizeTheme(null)).toBe("classic");
    expect(normalizeTheme("")).toBe("classic");
    expect(normalizeTheme("BLACK-ORANGE")).toBe("classic");
    expect(normalizeTheme("dark-mode")).toBe("classic");
    expect(normalizeTheme(0)).toBe("classic");
    expect(normalizeTheme({ theme: "black-orange" })).toBe("classic");
  });
});

describe("resolveAppliedTheme", () => {
  it("applies classic and black-orange directly", () => {
    expect(resolveAppliedTheme("classic")).toBe("classic");
    expect(resolveAppliedTheme("black-orange")).toBe("black-orange");
  });

  it("falls back to classic for liquid-glass until #42 wires it up", () => {
    expect(resolveAppliedTheme("liquid-glass")).toBe("classic");
  });

  it("falls back to classic for empty or invalid values", () => {
    expect(resolveAppliedTheme(undefined)).toBe("classic");
    expect(resolveAppliedTheme("")).toBe("classic");
    expect(resolveAppliedTheme("neon")).toBe("classic");
  });
});
