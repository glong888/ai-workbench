import { describe, expect, it } from "vitest";
import {
  buildMonotoneAreaPath,
  buildMonotonePath,
  niceAxisScale,
  pickAxisLabelIndices,
} from "@/lib/model-chart";

describe("buildMonotonePath", () => {
  it("handles 0, 1 and 2 points gracefully", () => {
    expect(buildMonotonePath([])).toBe("");
    expect(buildMonotonePath([{ x: 10, y: 20 }])).toBe("M10.00,20.00");
    expect(buildMonotonePath([{ x: 0, y: 10 }, { x: 100, y: 0 }])).toBe("M0.00,10.00 L100.00,0.00");
  });

  it("keeps flat zero runs strictly flat without baseline overshoot", () => {
    const path = buildMonotonePath([
      { x: 0, y: 100 },
      { x: 50, y: 100 },
      { x: 100, y: 20 },
      { x: 150, y: 100 },
      { x: 200, y: 100 },
    ]);
    // Every cubic control point y must stay within [20, 100].
    const ys = [...path.matchAll(/(-?\d+\.\d+),(-?\d+\.\d+)/g)].map((m) => Number(m[2]));
    expect(ys.length).toBeGreaterThan(4);
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(20);
      expect(y).toBeLessThanOrEqual(100);
    }
  });

  it("closes area path cleanly along the baseline", () => {
    const area = buildMonotoneAreaPath(
      [{ x: 10, y: 50 }, { x: 60, y: 20 }, { x: 110, y: 40 }],
      100,
    );
    expect(area.startsWith("M10.00,50.00")).toBe(true);
    expect(area.endsWith("L110.00,100.00 L10.00,100.00 Z")).toBe(true);
  });
});

describe("niceAxisScale", () => {
  it("rounds arbitrary peaks up to clean tick intervals", () => {
    const scale = niceAxisScale(137, 4);
    expect(scale.max).toBe(200);
    expect(scale.ticks).toEqual([0, 50, 100, 150, 200]);

    const million = niceAxisScale(1_850_000, 4);
    expect(million.max).toBe(2_000_000);
    expect(million.ticks).toEqual([0, 500_000, 1_000_000, 1_500_000, 2_000_000]);
  });

  it("returns safe defaults for zero or negative input", () => {
    expect(niceAxisScale(0, 4)).toEqual({ max: 4, ticks: [0, 1, 2, 3, 4] });
    expect(niceAxisScale(-5, 3)).toEqual({ max: 3, ticks: [0, 1, 2, 3] });
  });
});

describe("pickAxisLabelIndices", () => {
  it("shows every index when count fits within maxLabels", () => {
    expect(pickAxisLabelIndices(7, 7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("samples evenly and keeps first and last dates for month-length series", () => {
    const picks = pickAxisLabelIndices(31, 7);
    expect(picks[0]).toBe(0);
    expect(picks[picks.length - 1]).toBe(30);
    expect(picks.length).toBeLessThanOrEqual(7);
  });
});
