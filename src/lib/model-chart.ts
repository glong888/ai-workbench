export interface ChartPoint {
  x: number;
  y: number;
}

/**
 * Compute Fritsch-Carlson monotone cubic Bezier SVG path.
 * Strictly preserves monotonicity between data points so zero runs never dip
 * below the baseline and peaks never overshoot.
 */
export function buildMonotonePath(points: readonly ChartPoint[]): string {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M${points[0]!.x.toFixed(2)},${points[0]!.y.toFixed(2)}`;
  if (n === 2) {
    return `M${points[0]!.x.toFixed(2)},${points[0]!.y.toFixed(2)} L${points[1]!.x.toFixed(2)},${points[1]!.y.toFixed(2)}`;
  }

  const dx: number[] = [];
  const dy: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const stepX = points[i + 1]!.x - points[i]!.x;
    const stepY = points[i + 1]!.y - points[i]!.y;
    dx.push(stepX);
    dy.push(stepY);
    slope.push(stepX === 0 ? 0 : stepY / stepX);
  }

  const tangents = new Array<number>(n).fill(0);
  tangents[0] = slope[0]!;
  tangents[n - 1] = slope[n - 2]!;

  for (let i = 1; i < n - 1; i++) {
    const prev = slope[i - 1]!;
    const next = slope[i]!;
    if (prev * next <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i]! + dx[i - 1]!;
      const w2 = dx[i]! + 2 * dx[i - 1]!;
      tangents[i] = (w1 + w2) / (w1 / prev + w2 / next);
    }
  }

  // Clamp tangents to preserve strict monotonicity.
  for (let i = 0; i < n - 1; i++) {
    const s = slope[i]!;
    if (s === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i]! / s;
      const b = tangents[i + 1]! / s;
      const mag = Math.hypot(a, b);
      if (mag > 3) {
        const scale = 3 / mag;
        tangents[i] = scale * a * s;
        tangents[i + 1] = scale * b * s;
      }
    }
  }

  let path = `M${points[0]!.x.toFixed(2)},${points[0]!.y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const h = dx[i]! / 3;
    const c1x = p0.x + h;
    const c1y = p0.y + tangents[i]! * h;
    const c2x = p1.x - h;
    const c2y = p1.y - tangents[i + 1]! * h;
    path += ` C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${p1.x.toFixed(2)},${p1.y.toFixed(2)}`;
  }
  return path;
}

export function buildMonotoneAreaPath(points: readonly ChartPoint[], baselineY: number): string {
  if (points.length < 2) return "";
  const line = buildMonotonePath(points);
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return `${line} L${last.x.toFixed(2)},${baselineY.toFixed(2)} L${first.x.toFixed(2)},${baselineY.toFixed(2)} Z`;
}

/**
 * Compute clean Y-axis ceiling and tick values from 0 to niceMax.
 */
export function niceAxisScale(maxValue: number, segments = 4): { max: number; ticks: number[] } {
  const safeSegments = Math.max(1, Math.floor(segments));
  if (!Number.isFinite(maxValue) || maxValue <= 0) {
    return {
      max: safeSegments,
      ticks: Array.from({ length: safeSegments + 1 }, (_, i) => i),
    };
  }

  const rawStep = maxValue / safeSegments;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const fraction = rawStep / magnitude;
  const niceFraction = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  const step = niceFraction * magnitude;
  const max = step * safeSegments;
  const ticks = Array.from({ length: safeSegments + 1 }, (_, i) => Number((step * i).toPrecision(10)));
  return { max, ticks };
}

/**
 * Pick evenly distributed X-axis label indices (always including first and last).
 */
export function pickAxisLabelIndices(count: number, maxLabels = 7): number[] {
  if (count <= 0) return [];
  if (count <= maxLabels) return Array.from({ length: count }, (_, i) => i);
  const stride = Math.ceil((count - 1) / Math.max(1, maxLabels - 1));
  const indices: number[] = [];
  for (let i = 0; i < count - 1; i += stride) {
    indices.push(i);
  }
  const last = count - 1;
  const prev = indices[indices.length - 1];
  if (prev !== undefined && last - prev < Math.max(1, Math.floor(stride * 0.55))) {
    indices[indices.length - 1] = last;
  } else {
    indices.push(last);
  }
  return indices;
}
