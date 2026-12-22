/**
 * Antigravity 反重力鼠标交互引擎 v1.2（AI Workbench 专用 TypeScript 版）
 * 零依赖、Shadow DOM 隔离的网页鼠标交互引擎，包含：
 *  - 二阶阻尼谐振弹簧动力学（支持丝滑失重 silk / 利落精密 crisp / 深空漫游 float 三套手感）
 *  - 贴合四角光学微角标、高反差双环核心、SVG 奇点蓄力弧与双层谐波脉冲
 *  - 字号自适应渐变激光文本光束，支持精准文字命中检测（段落空白处不误触）
 *  - 自动语义识别：按钮圆角贴合、磁吸位移、3D 悬浮倾角、文本输入、拖拽抓手、取景镜、外链（↗）与禁用态
 *  - 静止自动 0% CPU 休眠，兼容滚动/缩放，自动适配触控屏与系统减弱动态效果设置
 */

import {
  DEFAULT_CURSOR_PREFS,
  type AntigravityCursorFeel,
  type AntigravityCursorMode,
  type AntigravityCursorPreferences,
  type AntigravityCursorTheme,
} from "@/lib/antigravity-cursor-prefs";

export {
  ANTIGRAVITY_FEELS,
  ANTIGRAVITY_MODES,
  ANTIGRAVITY_STYLES,
  CURSOR_COLOR_PRESETS,
  CURSOR_PREFS_EVENT,
  CURSOR_PREFS_STORAGE_KEY,
  DEFAULT_CURSOR_PREFS,
  loadCursorPreferences,
  nextFeel,
  nextMode,
  sanitizeCursorPreferences,
  saveCursorPreferences,
  type AntigravityCursorFeel,
  type AntigravityCursorMode,
  type AntigravityCursorPreferences,
  type AntigravityCursorStyle,
  type AntigravityCursorTheme,
} from "@/lib/antigravity-cursor-prefs";

export interface FeelParams {
  posStiff: number;
  posDamp: number;
  sizeStiff: number;
  sizeDamp: number;
  magStiff: number;
  magDamp: number;
  stretchGain: number;
}

export interface AntigravityCursorTelemetry {
  state: string;
  speed: number;
  awake: boolean;
  mode: AntigravityCursorMode;
  feel: AntigravityCursorFeel;
}

export interface AntigravityCursorOptions extends Partial<AntigravityCursorPreferences> {
  theme?: AntigravityCursorTheme;
  autoDetectElements?: boolean;
  magneticPull?: boolean;
  tiltCards?: boolean;
  particleDensity?: number;
  ringSize?: number;
  coreSize?: number;
  zIndex?: number;
  respectReducedMotion?: boolean;
  initialPosition?: { x: number; y: number } | null;
  onTelemetry?: ((info: AntigravityCursorTelemetry) => void) | null;
}

export interface SpringChannel {
  v: number;
  vel: number;
}

export const FEEL_PRESETS: Record<AntigravityCursorFeel, FeelParams> = {
  silk: { posStiff: 0.21, posDamp: 0.68, sizeStiff: 0.24, sizeDamp: 0.66, magStiff: 0.18, magDamp: 0.62, stretchGain: 0.02 },
  crisp: { posStiff: 0.34, posDamp: 0.64, sizeStiff: 0.36, sizeDamp: 0.6, magStiff: 0.26, magDamp: 0.58, stretchGain: 0.015 },
  float: { posStiff: 0.13, posDamp: 0.72, sizeStiff: 0.16, sizeDamp: 0.68, magStiff: 0.13, magDamp: 0.68, stretchGain: 0.028 },
};

interface ResolvedOptions extends AntigravityCursorPreferences {
  theme: AntigravityCursorTheme;
  autoDetectElements: boolean;
  magneticPull: boolean;
  tiltCards: boolean;
  particleDensity: number;
  ringSize: number;
  coreSize: number;
  zIndex: number;
  respectReducedMotion: boolean;
  initialPosition: { x: number; y: number } | null;
  onTelemetry: ((info: AntigravityCursorTelemetry) => void) | null;
}

const DEFAULT_OPTIONS: ResolvedOptions = {
  ...DEFAULT_CURSOR_PREFS,
  theme: "auto",
  autoDetectElements: true,
  magneticPull: true,
  tiltCards: true,
  particleDensity: 1,
  ringSize: 32,
  coreSize: 6,
  zIndex: 2147483647,
  respectReducedMotion: true,
  initialPosition: null,
  onTelemetry: null,
};

const HIDE_NATIVE_CLASS = "ag-cursor-hide-native";
const ENABLED_CLASS = "ag-cursor-enabled";
const LEVITATE_CLASS = "ag-cursor-levitate";
const DEFAULT_CARD_TILT_DEG = 4;

const AUTO_CARD_SELECTOR = [
  "[data-ag-tilt]",
  "[data-ag-spotlight]",
  ".panel",
  ".resource-card",
  ".finance-card",
  ".subscription-row",
  ".library-entry",
  ".library-reader",
  ".stat-card",
  ".kpi-card",
  "[class*='Card']",
  "[class*='card']",
  "[class*='Panel']",
  "[class*='podiumItem']",
  "[class*='digestEntry']",
  "[class*='newsRow']",
  "[class*='leadBar']",
  "article",
  "section[aria-label]",
].join(",");

const DISABLED_SELECTOR = ':disabled, [aria-disabled="true"], [data-ag-cursor="disabled"]';
const INTERACTIVE_SELECTOR = [
  "[data-ag-cursor]",
  "[data-ag-magnetic]",
  "[data-ag-tilt]",
  "a[href]",
  "button",
  '[role="button"]',
  "summary",
  "label[for]",
  'input[type="submit"]',
  'input[type="button"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="range"]',
  "select",
].join(",");

const TEXT_INPUT_SELECTOR =
  'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]), textarea, [contenteditable="true"], [contenteditable=""]';
// 仅对真实正文段落、代码块与显式标记触发激光游标，避免在看板指标/表格 <span> 上高频闪烁
const TEXT_CONTENT_SELECTOR = 'p, blockquote, pre, code, [data-ag-cursor="text"]';

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * 按当前交互态解析外环位置弹簧参数：
 * - text 态隐藏中心点，激光竖线本身即落点，提高刚度与阻尼保证字符间定位零迟滞、无过冲
 * - snap 态略微提速，使连续划过工具栏按钮时跟手不拖尾
 */
export function resolveRingSpring(ringState: string, feel: FeelParams): { stiff: number; damp: number } {
  if (ringState === "text") {
    return {
      stiff: clamp(Math.max(0.5, feel.posStiff * 1.9), 0.5, 0.56),
      damp: 0.36,
    };
  }
  if (ringState === "snap") {
    return {
      stiff: Math.min(0.42, feel.posStiff * 1.35),
      damp: feel.posDamp,
    };
  }
  return { stiff: feel.posStiff, damp: feel.posDamp };
}

/**
 * 判断指针坐标是否仍严格处于浏览器视口内部（用于过滤 Edge/Chromium 假 pointerleave 事件）。
 */
export function isPointerInsideViewport(x: number, y: number, width: number, height: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || width <= 2 || height <= 2) return false;
  return x > 1 && x < width - 1 && y > 1 && y < height - 1;
}

/**
 * 计算克制的微重力 3D 倾角：默认上限 4°，超大宽/高卡片按比例收敛防止畸变。
 */
export function computeCardTilt(
  lx: number,
  ly: number,
  width: number,
  height: number,
  maxDeg = DEFAULT_CARD_TILT_DEG,
): { rotateX: number; rotateY: number; liftY: number } {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const maxDim = Math.max(safeW, safeH);
  const effectiveMax = maxDim > 520 ? clamp(maxDeg * (520 / maxDim), 1.4, maxDeg) : maxDeg;
  const nx = clamp(lx / safeW - 0.5, -0.5, 0.5);
  const ny = clamp(ly / safeH - 0.5, -0.5, 0.5);
  return {
    rotateX: Number((-ny * effectiveMax * 2).toFixed(2)),
    rotateY: Number((nx * effectiveMax * 2).toFixed(2)),
    liftY: -2.5,
  };
}

/**
 * 规整卡片微标文本，保证悬浮胶囊简洁克制（最多 10 字）。
 */
export function formatCardBadge(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/\s+/g, " ")
    .replace(/[（(].*?[）)]/g, "")
    .replace(/[：:·•\-–—]+$/, "")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > 10 ? `${cleaned.slice(0, 9)}…` : cleaned;
}

/**
 * 计算悬浮微标胶囊坐标：靠视口右缘自动向左翻转，靠顶缘自动向下翻转，避免裁切出屏。
 */
export function computeBadgePosition(
  x: number,
  y: number,
  badgeW: number,
  badgeH: number,
  viewportW: number,
  viewportH: number,
): { x: number; y: number } {
  const pad = 8;
  const gapX = 16;
  const gapY = 12;
  let bx = x + gapX;
  if (bx + badgeW > viewportW - pad) {
    bx = x - badgeW - gapX;
  }
  let by = y - badgeH - gapY;
  if (by < pad) {
    by = y + 18;
  }
  return {
    x: clamp(bx, pad, Math.max(pad, viewportW - badgeW - pad)),
    y: clamp(by, pad, Math.max(pad, viewportH - badgeH - pad)),
  };
}

function hasFocusedEditable(container: HTMLElement): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !container.contains(active)) return false;
  return active.matches("input, textarea, select, [contenteditable='true'], [contenteditable='']");
}

function isStyledCardSurface(el: HTMLElement): boolean {
  if (el.hasAttribute("data-ag-tilt") || el.hasAttribute("data-ag-spotlight")) return true;
  try {
    const cs = getComputedStyle(el);
    const hasBg = cs.backgroundColor !== "" && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent";
    const hasBorder = parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0;
    const hasShadow = cs.boxShadow !== "" && cs.boxShadow !== "none";
    return hasBg || hasBorder || hasShadow;
  } catch {
    return false;
  }
}

function extractCardBadge(el: HTMLElement): string {
  const explicit = el.getAttribute("data-ag-label");
  if (explicit !== null) return formatCardBadge(explicit);
  const aria = el.getAttribute("aria-label");
  if (aria) {
    const formatted = formatCardBadge(aria);
    if (formatted) return formatted;
  }
  const heading = el.querySelector("h1, h2, h3, h4, [class*='title'], [class*='Title'], [class*='name'], [class*='Name']");
  if (heading?.textContent) {
    return formatCardBadge(heading.textContent);
  }
  return "";
}

export function createSpring(value: number): SpringChannel {
  return { v: value, vel: 0 };
}

export function stepSpring(
  s: SpringChannel,
  target: number,
  stiffness: number,
  damping: number,
  dt: number,
): number {
  const clampedDt = Math.min(dt, 1.8);
  const force = (target - s.v) * stiffness;
  s.vel = (s.vel + force * clampedDt) * Math.pow(damping, clampedDt);
  s.v += s.vel * clampedDt;
  return s.v;
}

function isFinePointerDevice(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: fine)").matches);
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function detectPageIsLight(): boolean {
  try {
    const html = document.documentElement;
    const body = document.body;
    // 黑色橙红主题视为深色，优先于系统偏好；经典主题无 data-theme，走原逻辑。
    if (html.dataset.theme === "black-orange") return false;
    // 液态玻璃按壁纸色调判断（深色壁纸时 data-glass-tone="dark"）。
    if (html.dataset.theme === "liquid-glass") return html.dataset.glassTone !== "dark";
    if (html.classList.contains("dark") || body?.classList.contains("dark")) return false;
    if (html.classList.contains("light") || body?.classList.contains("light")) return true;
    const bg = getComputedStyle(body || html).backgroundColor;
    const m = bg?.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (m) {
      const a = m[4] === undefined ? 1 : parseFloat(m[4]);
      if (a > 0.1) {
        const lum = (0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3]) / 255;
        return lum > 0.55;
      }
    }
  } catch {
    // Fallback below.
  }
  return !window.matchMedia?.("(prefers-color-scheme: dark)").matches;
}

interface CaretPositionCompat {
  offsetNode: Node | null;
  offset: number;
}

interface DocumentCaretCompat {
  caretPositionFromPoint?: (x: number, y: number) => CaretPositionCompat | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
}

function isPointOverActualText(x: number, y: number, fallbackEl: Element | null): boolean {
  try {
    const doc = document as unknown as DocumentCaretCompat;
    let node: Node | null = null;
    let offset = 0;
    if (doc.caretPositionFromPoint) {
      const pos = doc.caretPositionFromPoint(x, y);
      if (pos) {
        node = pos.offsetNode;
        offset = pos.offset;
      }
    } else if (doc.caretRangeFromPoint) {
      const range = doc.caretRangeFromPoint(x, y);
      if (range) {
        node = range.startContainer;
        offset = range.startOffset;
      }
    }
    if (node && node.nodeType === 3 && node.textContent && node.textContent.trim().length > 0) {
      const r = document.createRange();
      const len = node.textContent.length;
      const start = clamp(offset > 0 ? offset - 1 : 0, 0, Math.max(0, len - 1));
      const end = clamp(start + 1, start, len);
      r.setStart(node, start);
      r.setEnd(node, end);
      const rect = r.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        return x >= rect.left - 10 && x <= rect.right + 10 && y >= rect.top - 6 && y <= rect.bottom + 6;
      }
    }
  } catch {
    return Boolean(fallbackEl);
  }
  return false;
}

function measureTextBeamHeight(el: Element): number {
  try {
    const fs = parseFloat(getComputedStyle(el).fontSize) || 15;
    return clamp(Math.round(fs * 1.32), 16, 46);
  } catch {
    return 22;
  }
}

type HoverKind = "snap" | "pointer" | "card" | "text" | "drag" | "zoom" | "disabled" | "hide";

interface HoverState {
  type: HoverKind;
  el: HTMLElement;
  label: string;
  magnetic?: boolean;
  external?: boolean;
  beamH?: number;
  borderRadius?: number;
}

interface FieldNode {
  bx: number;
  by: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  energy: number;
}

interface Shockwave {
  x: number;
  y: number;
  r: number;
  maxR: number;
  speed: number;
  alpha: number;
  power: number;
  secondary: boolean;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  decay: number;
  secondary: boolean;
}

interface DelayedPulse {
  due: number;
  x: number;
  y: number;
  power: number;
}

interface TrailPoint {
  x: number;
  y: number;
  life: number;
}

interface MagneticEntry {
  tx: number;
  ty: number;
  sx: SpringChannel;
  sy: SpringChannel;
}

interface SurfaceMotion {
  rx: number;
  ry: number;
  lift: number;
  spot: number;
  trx: number;
  try: number;
  tlift: number;
  tspot: number;
  mx: number;
  my: number;
  active: boolean;
}

export class AntigravityCursorController {
  private options: ResolvedOptions;
  private feel: FeelParams;
  private destroyed = false;
  private enabled = true;
  private rafId: number | null = null;
  private isAwake = false;
  private lastTime = 0;
  private idleFrames = 0;
  private telemetryTick = 0;
  private currentState = "STANDBY";
  private isLight: boolean;

  private width = 0;
  private height = 0;
  private dpr = 1;

  private pointer = {
    x: 0,
    y: 0,
    prevX: 0,
    prevY: 0,
    vx: 0,
    vy: 0,
    speed: 0,
    inside: false,
    down: false,
    downAt: 0,
    downX: 0,
    downY: 0,
    allowVortex: false,
    charge: 0,
    peakFlashed: false,
    scrollKick: 0,
    snapBounce: 0,
    travelAngle: 0,
  };

  private lastRingState = "default";
  private snapLeaveAt = 0;
  private scrollRehitTimer: number | null = null;
  private textSelecting = false;
  private nativeHidden = false;
  private enabledClassApplied = false;
  private levitateClassApplied = false;
  private lastHiddenByTarget = false;

  private core = { x: 0, y: 0, scale: 1, opacity: 0 };
  private ring: {
    x: SpringChannel;
    y: SpringChannel;
    w: SpringChannel;
    h: SpringChannel;
    radius: SpringChannel;
    rotation: number;
    scaleX: number;
    scaleY: number;
    opacity: number;
  };

  private hover: HoverState | null = null;
  private magneticMap = new Map<HTMLElement, MagneticEntry>();
  private activeSurfaceEl: HTMLElement | null = null;
  private surfaceMap = new Map<HTMLElement, SurfaceMotion>();
  private badge = { x: 0, y: 0, opacity: 0, scale: 0.9, initialized: false, w: 72, h: 22 };

  private fieldDots: FieldNode[] = [];
  private shockwaves: Shockwave[] = [];
  private particles: Particle[] = [];
  private delayedPulses: DelayedPulse[] = [];
  private trail: TrailPoint[] = [];

  private hostStyle!: HTMLStyleElement;
  private host!: HTMLDivElement;
  private shadow!: ShadowRoot;
  private layerEl!: HTMLDivElement;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private ringEl!: HTMLDivElement;
  private chargeSvgEl!: SVGSVGElement;
  private chargeArcEl!: SVGCircleElement;
  private coreEl!: HTMLDivElement;
  private badgeEl!: HTMLDivElement;
  private mql: MediaQueryList | null = null;
  private themeObserver: MutationObserver | null = null;

  constructor(options?: AntigravityCursorOptions) {
    this.options = { ...DEFAULT_OPTIONS, ...(options ?? {}) };
    this.feel = FEEL_PRESETS[this.options.feel] ?? FEEL_PRESETS.silk;
    this.enabled = this.options.enabled;
    this.isLight = this.resolveIsLight();

    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    const initX = this.options.initialPosition?.x ?? this.width * 0.5;
    const initY = this.options.initialPosition?.y ?? this.height * 0.5;
    this.pointer.x = this.pointer.prevX = this.core.x = initX;
    this.pointer.y = this.pointer.prevY = this.core.y = initY;
    this.pointer.inside = Boolean(this.options.initialPosition);
    this.core.opacity = this.pointer.inside ? 1 : 0;

    this.ring = {
      x: createSpring(initX),
      y: createSpring(initY),
      w: createSpring(this.options.ringSize),
      h: createSpring(this.options.ringSize),
      radius: createSpring(this.options.ringSize * 0.5),
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      opacity: this.pointer.inside ? 1 : 0,
    };

    if ((this.options.respectReducedMotion && prefersReducedMotion()) || !isFinePointerDevice()) {
      this.enabled = false;
    }

    this.mount();
    this.attachEvents();
    this.syncNativeCursorVisibility();
    if (this.enabled && this.pointer.inside) {
      this.wake();
    }
  }

  private resolveIsLight(): boolean {
    if (this.options.theme === "light") return true;
    if (this.options.theme === "dark") return false;
    return detectPageIsLight();
  }

  private mount(): void {
    this.hostStyle = document.createElement("style");
    this.hostStyle.setAttribute("data-ag-cursor-host-style", "");
    this.hostStyle.textContent = `
      html.${HIDE_NATIVE_CLASS},
      html.${HIDE_NATIVE_CLASS} * {
        cursor: none !important;
      }
      html.${HIDE_NATIVE_CLASS} [data-ag-cursor="native"],
      html.${HIDE_NATIVE_CLASS} [data-ag-cursor="native"] *,
      html.${HIDE_NATIVE_CLASS} dialog:modal,
      html.${HIDE_NATIVE_CLASS} dialog:modal *,
      html.${HIDE_NATIVE_CLASS} iframe {
        cursor: auto !important;
      }
      html.${HIDE_NATIVE_CLASS} dialog:modal a,
      html.${HIDE_NATIVE_CLASS} dialog:modal button,
      html.${HIDE_NATIVE_CLASS} dialog:modal [role="button"],
      html.${HIDE_NATIVE_CLASS} dialog:modal label[for],
      html.${HIDE_NATIVE_CLASS} dialog:modal summary {
        cursor: pointer !important;
      }
      html.${HIDE_NATIVE_CLASS} dialog:modal input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]),
      html.${HIDE_NATIVE_CLASS} dialog:modal textarea {
        cursor: text !important;
      }
    `;
    document.head.appendChild(this.hostStyle);

    this.host = document.createElement("div");
    this.host.setAttribute("data-ag-cursor-root", "");
    this.host.setAttribute("aria-hidden", "true");
    Object.assign(this.host.style, {
      position: "fixed",
      inset: "0",
      width: "100vw",
      height: "100vh",
      pointerEvents: "none",
      zIndex: String(this.options.zIndex),
      overflow: "hidden",
      contain: "layout style",
    });

    this.shadow = this.host.attachShadow({ mode: "open" });
    this.shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; pointer-events: none; user-select: none; }
        .ag-layer { position: fixed; inset: 0; width: 100%; height: 100%; overflow: hidden; }
        canvas { position: fixed; inset: 0; width: 100%; height: 100%; display: block; }
        .ag-ring {
          position: fixed;
          top: 0;
          left: 0;
          border: 1.25px solid color-mix(in srgb, var(--ag-primary) 76%, transparent);
          box-shadow:
            0 0 12px color-mix(in srgb, var(--ag-primary) 22%, transparent),
            0 0 22px color-mix(in srgb, var(--ag-secondary) 12%, transparent),
            inset 0 1px 0 rgba(255, 255, 255, 0.3),
            inset 0 0 8px color-mix(in srgb, var(--ag-primary) 7%, transparent);
          will-change: transform, width, height, border-radius, opacity;
          opacity: 0;
          transition: border-color 0.2s ease, background-color 0.2s ease, box-shadow 0.2s ease;
        }
        /* 星环轨道默认态：增加一层光学镜片渐变偏振边光，随移动轴角流转 */
        .ag-ring[data-state="default"][data-style="orbital"]::before {
          content: "";
          position: absolute;
          inset: -1.5px;
          padding: 1.5px;
          border-radius: inherit;
          background: conic-gradient(
            from -45deg,
            rgba(255, 255, 255, 0.78) 0deg,
            var(--ag-primary) 65deg,
            color-mix(in srgb, var(--ag-secondary) 55%, transparent) 165deg,
            transparent 245deg,
            color-mix(in srgb, var(--ag-primary) 45%, transparent) 320deg,
            rgba(255, 255, 255, 0.78) 360deg
          );
          -webkit-mask:
            linear-gradient(#fff 0 0) content-box,
            linear-gradient(#fff 0 0);
          -webkit-mask-composite: xor;
          mask:
            linear-gradient(#fff 0 0) content-box,
            linear-gradient(#fff 0 0);
          mask-composite: exclude;
          opacity: 0.92;
        }
        .ag-ring[data-state="vortex"] {
          border-style: dashed;
          border-width: 1.6px;
          border-color: color-mix(in srgb, var(--ag-secondary) 85%, #ffffff);
          background: radial-gradient(
            circle,
            color-mix(in srgb, var(--ag-primary) 24%, transparent) 0%,
            color-mix(in srgb, var(--ag-secondary) 10%, transparent) 62%,
            transparent 100%
          );
          box-shadow:
            0 0 22px color-mix(in srgb, var(--ag-primary) 48%, transparent),
            0 0 36px color-mix(in srgb, var(--ag-secondary) 28%, transparent);
        }
        .ag-ring[data-state="text"] {
          border-width: 0;
          background: linear-gradient(
            180deg,
            transparent 0%,
            color-mix(in srgb, var(--ag-secondary) 85%, #ffffff) 14%,
            var(--ag-primary) 50%,
            color-mix(in srgb, var(--ag-secondary) 85%, #ffffff) 86%,
            transparent 100%
          );
          box-shadow:
            0 0 0 0.75px rgba(255, 255, 255, 0.52),
            0 0 12px color-mix(in srgb, var(--ag-primary) 76%, transparent),
            0 0 20px color-mix(in srgb, var(--ag-secondary) 42%, transparent);
        }
        .ag-ring[data-state="snap"] {
          border-width: 1.4px;
          border-color: color-mix(in srgb, var(--ag-primary) 88%, #ffffff);
          background: linear-gradient(
            135deg,
            color-mix(in srgb, var(--ag-primary) 8%, transparent) 0%,
            color-mix(in srgb, var(--ag-secondary) 5%, transparent) 100%
          );
          box-shadow:
            0 4px 18px color-mix(in srgb, var(--ag-primary) 20%, transparent),
            0 0 12px color-mix(in srgb, var(--ag-secondary) 14%, transparent),
            inset 0 1px 0 rgba(255, 255, 255, 0.42),
            inset 0 0 10px color-mix(in srgb, var(--ag-primary) 6%, transparent);
          backdrop-filter: saturate(1.12);
          -webkit-backdrop-filter: saturate(1.12);
        }
        .ag-ring[data-state="card"] {
          border-color: color-mix(in srgb, var(--ag-primary) 62%, var(--ag-secondary));
          background: radial-gradient(
            circle at 30% 25%,
            rgba(255, 255, 255, 0.16),
            color-mix(in srgb, var(--ag-primary) 4%, transparent) 72%
          );
          box-shadow:
            0 0 16px color-mix(in srgb, var(--ag-primary) 18%, transparent),
            inset 0 1px 0 rgba(255, 255, 255, 0.32);
        }
        .ag-ring[data-state="drag"],
        .ag-ring[data-state="dragging"] {
          border-style: dashed;
          border-width: 1.5px;
          background: color-mix(in srgb, var(--ag-primary) 6%, transparent);
        }
        .ag-ring[data-state="zoom"] {
          border-width: 1.5px;
          border-color: color-mix(in srgb, var(--ag-primary) 85%, var(--ag-secondary));
          background: radial-gradient(
            circle at 32% 28%,
            rgba(255, 255, 255, 0.22),
            color-mix(in srgb, var(--ag-primary) 8%, transparent) 70%
          );
          backdrop-filter: brightness(1.06) saturate(1.12);
          -webkit-backdrop-filter: brightness(1.06) saturate(1.12);
        }
        .ag-ring[data-state="disabled"] {
          border-color: rgba(148, 163, 184, 0.78);
          background: rgba(148, 163, 184, 0.08);
          box-shadow: none;
        }
        .ag-ring[data-state="default"][data-style="dot"] {
          border-width: 0;
          background: radial-gradient(
            circle at 38% 34%,
            color-mix(in srgb, var(--ag-secondary) 36%, transparent) 0%,
            color-mix(in srgb, var(--ag-primary) 20%, transparent) 58%,
            transparent 100%
          );
          box-shadow: 0 0 16px color-mix(in srgb, var(--ag-primary) 30%, transparent);
        }
        /* 精密准星风格的四向微刻度线（仅自由巡航态显现） */
        .ag-ticks {
          position: absolute;
          inset: -4px;
          opacity: 0;
          transition: opacity 0.18s ease;
        }
        .ag-ring[data-state="default"][data-style="reticle"] .ag-ticks {
          opacity: 0.85;
        }
        .ag-tick {
          position: absolute;
          background: var(--ag-primary);
          border-radius: 1px;
        }
        .ag-tick.n { top: 0; left: 50%; width: 1.5px; height: 5px; transform: translateX(-50%); }
        .ag-tick.s { bottom: 0; left: 50%; width: 1.5px; height: 5px; transform: translateX(-50%); }
        .ag-tick.w { left: 0; top: 50%; width: 5px; height: 1.5px; transform: translateY(-50%); }
        .ag-tick.e { right: 0; top: 50%; width: 5px; height: 1.5px; transform: translateY(-50%); }
        .ag-corners {
          position: absolute;
          inset: -4px;
          opacity: 0;
          transition: opacity 0.2s ease, inset 0.22s ease;
        }
        .ag-ring[data-state="snap"][data-brackets="true"] .ag-corners,
        .ag-ring[data-state="card"] .ag-corners {
          opacity: 0.92;
          inset: -3px;
        }
        .ag-corner {
          position: absolute;
          width: 7px;
          height: 7px;
          border-color: var(--ag-primary);
          border-style: solid;
          border-width: 0;
          filter: drop-shadow(0 0 3px color-mix(in srgb, var(--ag-primary) 55%, transparent));
        }
        .ag-corner.tl { top: 0; left: 0; border-top-width: 1.75px; border-left-width: 1.75px; border-top-left-radius: 3px; }
        .ag-corner.tr { top: 0; right: 0; border-top-width: 1.75px; border-right-width: 1.75px; border-top-right-radius: 3px; }
        .ag-corner.bl { bottom: 0; left: 0; border-bottom-width: 1.75px; border-left-width: 1.75px; border-bottom-left-radius: 3px; }
        .ag-corner.br { bottom: 0; right: 0; border-bottom-width: 1.75px; border-right-width: 1.75px; border-bottom-right-radius: 3px; }
        .ag-glyph {
          position: absolute;
          inset: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          opacity: 0;
          transform: scale(0.75);
          transition: opacity 0.16s ease, transform 0.2s ease;
          color: var(--ag-primary);
        }
        .ag-ring[data-state="zoom"] .ag-glyph-zoom,
        .ag-ring[data-state="drag"] .ag-glyph-drag,
        .ag-ring[data-state="dragging"] .ag-glyph-drag,
        .ag-ring[data-state="disabled"] .ag-glyph-disabled {
          opacity: 1;
          transform: scale(1);
        }
        .ag-ring[data-state="dragging"] .ag-glyph-drag { transform: scale(0.86); }
        .ag-glyph-disabled { color: rgba(148, 163, 184, 0.92); }
        .ag-ext {
          position: absolute;
          top: -8px;
          right: -8px;
          width: 17px;
          height: 17px;
          border-radius: 9999px;
          background: linear-gradient(135deg, var(--ag-primary) 0%, var(--ag-secondary) 100%);
          color: #ffffff;
          font-family: -apple-system, BlinkMacSystemFont, sans-serif;
          font-size: 10px;
          font-weight: 700;
          display: flex;
          align-items: center;
          justify-content: center;
          border: 1px solid rgba(255, 255, 255, 0.45);
          box-shadow: 0 3px 10px color-mix(in srgb, var(--ag-primary) 48%, transparent);
          opacity: 0;
          transform: scale(0.5);
          transition: opacity 0.18s ease, transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1);
        }
        .ag-ring[data-external="true"] .ag-ext { opacity: 1; transform: scale(1); }
        .ag-charge-svg {
          position: fixed;
          top: 0;
          left: 0;
          width: 58px;
          height: 58px;
          margin-left: -29px;
          margin-top: -29px;
          opacity: 0;
          will-change: transform, opacity;
        }
        .ag-charge-track {
          fill: none;
          stroke: color-mix(in srgb, var(--ag-primary) 22%, transparent);
          stroke-width: 1.5;
        }
        .ag-charge-arc {
          fill: none;
          stroke: var(--ag-primary);
          stroke-width: 2;
          stroke-linecap: round;
          stroke-dasharray: 150.8;
          stroke-dashoffset: 150.8;
          filter: drop-shadow(0 0 6px var(--ag-primary));
        }
        .ag-core {
          position: fixed;
          top: 0;
          left: 0;
          border-radius: 9999px;
          background: radial-gradient(
            circle at 34% 30%,
            rgba(255, 255, 255, 0.96) 0%,
            color-mix(in srgb, var(--ag-secondary) 75%, #ffffff) 32%,
            var(--ag-primary) 100%
          );
          box-shadow:
            0 0 0 1.25px rgba(255, 255, 255, 0.92),
            0 0 11px color-mix(in srgb, var(--ag-primary) 75%, transparent),
            0 0 20px color-mix(in srgb, var(--ag-secondary) 35%, transparent);
          will-change: transform, opacity;
          opacity: 0;
        }
        .ag-core[data-light="true"] {
          box-shadow:
            0 0 0 1.35px rgba(255, 255, 255, 0.96),
            0 0 0 2.5px color-mix(in srgb, var(--ag-primary) 26%, transparent),
            0 2px 10px color-mix(in srgb, var(--ag-primary) 52%, transparent);
        }
        .ag-badge {
          position: fixed;
          top: 0;
          left: 0;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 4px 10px 4px 8px;
          border-radius: 9999px;
          font-family: "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.02em;
          line-height: 1.25;
          color: #f8fafc;
          background: linear-gradient(
            135deg,
            color-mix(in srgb, var(--ag-primary) 76%, rgba(15, 23, 42, 0.88)) 0%,
            color-mix(in srgb, var(--ag-secondary) 58%, rgba(15, 23, 42, 0.9)) 100%
          );
          backdrop-filter: blur(12px) saturate(1.4);
          -webkit-backdrop-filter: blur(12px) saturate(1.4);
          border: 1px solid rgba(255, 255, 255, 0.24);
          box-shadow:
            0 8px 22px -6px color-mix(in srgb, var(--ag-primary) 42%, rgba(15, 23, 42, 0.4)),
            inset 0 1px 0 rgba(255, 255, 255, 0.28);
          white-space: nowrap;
          opacity: 0;
          transform: translate3d(-999px, -999px, 0) scale(0.86);
          will-change: transform, opacity;
        }
        .ag-badge[data-light="true"] {
          color: color-mix(in srgb, var(--ag-primary) 78%, #0f172a);
          background: color-mix(in srgb, #ffffff 82%, var(--ag-primary) 8%);
          border: 1px solid color-mix(in srgb, var(--ag-primary) 26%, rgba(255, 255, 255, 0.8));
          box-shadow:
            0 8px 22px -8px color-mix(in srgb, var(--ag-primary) 34%, rgba(15, 23, 42, 0.16)),
            0 1px 2px rgba(15, 23, 42, 0.06),
            inset 0 1px 0 rgba(255, 255, 255, 0.85);
        }
        .ag-badge::before {
          content: "";
          width: 5px;
          height: 5px;
          border-radius: 9999px;
          flex-shrink: 0;
          background: linear-gradient(135deg, #ffffff 0%, var(--ag-secondary) 100%);
          box-shadow: 0 0 6px var(--ag-secondary);
        }
        .ag-badge[data-light="true"]::before {
          background: linear-gradient(135deg, var(--ag-primary) 0%, var(--ag-secondary) 100%);
          box-shadow: 0 0 6px color-mix(in srgb, var(--ag-primary) 55%, transparent);
        }
      </style>
      <div class="ag-layer">
        <canvas class="ag-canvas"></canvas>
        <div class="ag-ring">
          <div class="ag-ticks">
            <span class="ag-tick n"></span>
            <span class="ag-tick s"></span>
            <span class="ag-tick w"></span>
            <span class="ag-tick e"></span>
          </div>
          <div class="ag-corners">
            <span class="ag-corner tl"></span>
            <span class="ag-corner tr"></span>
            <span class="ag-corner bl"></span>
            <span class="ag-corner br"></span>
          </div>
          <div class="ag-glyph ag-glyph-zoom">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M8 3.5V12.5M3.5 8H12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
            </svg>
          </div>
          <div class="ag-glyph ag-glyph-drag">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
              <path d="M5.5 7L3 9L5.5 11M12.5 7L15 9L12.5 11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </div>
          <div class="ag-glyph ag-glyph-disabled">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path d="M3.2 10.8L10.8 3.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
            </svg>
          </div>
          <div class="ag-ext">↗</div>
        </div>
        <svg class="ag-charge-svg" viewBox="0 0 58 58">
          <circle class="ag-charge-track" cx="29" cy="29" r="24"/>
          <circle class="ag-charge-arc" cx="29" cy="29" r="24" transform="rotate(-90 29 29)"/>
        </svg>
        <div class="ag-core"></div>
        <div class="ag-badge"></div>
      </div>
    `;

    this.layerEl = this.shadow.querySelector(".ag-layer") as HTMLDivElement;
    this.canvas = this.shadow.querySelector(".ag-canvas") as HTMLCanvasElement;
    this.ctx = this.canvas.getContext("2d") as CanvasRenderingContext2D;
    this.ringEl = this.shadow.querySelector(".ag-ring") as HTMLDivElement;
    this.chargeSvgEl = this.shadow.querySelector(".ag-charge-svg") as SVGSVGElement;
    this.chargeArcEl = this.shadow.querySelector(".ag-charge-arc") as SVGCircleElement;
    this.coreEl = this.shadow.querySelector(".ag-core") as HTMLDivElement;
    this.badgeEl = this.shadow.querySelector(".ag-badge") as HTMLDivElement;

    this.syncVisualVars();
    this.resizeCanvas();
    this.buildAmbientField();
    (document.body || document.documentElement).appendChild(this.host);
  }

  private syncVisualVars(): void {
    const cs = this.options.coreSize;
    this.layerEl.style.setProperty("--ag-primary", this.options.color);
    this.layerEl.style.setProperty("--ag-secondary", this.options.secondaryColor);
    document.documentElement.style.setProperty("--ag-accent", this.options.color);
    document.documentElement.style.setProperty("--ag-secondary-accent", this.options.secondaryColor);
    document.documentElement.style.setProperty("--ag-intensity", String(this.options.intensity));
    this.coreEl.style.width = `${cs}px`;
    this.coreEl.style.height = `${cs}px`;
    this.coreEl.style.marginLeft = `${-cs * 0.5}px`;
    this.coreEl.style.marginTop = `${-cs * 0.5}px`;
    this.coreEl.dataset.light = String(this.isLight);
    this.badgeEl.dataset.light = String(this.isLight);
  }

  private hasTopLayerModal(): boolean {
    try {
      return Boolean(document.querySelector("dialog:modal"));
    } catch {
      return Boolean(document.querySelector("dialog[open]"));
    }
  }

  private syncNativeCursorVisibility(): void {
    const isActive = !this.destroyed && this.enabled;
    if (isActive !== this.enabledClassApplied) {
      document.documentElement.classList.toggle(ENABLED_CLASS, isActive);
      this.enabledClassApplied = isActive;
    }
    const levitateActive = isActive && this.options.enableCardLevitation;
    if (levitateActive !== this.levitateClassApplied) {
      document.documentElement.classList.toggle(LEVITATE_CLASS, levitateActive);
      this.levitateClassApplied = levitateActive;
    }
    const shouldHide =
      isActive &&
      this.options.hideNativeCursor &&
      this.pointer.inside &&
      !document.hidden &&
      !this.hasTopLayerModal() &&
      this.hover?.type !== "hide";
    if (shouldHide !== this.nativeHidden) {
      document.documentElement.classList.toggle(HIDE_NATIVE_CLASS, shouldHide);
      this.nativeHidden = shouldHide;
    }
  }

  private resizeCanvas(): void {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  private buildAmbientField(): void {
    this.fieldDots = [];
    const spacing = Math.round(42 / clamp(this.options.particleDensity, 0.5, 2));
    const cols = Math.ceil(this.width / spacing);
    const rows = Math.ceil(this.height / spacing);
    const ox = (this.width - (cols - 1) * spacing) * 0.5;
    const oy = (this.height - (rows - 1) * spacing) * 0.5;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const bx = ox + c * spacing;
        const by = oy + r * spacing;
        this.fieldDots.push({ bx, by, x: bx, y: by, vx: 0, vy: 0, energy: 0 });
      }
    }
  }

  private attachEvents(): void {
    window.addEventListener("pointermove", this.onPointerMove, { passive: true });
    window.addEventListener("mousemove", this.onMouseMoveFallback, { passive: true });
    window.addEventListener("pointerdown", this.onPointerDown, { passive: true });
    window.addEventListener("pointerup", this.onPointerUp, { passive: true });
    window.addEventListener("pointercancel", this.onPointerUp, { passive: true });
    document.documentElement.addEventListener("pointerleave", this.onDocumentPointerLeave, { passive: true });
    document.documentElement.addEventListener("pointerenter", this.onPointerEnter, { passive: true });
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    window.addEventListener("blur", this.onPointerLeave, { passive: true });
    window.addEventListener("pagehide", this.onPointerLeave, { passive: true });
    window.addEventListener("pageshow", this.onPageShow, { passive: true });
    window.addEventListener("close", this.onDialogClose, true);
    document.addEventListener("focusin", this.onFocusChange, true);
    document.addEventListener("focusout", this.onFocusChange, true);
    window.addEventListener("scroll", this.onScroll, { passive: true, capture: true });
    window.addEventListener("resize", this.onResize, { passive: true });

    if (window.matchMedia) {
      this.mql = window.matchMedia("(prefers-color-scheme: dark)");
      this.mql.addEventListener?.("change", this.onColorSchemeChange);
    }
    // 主题切换只改 data-theme 属性、不触发系统配色事件，单独监听以即时重判明暗。
    if (typeof MutationObserver !== "undefined") {
      this.themeObserver = new MutationObserver(this.onColorSchemeChange);
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
  }

  private detachEvents(): void {
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("mousemove", this.onMouseMoveFallback);
    window.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    document.documentElement.removeEventListener("pointerleave", this.onDocumentPointerLeave);
    document.documentElement.removeEventListener("pointerenter", this.onPointerEnter);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    window.removeEventListener("blur", this.onPointerLeave);
    window.removeEventListener("pagehide", this.onPointerLeave);
    window.removeEventListener("pageshow", this.onPageShow);
    window.removeEventListener("close", this.onDialogClose, true);
    document.removeEventListener("focusin", this.onFocusChange, true);
    document.removeEventListener("focusout", this.onFocusChange, true);
    window.removeEventListener("scroll", this.onScroll, true);
    window.removeEventListener("resize", this.onResize);
    if (this.scrollRehitTimer !== null) {
      window.clearTimeout(this.scrollRehitTimer);
      this.scrollRehitTimer = null;
    }
    this.mql?.removeEventListener?.("change", this.onColorSchemeChange);
    this.themeObserver?.disconnect();
    this.themeObserver = null;
  }

  private emitTelemetry(awake: boolean): void {
    this.options.onTelemetry?.({
      state: this.currentState,
      speed: Math.round(this.pointer.speed * 60),
      awake,
      mode: this.options.mode,
      feel: this.options.feel,
    });
  }

  private wake(): void {
    this.idleFrames = 0;
    if (!this.isAwake && !this.destroyed) {
      this.isAwake = true;
      this.lastTime = performance.now();
      this.emitTelemetry(true);
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  private onColorSchemeChange = (): void => {
    if (this.options.theme === "auto") {
      this.isLight = this.resolveIsLight();
      this.syncVisualVars();
    }
  };

  private onResize = (): void => {
    this.resizeCanvas();
    this.buildAmbientField();
    this.wake();
  };

  private onFocusChange = (): void => {
    if (!this.enabled || !this.activeSurfaceEl) return;
    const st = this.surfaceMap.get(this.activeSurfaceEl);
    if (!st) return;
    if (hasFocusedEditable(this.activeSurfaceEl)) {
      // 点击或 Tab 聚焦卡片内输入框时立即平滑归零 3D 倾角，无需等待下一次鼠标移动
      st.trx = 0;
      st.try = 0;
      st.tlift = 0;
      this.wake();
    }
  };

  private rehitUnderPointer(): void {
    if (this.destroyed || !this.enabled || !this.pointer.inside || this.pointer.down) return;
    if (!isPointerInsideViewport(this.pointer.x, this.pointer.y, this.width, this.height)) return;
    const target = document.elementFromPoint(this.pointer.x, this.pointer.y);
    if (!target) return;
    const prevEl = this.hover?.el ?? null;
    const nextHover = this.inspectTarget(target, this.pointer.x, this.pointer.y);
    if (prevEl && prevEl !== nextHover?.el && this.magneticMap.has(prevEl)) {
      const st = this.magneticMap.get(prevEl)!;
      st.tx = 0;
      st.ty = 0;
    }
    this.hover = nextHover;
    this.snapLeaveAt = 0;
    this.updateActiveSurface(target, this.pointer.x, this.pointer.y);
    this.syncNativeCursorVisibility();
    this.wake();
  }

  private onScroll = (): void => {
    if (!this.enabled) return;
    if (this.hover && this.hover.type !== "drag") {
      this.hover = null;
      this.snapLeaveAt = 0;
    }
    this.releaseAllMagnetic();
    this.releaseActiveSurface();
    this.pointer.scrollKick = clamp(this.pointer.scrollKick + 0.55, 0, 1);
    if (this.scrollRehitTimer !== null) {
      window.clearTimeout(this.scrollRehitTimer);
    }
    this.scrollRehitTimer = window.setTimeout(() => {
      this.scrollRehitTimer = null;
      this.rehitUnderPointer();
    }, 75);
    this.wake();
  };

  private onVisibilityChange = (): void => {
    if (document.hidden) {
      this.onPointerLeave();
    } else {
      this.syncNativeCursorVisibility();
    }
  };

  private onPageShow = (): void => {
    this.resizeCanvas();
    this.buildAmbientField();
    if (this.options.theme === "auto") {
      this.isLight = this.resolveIsLight();
      this.syncVisualVars();
    }
    this.syncNativeCursorVisibility();
    this.wake();
  };

  private onDialogClose = (): void => {
    // 弹窗关闭后在下一微任务重新评估 Top Layer 与系统指针状态
    queueMicrotask(() => {
      if (this.destroyed) return;
      if (this.hover && !this.hover.el.isConnected) {
        this.hover = null;
      }
      this.syncNativeCursorVisibility();
      this.wake();
    });
  };

  public onRouteChange(): void {
    this.hover = null;
    this.snapLeaveAt = 0;
    this.textSelecting = false;
    if (this.scrollRehitTimer !== null) {
      window.clearTimeout(this.scrollRehitTimer);
      this.scrollRehitTimer = null;
    }
    this.pointer.down = false;
    this.pointer.charge = 0;
    this.pointer.allowVortex = false;
    this.trail.length = 0;
    this.releaseAllMagnetic();
    this.clearAllSurfacesImmediate();
    if (this.options.theme === "auto") {
      this.isLight = this.resolveIsLight();
      this.syncVisualVars();
    }
    this.syncNativeCursorVisibility();
    this.wake();
  }

  private onDocumentPointerLeave = (e: PointerEvent): void => {
    // 过滤 Edge/Chromium 在页面内点击切换状态、重渲染或经过滑块/滚动条时误触发的假 pointerleave
    if (e.relatedTarget !== null) return;
    if (isPointerInsideViewport(e.clientX, e.clientY, this.width, this.height)) return;
    this.onPointerLeave();
  };

  private onPointerEnter = (e: PointerEvent): void => {
    if (!this.enabled || e.pointerType === "touch" || e.pointerType === "pen") return;
    this.pointer.x = this.pointer.prevX = this.core.x = e.clientX;
    this.pointer.y = this.pointer.prevY = this.core.y = e.clientY;
    this.ring.x.v = e.clientX;
    this.ring.y.v = e.clientY;
    this.ring.x.vel = 0;
    this.ring.y.vel = 0;
    this.pointer.inside = true;
    this.syncNativeCursorVisibility();
    this.wake();
  };

  private onPointerLeave = (): void => {
    this.pointer.inside = false;
    this.pointer.down = false;
    this.pointer.charge = 0;
    this.textSelecting = false;
    this.hover = null;
    this.snapLeaveAt = 0;
    this.trail.length = 0;
    if (this.scrollRehitTimer !== null) {
      window.clearTimeout(this.scrollRehitTimer);
      this.scrollRehitTimer = null;
    }
    this.releaseAllMagnetic();
    this.releaseActiveSurface();
    this.syncNativeCursorVisibility();
    this.wake();
  };

  private inspectTarget(rawTarget: EventTarget | null, clientX: number, clientY: number): HoverState | null {
    if (!(rawTarget instanceof Element)) return null;
    if (rawTarget === document.documentElement || rawTarget === document.body) return null;

    // 原生 showModal() 弹窗位于浏览器 Top Layer（高于任何 z-index），自动退让给系统原生指针
    const modalDialog = rawTarget.closest("dialog[open]") as HTMLElement | null;
    if (modalDialog) {
      return { type: "hide", el: modalDialog, label: "" };
    }

    const disabledEl = rawTarget.closest(DISABLED_SELECTOR) as HTMLElement | null;
    if (disabledEl) {
      return { type: "disabled", el: disabledEl, label: disabledEl.getAttribute("data-ag-label") ?? "" };
    }

    // 1. 优先识别显式控件指令（但不让外层卡片截断内部按钮/链接的精准吸附）
    const explicit = rawTarget.closest("[data-ag-cursor], [data-ag-magnetic], [data-ag-zoom]") as HTMLElement | null;
    if (explicit) {
      const modeAttr = explicit.getAttribute("data-ag-cursor");
      const label = explicit.getAttribute("data-ag-label") ?? "";
      const isExt = explicit.tagName === "A" && explicit.getAttribute("target") === "_blank";
      if (modeAttr === "hide" || modeAttr === "native") return { type: "hide", el: explicit, label: "" };
      if (modeAttr === "zoom" || explicit.hasAttribute("data-ag-zoom")) return { type: "zoom", el: explicit, label };
      if (modeAttr === "drag") return { type: "drag", el: explicit, label };
      if (modeAttr === "text") return { type: "text", el: explicit, label, beamH: measureTextBeamHeight(explicit) };
      if (modeAttr === "card") return { type: "card", el: explicit, label };
      if (explicit.hasAttribute("data-ag-magnetic") || modeAttr === "magnetic") {
        return {
          type: "snap",
          el: explicit,
          label,
          magnetic: true,
          external: isExt,
          borderRadius: this.readBorderRadius(explicit),
        };
      }
      if (modeAttr === "pointer") return { type: "pointer", el: explicit, label, external: isExt };
    }

    if (!this.options.autoDetectElements) return null;
    if (rawTarget.tagName === "IFRAME") return { type: "hide", el: rawTarget as HTMLElement, label: "" };

    const draggable = rawTarget.closest('[draggable="true"]') as HTMLElement | null;
    if (draggable) {
      return { type: "drag", el: draggable, label: draggable.getAttribute("data-ag-label") ?? "" };
    }

    const textInput = rawTarget.closest(TEXT_INPUT_SELECTOR) as HTMLElement | null;
    if (textInput) {
      return { type: "text", el: textInput, label: "", beamH: measureTextBeamHeight(textInput) };
    }

    const interactive = rawTarget.closest(INTERACTIVE_SELECTOR) as HTMLElement | null;
    if (interactive && !interactive.hasAttribute("data-ag-tilt")) {
      if (interactive.matches('input[type="range"]')) {
        return { type: "drag", el: interactive, label: "" };
      }
      const rect = interactive.getBoundingClientRect();
      const isExt = interactive.tagName === "A" && interactive.getAttribute("target") === "_blank";
      const label = interactive.getAttribute("data-ag-label") ?? "";
      if (rect.width > 12 && rect.height > 12 && rect.width <= 260 && rect.height <= 74) {
        return {
          type: "snap",
          el: interactive,
          label,
          magnetic: interactive.hasAttribute("data-ag-magnetic"),
          external: isExt,
          borderRadius: this.readBorderRadius(interactive),
        };
      }
      return { type: "pointer", el: interactive, label, external: isExt };
    }

    const textHost = rawTarget.closest(TEXT_CONTENT_SELECTOR);
    if (textHost && isPointOverActualText(clientX, clientY, textHost)) {
      return { type: "text", el: rawTarget as HTMLElement, label: "", beamH: measureTextBeamHeight(rawTarget) };
    }

    // 悬停在任意卡片空白区（非内部按钮/文字）且开启微重力悬浮时，展示卡片微角标与智能微标
    if (this.options.enableCardLevitation) {
      const cardSurface = this.findCardSurface(rawTarget);
      if (cardSurface) {
        return { type: "card", el: cardSurface, label: extractCardBadge(cardSurface) };
      }
    }

    return null;
  }

  private findCardSurface(rawTarget: EventTarget | null): HTMLElement | null {
    if (!(rawTarget instanceof Element)) return null;
    if (rawTarget.closest("dialog, header.shell-header, footer.shell-footer, nav, [data-ag-no-levitate]")) {
      return null;
    }
    let candidate = rawTarget.closest(AUTO_CARD_SELECTOR) as HTMLElement | null;
    while (candidate) {
      if (candidate.closest("dialog, header.shell-header, footer.shell-footer, nav, [data-ag-no-levitate]")) {
        return null;
      }
      if (!candidate.matches("main, .app-shell, .main")) {
        const rect = candidate.getBoundingClientRect();
        const isExplicit = candidate.hasAttribute("data-ag-tilt") || candidate.hasAttribute("data-ag-spotlight");
        const sizeOk = rect.width >= 120 && rect.height >= 56 && (isExplicit || rect.height <= 960);
        if (sizeOk && isStyledCardSurface(candidate)) {
          return candidate;
        }
      }
      candidate = candidate.parentElement?.closest(AUTO_CARD_SELECTOR) as HTMLElement | null;
    }
    return null;
  }

  private releaseActiveSurface(): void {
    if (this.activeSurfaceEl) {
      const st = this.surfaceMap.get(this.activeSurfaceEl);
      if (st) {
        st.trx = 0;
        st.try = 0;
        st.tlift = 0;
        st.tspot = 0;
        st.active = false;
      }
      this.activeSurfaceEl = null;
    }
  }

  private clearAllSurfacesImmediate(): void {
    for (const [el] of this.surfaceMap) {
      el.style.transform = "";
      el.style.setProperty("--ag-spot-opacity", "0");
      el.removeAttribute("data-ag-surface");
    }
    this.surfaceMap.clear();
    this.activeSurfaceEl = null;
  }

  private updateActiveSurface(rawTarget: EventTarget | null, clientX: number, clientY: number): void {
    if (!this.options.enableCardLevitation) {
      this.releaseActiveSurface();
      return;
    }

    const surface = this.findCardSurface(rawTarget);

    if (this.activeSurfaceEl && this.activeSurfaceEl !== surface) {
      this.releaseActiveSurface();
    }

    if (!surface) return;

    const r = surface.getBoundingClientRect();
    const lx = clientX - r.left;
    const ly = clientY - r.top;
    let st = this.surfaceMap.get(surface);
    if (!st) {
      st = { rx: 0, ry: 0, lift: 0, spot: 0, trx: 0, try: 0, tlift: 0, tspot: 0, mx: lx, my: ly, active: true };
      this.surfaceMap.set(surface, st);
    }

    surface.setAttribute("data-ag-surface", "active");
    st.mx = lx;
    st.my = ly;
    st.tspot = 1;
    st.active = true;

    // 卡片内表单聚焦或正在拖拽框选文字时暂停 3D 倾角，仅保留静谧聚光灯，避免打字/选字晃动
    const wantsTilt = this.options.tiltCards && !this.textSelecting && !hasFocusedEditable(surface);
    if (wantsTilt) {
      const maxDeg = parseFloat(surface.getAttribute("data-ag-tilt-max") ?? "") || DEFAULT_CARD_TILT_DEG;
      const { rotateX, rotateY, liftY } = computeCardTilt(lx, ly, r.width, r.height, maxDeg);
      st.trx = rotateX;
      st.try = rotateY;
      st.tlift = liftY;
    } else {
      st.trx = 0;
      st.try = 0;
      st.tlift = 0;
    }

    this.activeSurfaceEl = surface;
  }

  private readBorderRadius(el: HTMLElement): number {
    if (this.hover?.el === el && this.hover.borderRadius !== undefined) {
      return this.hover.borderRadius;
    }
    try {
      return parseFloat(getComputedStyle(el).borderTopLeftRadius) || 10;
    } catch {
      return 10;
    }
  }

  private releaseAllMagnetic(): void {
    for (const [, st] of this.magneticMap) {
      st.tx = 0;
      st.ty = 0;
    }
  }

  private onMouseMoveFallback = (e: MouseEvent): void => {
    if (!this.enabled || this.pointer.inside) return;
    this.pointer.x = this.pointer.prevX = this.core.x = e.clientX;
    this.pointer.y = this.pointer.prevY = this.core.y = e.clientY;
    this.ring.x.v = e.clientX;
    this.ring.y.v = e.clientY;
    this.ring.x.vel = 0;
    this.ring.y.vel = 0;
    this.pointer.inside = true;
    this.hover = this.inspectTarget(e.target, e.clientX, e.clientY);
    this.syncNativeCursorVisibility();
    this.wake();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.enabled || e.pointerType === "touch" || e.pointerType === "pen") return;
    if (!this.pointer.inside) {
      this.pointer.x = this.pointer.prevX = this.core.x = e.clientX;
      this.pointer.y = this.pointer.prevY = this.core.y = e.clientY;
      this.ring.x.v = e.clientX;
      this.ring.y.v = e.clientY;
      this.ring.x.vel = 0;
      this.ring.y.vel = 0;
      this.pointer.inside = true;
    }
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;

    if (this.pointer.down) {
      const dragDist = Math.hypot(e.clientX - this.pointer.downX, e.clientY - this.pointer.downY);
      const hasSelection = Boolean(window.getSelection?.()?.toString().length);
      if (hasSelection && dragDist > 4) {
        this.textSelecting = true;
      }
      if (this.pointer.allowVortex && (dragDist > 16 || hasSelection)) {
        this.pointer.allowVortex = false;
      }
    }

    const nextHover = this.textSelecting
      ? {
          type: "text" as const,
          el: (e.target instanceof HTMLElement ? e.target : document.body),
          label: "",
          beamH: this.hover?.beamH ?? (e.target instanceof Element ? measureTextBeamHeight(e.target) : 22),
        }
      : this.inspectTarget(e.target, e.clientX, e.clientY);
    const prevEl = this.hover?.el ?? null;
    const nextEl = nextHover?.el ?? null;

    if (prevEl !== nextEl) {
      if (prevEl && this.magneticMap.has(prevEl)) {
        const st = this.magneticMap.get(prevEl)!;
        st.tx = 0;
        st.ty = 0;
      }
    }

    // 独立更新卡片聚光灯 / 3D 微倾角，不阻塞卡片内部按钮的精准吸附
    this.updateActiveSurface(e.target, e.clientX, e.clientY);

    // 离开按钮进入微小空隙时保留 40ms 缓冲，使横向划过一排按钮/标签时无缝滑移不闪圆
    if (nextHover === null && this.hover?.type === "snap" && this.hover.el.isConnected) {
      if (this.snapLeaveAt === 0) {
        this.snapLeaveAt = performance.now();
      }
    } else {
      this.snapLeaveAt = 0;
      this.hover = nextHover;
    }
    this.syncNativeCursorVisibility();

    if (this.options.magneticPull && nextHover?.magnetic) {
      const el = nextHover.el;
      let st = this.magneticMap.get(el);
      if (!st) {
        st = { tx: 0, ty: 0, sx: createSpring(0), sy: createSpring(0) };
        this.magneticMap.set(el, st);
      }
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width * 0.5 - st.sx.v;
      const cy = r.top + r.height * 0.5 - st.sy.v;
      const strength = parseFloat(el.getAttribute("data-ag-magnetic") ?? "") || 0.24;
      st.tx = clamp((e.clientX - cx) * strength, -18, 18);
      st.ty = clamp((e.clientY - cy) * strength, -14, 14);
    }

    this.wake();
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.enabled || e.pointerType === "touch" || e.pointerType === "pen" || e.button !== 0) return;
    if (!this.pointer.inside) {
      this.pointer.x = this.pointer.prevX = this.core.x = e.clientX;
      this.pointer.y = this.pointer.prevY = this.core.y = e.clientY;
      this.ring.x.v = e.clientX;
      this.ring.y.v = e.clientY;
      this.pointer.inside = true;
      this.hover = this.inspectTarget(e.target, e.clientX, e.clientY);
      this.syncNativeCursorVisibility();
    }
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;
    this.pointer.down = true;
    this.pointer.downAt = performance.now();
    this.pointer.downX = e.clientX;
    this.pointer.downY = e.clientY;
    this.pointer.peakFlashed = false;
    this.textSelecting = this.hover?.type === "text";

    if (this.hover?.type === "snap") {
      this.pointer.snapBounce = 1;
    }

    const blockedForVortex =
      this.hover !== null &&
      (this.hover.type === "text" ||
        this.hover.type === "snap" ||
        this.hover.type === "drag" ||
        this.hover.type === "disabled" ||
        this.hover.type === "hide");

    this.pointer.allowVortex = Boolean(
      this.options.enableVortex && this.options.mode !== "minimal" && !blockedForVortex,
    );

    if (this.hover?.type === "snap") {
      // 按钮/链接采用紧凑清脆微涟漪，避免大波纹干扰表单与工具栏
      this.pulse(e.clientX, e.clientY, 0.28, false);
    } else if (this.hover?.type !== "disabled" && this.hover?.type !== "text" && this.hover?.type !== "hide") {
      this.pulse(e.clientX, e.clientY, 0.72, false);
    }
    this.wake();
  };

  private onPointerUp = (): void => {
    if (!this.pointer.down) return;
    const heldMs = performance.now() - this.pointer.downAt;
    if (this.pointer.allowVortex && heldMs > 200 && this.pointer.charge > 0.1) {
      const power = 1 + this.pointer.charge * 1.5;
      this.pulse(this.pointer.x, this.pointer.y, power, true);
      if (this.options.enableParticles) {
        const count = Math.round(16 + this.pointer.charge * 20);
        for (let i = 0; i < count; i++) {
          this.spawnParticle(this.pointer.x, this.pointer.y, 0, 0, true);
        }
      }
      for (let i = 0; i < this.fieldDots.length; i++) {
        const n = this.fieldDots[i];
        const dx = n.x - this.pointer.x;
        const dy = n.y - this.pointer.y;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist < 200) {
          const push = (1 - dist / 200) * (10 + this.pointer.charge * 16);
          n.vx += (dx / dist) * push;
          n.vy += (dy / dist) * push;
          n.energy = 1;
        }
      }
    }
    this.pointer.down = false;
    this.pointer.allowVortex = false;
    if (this.textSelecting) {
      this.textSelecting = false;
      queueMicrotask(() => this.rehitUnderPointer());
    }
    this.wake();
  };

  private spawnParticle(x: number, y: number, vx: number, vy: number, burst: boolean): void {
    if (this.particles.length > 150) return;
    const angle = Math.random() * Math.PI * 2;
    const spd = burst ? 1.8 + Math.random() * 4.2 : 0.15 + Math.random() * 0.5;
    this.particles.push({
      x,
      y,
      vx: burst ? Math.cos(angle) * spd : -vx * 0.08 + (Math.random() - 0.5) * 0.5,
      vy: burst ? Math.sin(angle) * spd : -vy * 0.08 - 0.28 - Math.random() * 0.35,
      size: burst ? 1.7 + Math.random() * 2.1 : 1.1 + Math.random() * 1.4,
      life: 1,
      decay: burst ? 0.019 + Math.random() * 0.014 : 0.024 + Math.random() * 0.018,
      secondary: Math.random() > 0.45,
    });
  }

  public pulse(x?: number, y?: number, power = 1, harmonic = false): void {
    if (!this.enabled) return;
    const px = x ?? this.pointer.x;
    const py = y ?? this.pointer.y;
    this.shockwaves.push({
      x: px,
      y: py,
      r: 6,
      maxR: 92 + power * 115,
      speed: 4.6 + power * 3.1,
      alpha: 0.72,
      power,
      secondary: false,
    });
    if (harmonic) {
      this.delayedPulses.push({ due: performance.now() + 75, x: px, y: py, power: power * 0.68 });
    }
    this.wake();
  }

  private tick = (now: number): void => {
    if (this.destroyed) return;
    const dt = Math.min((now - this.lastTime) / 16.6667, 2.2);
    this.lastTime = now;

    const ptr = this.pointer;
    const ring = this.ring;
    const core = this.core;
    const feel = this.feel;

    for (let i = this.delayedPulses.length - 1; i >= 0; i--) {
      if (now >= this.delayedPulses[i].due) {
        const dp = this.delayedPulses.splice(i, 1)[0];
        this.shockwaves.push({
          x: dp.x,
          y: dp.y,
          r: 4,
          maxR: 80 + dp.power * 95,
          speed: 4.0 + dp.power * 2.4,
          alpha: 0.48,
          power: dp.power,
          secondary: true,
        });
      }
    }

    const dvx = ptr.x - ptr.prevX;
    const dvy = ptr.y - ptr.prevY;
    ptr.vx += (dvx - ptr.vx) * 0.4;
    ptr.vy += (dvy - ptr.vy) * 0.4;
    ptr.prevX = ptr.x;
    ptr.prevY = ptr.y;
    ptr.speed = Math.hypot(ptr.vx, ptr.vy);
    ptr.scrollKick *= Math.pow(0.84, dt);
    ptr.snapBounce *= Math.pow(0.78, dt);

    if (ptr.down && ptr.allowVortex && ptr.inside) {
      const held = Math.max(0, now - ptr.downAt - 160);
      ptr.charge = clamp(held / 720, 0, 1);
      if (ptr.charge >= 0.99 && !ptr.peakFlashed) {
        ptr.peakFlashed = true;
        this.shockwaves.push({
          x: core.x,
          y: core.y,
          r: 18,
          maxR: 56,
          speed: 3.4,
          alpha: 0.62,
          power: 0.4,
          secondary: true,
        });
      }
    } else {
      ptr.charge += (0 - ptr.charge) * 0.22 * dt;
    }

    if (this.enabled && this.options.enableParticles && ptr.inside && this.options.mode !== "minimal") {
      const speedThreshold = this.options.mode === "orbit" ? 1.0 : 5.2;
      if (ptr.speed > speedThreshold) {
        this.spawnParticle(ptr.x, ptr.y, ptr.vx, ptr.vy, false);
      }
      if (ptr.speed > 1.2 && !this.textSelecting) {
        const prevPt = this.trail[this.trail.length - 1];
        if (!prevPt || Math.hypot(ptr.x - prevPt.x, ptr.y - prevPt.y) > 2.5) {
          this.trail.push({ x: ptr.x, y: ptr.y, life: 1 });
          if (this.trail.length > 14) {
            this.trail.shift();
          }
        }
      }
    }
    for (let i = this.trail.length - 1; i >= 0; i--) {
      this.trail[i].life -= 0.095 * dt;
      if (this.trail[i].life <= 0) {
        this.trail.splice(i, 1);
      }
    }

    let magneticActive = false;
    for (const [el, st] of this.magneticMap) {
      stepSpring(st.sx, st.tx, feel.magStiff, feel.magDamp, dt);
      stepSpring(st.sy, st.ty, feel.magStiff, feel.magDamp, dt);
      const moving =
        Math.abs(st.sx.v) > 0.05 ||
        Math.abs(st.sy.v) > 0.05 ||
        Math.abs(st.sx.vel) > 0.04 ||
        Math.abs(st.sy.vel) > 0.04 ||
        Math.abs(st.tx) > 0.05 ||
        Math.abs(st.ty) > 0.05;
      if (moving) {
        el.style.transform = `translate3d(${st.sx.v.toFixed(2)}px, ${st.sy.v.toFixed(2)}px, 0)`;
        magneticActive = true;
      } else {
        el.style.transform = "";
        this.magneticMap.delete(el);
      }
    }

    // 120fps 平滑驱动所有活跃与离场卡片的 3D 倾角与聚光灯（彻底消除离开时的生硬回弹）
    let surfaceMoving = false;
    const surfLerp = clamp(0.18 * dt, 0.05, 0.45);
    const spotLerp = clamp(0.2 * dt, 0.05, 0.5);
    for (const [el, st] of this.surfaceMap) {
      if (!el.isConnected) {
        this.surfaceMap.delete(el);
        if (this.activeSurfaceEl === el) this.activeSurfaceEl = null;
        continue;
      }
      st.rx += (st.trx - st.rx) * surfLerp;
      st.ry += (st.try - st.ry) * surfLerp;
      st.lift += (st.tlift - st.lift) * surfLerp;
      st.spot += (st.tspot - st.spot) * spotLerp;

      el.style.setProperty("--ag-mx", `${st.mx.toFixed(1)}px`);
      el.style.setProperty("--ag-my", `${st.my.toFixed(1)}px`);
      el.style.setProperty("--ag-spot-opacity", st.spot.toFixed(3));

      const hasTilt = Math.abs(st.rx) > 0.02 || Math.abs(st.ry) > 0.02 || Math.abs(st.lift) > 0.04;
      if (hasTilt) {
        el.style.transform = `perspective(900px) rotateX(${st.rx.toFixed(2)}deg) rotateY(${st.ry.toFixed(2)}deg) translateY(${st.lift.toFixed(2)}px)`;
      } else {
        el.style.transform = "";
      }

      const settling =
        Math.abs(st.trx - st.rx) > 0.02 ||
        Math.abs(st.try - st.ry) > 0.02 ||
        Math.abs(st.tlift - st.lift) > 0.04 ||
        Math.abs(st.tspot - st.spot) > 0.01;

      if (settling) {
        surfaceMoving = true;
      } else if (!st.active && !hasTilt && st.spot < 0.01) {
        el.style.transform = "";
        el.style.setProperty("--ag-spot-opacity", "0");
        el.removeAttribute("data-ag-surface");
        this.surfaceMap.delete(el);
      }
    }

    // 路由切换、弹窗关闭或 40ms 缝隙防抖超时后释放旧悬停态
    if (this.hover && (!this.hover.el.isConnected || (this.snapLeaveAt > 0 && now - this.snapLeaveAt > 40))) {
      this.hover = null;
      this.snapLeaveAt = 0;
      this.syncNativeCursorVisibility();
    }

    const hiddenByTarget = this.hover?.type === "hide" || this.hasTopLayerModal();
    const showCursor = this.enabled && ptr.inside && !document.hidden && !hiddenByTarget;
    if (hiddenByTarget !== this.lastHiddenByTarget) {
      this.lastHiddenByTarget = hiddenByTarget;
      this.syncNativeCursorVisibility();
    }

    // 1:1 零延迟锁死真实指针坐标，保证高速点击小控件毫无迟滞
    core.x = ptr.x;
    core.y = ptr.y;

    let targetX = ptr.x;
    let targetY = ptr.y;
    let targetW = this.options.ringSize;
    let targetH = this.options.ringSize;
    let targetR = this.options.ringSize * 0.5;
    let targetRot = 0;
    let targetSX = 1;
    let targetSY = 1;
    let targetCoreOpacity = showCursor ? 1 : 0;
    const targetRingOpacity = showCursor ? 1 : 0;
    let ringState = "default";
    let isExternal = false;
    let showBrackets = false;

    if (ptr.charge > 0.06) {
      ringState = "vortex";
      const shrink = this.options.ringSize - ptr.charge * 12;
      targetW = shrink;
      targetH = shrink;
      targetR = shrink * 0.5;
      targetRot = (now * 0.25) % 360;
    } else if (this.hover?.type === "disabled") {
      ringState = "disabled";
      targetW = 28;
      targetH = 28;
      targetR = 14;
      targetCoreOpacity = 0;
    } else if (this.hover?.type === "snap" && this.hover.el.isConnected) {
      ringState = "snap";
      isExternal = Boolean(this.hover.external);
      const rect = this.hover.el.getBoundingClientRect();
      const br = this.hover.borderRadius ?? 10;
      const bouncePad = ptr.snapBounce * 4;
      const isCompactControl = rect.width < 36 || rect.height < 26;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      // 液态微倾偏置：贴合框朝光标轻度倾斜（不挪动真实按钮，保证点击精准）
      const leanX = isCompactControl ? 0 : clamp((ptr.x - cx) * 0.12, -8, 8);
      const leanY = isCompactControl ? 0 : clamp((ptr.y - cy) * 0.14, -5, 5);
      showBrackets = !isCompactControl;
      targetX = cx + leanX;
      targetY = cy + leanY;
      targetW = rect.width + (isCompactControl ? 10 : 8) + bouncePad;
      targetH = rect.height + (isCompactControl ? 10 : 8) + bouncePad;
      targetR = isCompactControl ? Math.max(targetW, targetH) * 0.5 : Math.min(br + 4, Math.min(targetW, targetH) * 0.5);
      targetCoreOpacity = showCursor ? 0.85 : 0;
    } else if (this.hover?.type === "text") {
      ringState = "text";
      targetW = 2.5;
      targetH = this.hover.beamH ?? 22;
      targetR = 3;
      targetRot = clamp(ptr.vx * 1.2, -12, 12);
      targetCoreOpacity = 0;
    } else if (this.hover?.type === "drag") {
      ringState = ptr.down ? "dragging" : "drag";
      const sz = ptr.down ? this.options.ringSize * 1.15 : this.options.ringSize * 1.38;
      targetW = sz;
      targetH = sz;
      targetR = sz * 0.5;
      targetCoreOpacity = showCursor ? 0.75 : 0;
    } else if (this.hover?.type === "zoom") {
      ringState = "zoom";
      targetW = this.options.ringSize * 1.56;
      targetH = this.options.ringSize * 1.56;
      targetR = targetW * 0.5;
      targetCoreOpacity = 0;
    } else if (this.hover?.type === "card") {
      ringState = "card";
      targetW = this.options.ringSize * 1.32;
      targetH = this.options.ringSize * 1.32;
      targetR = 14;
    } else if (this.hover?.type === "pointer") {
      ringState = "hover";
      isExternal = Boolean(this.hover.external);
      targetW = this.options.ringSize * 1.36;
      targetH = this.options.ringSize * 1.36;
      targetR = targetW * 0.5;
    } else {
      if (this.options.style === "dot") {
        targetW = Math.round(this.options.ringSize * 0.48);
        targetH = targetW;
        targetR = targetW * 0.5;
      }
      const stretch = clamp(ptr.speed * feel.stretchGain, 0, 0.42);
      targetSX = 1 + stretch;
      targetSY = 1 / Math.sqrt(targetSX);
      if (ptr.speed > 0.8) {
        ptr.travelAngle = Math.atan2(ptr.vy, ptr.vx) * (180 / Math.PI);
      }
      // 减速停止时保持当前运动轴角平滑舒展为正圆，不再突兀旋回 0°
      targetRot = ptr.travelAngle;
    }

    // 进入非拉伸几何态（贴合按钮/卡片/禁用/取景）瞬间归零旋转角，避免方框斜着旋转变形
    if (ringState !== this.lastRingState && ringState !== "default" && ringState !== "text" && ringState !== "vortex") {
      ring.rotation = 0;
      targetRot = 0;
    }
    this.lastRingState = ringState;

    if (ptr.down && ptr.charge <= 0.06 && ringState !== "snap" && ringState !== "dragging") {
      targetSX *= 0.86;
      targetSY *= 0.86;
    }

    // 不同交互态匹配最优弹簧参数（text 态高刚度无过冲保证字符间精准落点）
    const { stiff: posStiff, damp: posDamp } = resolveRingSpring(ringState, feel);
    stepSpring(ring.x, targetX, posStiff, posDamp, dt);
    stepSpring(ring.y, targetY, posStiff, posDamp, dt);
    stepSpring(ring.w, targetW, feel.sizeStiff, feel.sizeDamp, dt);
    stepSpring(ring.h, targetH, feel.sizeStiff, feel.sizeDamp, dt);
    stepSpring(ring.radius, targetR, feel.sizeStiff, feel.sizeDamp, dt);

    const opacityLerp = showCursor ? 0.45 : 0.25;
    ring.scaleX += (targetSX - ring.scaleX) * 0.24 * dt;
    ring.scaleY += (targetSY - ring.scaleY) * 0.24 * dt;
    ring.opacity += (targetRingOpacity - ring.opacity) * opacityLerp * dt;
    core.opacity += (targetCoreOpacity - core.opacity) * opacityLerp * dt;
    core.scale += ((ptr.down ? (ptr.charge > 0.06 ? 1.15 + ptr.charge * 0.8 : 0.78) : 1) - core.scale) * 0.26 * dt;

    let dRot = targetRot - ring.rotation;
    while (dRot > 180) dRot -= 360;
    while (dRot < -180) dRot += 360;
    ring.rotation += dRot * 0.24 * dt;

    // 高速扫过页面时自动抑制卡片微标闪现；减速/停驻时先量尺寸再写样式，避免帧内强制重排
    const suppressCardBadge = this.hover?.type === "card" && ptr.speed > 12;
    const label = showCursor && !suppressCardBadge && this.hover?.label ? this.hover.label : "";
    const targetBadgeOpacity = label ? 1 : 0;
    const targetBadgeScale = label ? 1 : 0.9;
    if (label && this.badgeEl.textContent !== label) {
      this.badgeEl.textContent = label;
      const bw = this.badgeEl.offsetWidth;
      const bh = this.badgeEl.offsetHeight;
      if (bw > 0) this.badge.w = bw;
      if (bh > 0) this.badge.h = bh;
    }

    const safeW = Math.max(2, ring.w.v);
    const safeH = Math.max(2, ring.h.v);
    const safeR = Math.max(0, ring.radius.v);

    this.ringEl.dataset.state = ringState;
    this.ringEl.dataset.style = this.options.style;
    this.ringEl.dataset.external = String(isExternal);
    this.ringEl.dataset.brackets = String(showBrackets);
    this.ringEl.style.opacity = ring.opacity.toFixed(3);
    this.ringEl.style.width = `${safeW.toFixed(1)}px`;
    this.ringEl.style.height = `${safeH.toFixed(1)}px`;
    this.ringEl.style.borderRadius = `${safeR.toFixed(1)}px`;
    this.ringEl.style.transform =
      `translate3d(${(ring.x.v - safeW * 0.5).toFixed(2)}px, ${(ring.y.v - safeH * 0.5).toFixed(2)}px, 0) ` +
      `rotate(${ring.rotation.toFixed(2)}deg) scale(${ring.scaleX.toFixed(3)}, ${ring.scaleY.toFixed(3)})`;

    const chargeVis = ptr.charge > 0.03 ? Math.min(1, ptr.charge * 3.5) : 0;
    this.chargeSvgEl.style.opacity = chargeVis.toFixed(3);
    if (chargeVis > 0.01) {
      const arcScale = 1.12 - ptr.charge * 0.16;
      this.chargeSvgEl.style.transform = `translate3d(${core.x.toFixed(1)}px, ${core.y.toFixed(1)}px, 0) scale(${arcScale.toFixed(3)})`;
      this.chargeArcEl.style.strokeDashoffset = (150.8 * (1 - ptr.charge)).toFixed(2);
    }

    this.coreEl.style.opacity = core.opacity.toFixed(3);
    this.coreEl.style.transform = `translate3d(${core.x.toFixed(2)}px, ${core.y.toFixed(2)}px, 0) scale(${core.scale.toFixed(3)})`;

    const desiredBadge = computeBadgePosition(core.x, core.y, this.badge.w, this.badge.h, this.width, this.height);
    if (!this.badge.initialized || this.badge.opacity < 0.02) {
      this.badge.x = desiredBadge.x;
      this.badge.y = desiredBadge.y;
      this.badge.initialized = true;
    } else {
      this.badge.x += (desiredBadge.x - this.badge.x) * clamp(0.28 * dt, 0.08, 0.55);
      this.badge.y += (desiredBadge.y - this.badge.y) * clamp(0.28 * dt, 0.08, 0.55);
    }
    this.badge.opacity += (targetBadgeOpacity - this.badge.opacity) * clamp(0.26 * dt, 0.08, 0.5);
    this.badge.scale += (targetBadgeScale - this.badge.scale) * clamp(0.26 * dt, 0.08, 0.5);
    this.badgeEl.style.opacity = this.badge.opacity.toFixed(3);
    if (this.badge.opacity > 0.01) {
      this.badgeEl.style.transform = `translate3d(${this.badge.x.toFixed(1)}px, ${this.badge.y.toFixed(1)}px, 0) scale(${this.badge.scale.toFixed(3)})`;
    }

    this.currentState = !showCursor ? "STANDBY" : ringState.toUpperCase();
    this.telemetryTick += 1;
    if (this.telemetryTick % 5 === 0) {
      this.emitTelemetry(true);
    }

    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    const isFieldMode = this.options.mode === "repel" || this.options.mode === "attract";
    let fieldMoving = false;

    if (showCursor && this.options.mode !== "minimal") {
      const auraR = 90 + ptr.charge * 76;
      const grad = ctx.createRadialGradient(core.x, core.y, 0, core.x, core.y, auraR);
      ctx.save();
      ctx.globalAlpha = clamp((this.isLight ? 0.07 + ptr.charge * 0.09 : 0.12 + ptr.charge * 0.14) * this.options.intensity, 0, 0.36);
      grad.addColorStop(0, this.options.color);
      grad.addColorStop(0.55, this.options.secondaryColor);
      grad.addColorStop(1, "transparent");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(core.x, core.y, auraR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 丝绸二次贝塞尔流光尾迹（双层柔晕 + 锐利丝芯，无缝衔接到核心光点，静止自动淡出）
    if (this.options.enableParticles && this.trail.length > 2 && this.options.mode !== "minimal") {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const baseAlpha = (this.isLight ? 0.34 : 0.54) * this.options.intensity;
      const pts: { x: number; y: number; life: number }[] = showCursor
        ? [...this.trail, { x: core.x, y: core.y, life: 1 }]
        : this.trail;
      const total = pts.length - 1;
      for (let i = 1; i < pts.length; i++) {
        const pPrev = pts[i - 1];
        const pCurr = pts[i];
        const pNext = pts[Math.min(i + 1, pts.length - 1)];
        const midX = (pCurr.x + pNext.x) * 0.5;
        const midY = (pCurr.y + pNext.y) * 0.5;
        const startX = i === 1 ? pPrev.x : (pPrev.x + pCurr.x) * 0.5;
        const startY = i === 1 ? pPrev.y : (pPrev.y + pCurr.y) * 0.5;
        const ratio = i / total;
        const alpha = clamp(pCurr.life * ratio * ratio * baseAlpha, 0, 0.68);
        if (alpha < 0.01) continue;
        const strokeColor = ratio > 0.52 ? this.options.color : this.options.secondaryColor;
        const coreWidth = Math.max(0.6, ratio * 2.2 * pCurr.life);

        // 外层柔光氛围带
        ctx.strokeStyle = strokeColor;
        ctx.globalAlpha = alpha * 0.24;
        ctx.lineWidth = coreWidth * 2.7;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(pCurr.x, pCurr.y, midX, midY);
        ctx.stroke();

        // 内层丝绸光芯
        ctx.globalAlpha = alpha;
        ctx.lineWidth = coreWidth;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(pCurr.x, pCurr.y, midX, midY);
        ctx.stroke();
      }
      ctx.restore();
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.r += sw.speed * dt;
      sw.alpha *= Math.pow(0.92, dt);
      if (sw.r >= sw.maxR || sw.alpha < 0.02) {
        this.shockwaves.splice(i, 1);
        continue;
      }
      const strokeColor = sw.secondary ? this.options.secondaryColor : this.options.color;
      const alpha = clamp(sw.alpha * (this.isLight ? 0.48 : 0.72) * this.options.intensity, 0, 0.92);
      ctx.save();
      // 外层柔光扩散环 + 内层清脆锐环
      ctx.strokeStyle = strokeColor;
      ctx.globalAlpha = alpha * 0.28;
      ctx.lineWidth = (sw.secondary ? 1.1 : 1.4 + sw.power * 0.5) + 4;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.globalAlpha = alpha;
      ctx.lineWidth = sw.secondary ? 1.1 : 1.4 + sw.power * 0.5;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (this.options.enableParticles && isFieldMode) {
      const revealR = ptr.charge > 0.05 ? 155 + ptr.charge * 65 : 138;
      const influenceR = ptr.charge > 0.05 ? 140 + ptr.charge * 60 : 120;

      for (let i = 0; i < this.fieldDots.length; i++) {
        const n = this.fieldDots[i];
        const dxBase = n.bx - core.x;
        const dyBase = n.by - core.y;
        const distBaseSq = dxBase * dxBase + dyBase * dyBase;
        const isExcited = n.energy > 0.02 || Math.abs(n.x - n.bx) > 0.15 || Math.abs(n.y - n.by) > 0.15;

        if (!isExcited && (!showCursor || distBaseSq > revealR * revealR) && this.shockwaves.length === 0) {
          continue;
        }

        if (showCursor) {
          const dx = n.x - core.x;
          const dy = n.y - core.y;
          const dist = Math.hypot(dx, dy) || 0.001;
          if (dist < influenceR) {
            const t = 1 - dist / influenceR;
            const smoothT = t * t;
            n.energy = Math.max(n.energy, smoothT);
            if (ptr.charge > 0.06) {
              const pull = smoothT * (0.95 + ptr.charge * 2.0) * dt;
              const swirl = smoothT * (1.25 + ptr.charge * 2.5) * dt;
              n.vx += (-dx / dist) * pull + (-dy / dist) * swirl;
              n.vy += (-dy / dist) * pull + (dx / dist) * swirl;
            } else if (this.options.mode === "repel") {
              const force = smoothT * 2.25 * dt;
              n.vx += (dx / dist) * force;
              n.vy += (dy / dist) * force;
            } else {
              const force = smoothT * 1.55 * dt;
              n.vx -= (dx / dist) * force;
              n.vy -= (dy / dist) * force;
            }
          }
        }

        for (let s = 0; s < this.shockwaves.length; s++) {
          const sw = this.shockwaves[s];
          const dx = n.x - sw.x;
          const dy = n.y - sw.y;
          const dist = Math.hypot(dx, dy) || 0.001;
          const band = Math.abs(dist - sw.r);
          if (band < 22) {
            const push = (1 - band / 22) * sw.alpha * 2.1 * sw.power * dt;
            n.vx += (dx / dist) * push;
            n.vy += (dy / dist) * push;
            n.energy = Math.max(n.energy, (1 - band / 22) * sw.alpha);
          }
        }

        n.vx += (n.bx - n.x) * 0.092 * dt;
        n.vy += (n.by - n.y) * 0.092 * dt;
        const damp = Math.pow(0.82, dt);
        n.vx *= damp;
        n.vy *= damp;
        n.x += n.vx * dt;
        n.y += n.vy * dt;
        n.energy *= Math.pow(0.91, dt);

        const distFromCore = Math.hypot(n.x - core.x, n.y - core.y);
        const proxAlpha = showCursor ? clamp(1 - distFromCore / revealR, 0, 1) : 0;
        const vis = Math.max(proxAlpha * 0.55, n.energy * 0.85);
        if (Math.abs(n.vx) > 0.04 || Math.abs(n.vy) > 0.04 || (n.energy > 0.03 && !showCursor)) {
          fieldMoving = true;
        }

        if (vis > 0.02) {
          if (showCursor && n.energy > 0.3 && distFromCore < 88) {
            ctx.save();
            ctx.strokeStyle = this.options.color;
            ctx.globalAlpha = n.energy * (1 - distFromCore / 88) * (this.isLight ? 0.28 : 0.38);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(n.x, n.y);
            ctx.lineTo(core.x, core.y);
            ctx.stroke();
            ctx.restore();
          }

          ctx.fillStyle = n.energy > 0.16 ? this.options.color : this.options.secondaryColor;
          ctx.globalAlpha = vis * (this.isLight ? 0.65 : 0.82);
          ctx.beginPath();
          ctx.arc(n.x, n.y, 1.3 + n.energy * 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }

    if (this.options.enableParticles) {
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= Math.pow(0.96, dt);
        p.vy *= Math.pow(0.96, dt);
        p.life -= p.decay * dt;
        if (p.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        const particleColor = p.secondary ? this.options.secondaryColor : this.options.color;
        const pAlpha = clamp(p.life * (this.isLight ? 0.6 : 0.86) * this.options.intensity, 0, 0.95);
        const radius = p.size * p.life;
        ctx.fillStyle = particleColor;
        ctx.globalAlpha = pAlpha * 0.25;
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius * 2.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = pAlpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    const springSettled =
      Math.abs(ring.x.v - targetX) < 0.15 &&
      Math.abs(ring.x.vel) < 0.08 &&
      Math.abs(ring.y.v - targetY) < 0.15 &&
      Math.abs(ring.y.vel) < 0.08 &&
      Math.abs(ring.w.v - targetW) < 0.15 &&
      Math.abs(ring.w.vel) < 0.08 &&
      Math.abs(ring.h.v - targetH) < 0.15 &&
      Math.abs(ring.h.vel) < 0.08;

    const isSettled =
      ptr.speed < 0.05 &&
      !ptr.down &&
      ptr.charge < 0.01 &&
      ptr.scrollKick < 0.01 &&
      ptr.snapBounce < 0.01 &&
      this.snapLeaveAt === 0 &&
      springSettled &&
      Math.abs(ring.scaleX - targetSX) < 0.005 &&
      Math.abs(ring.opacity - targetRingOpacity) < 0.01 &&
      Math.abs(this.badge.opacity - targetBadgeOpacity) < 0.01 &&
      this.shockwaves.length === 0 &&
      this.delayedPulses.length === 0 &&
      this.particles.length === 0 &&
      this.trail.length === 0 &&
      !magneticActive &&
      !surfaceMoving &&
      !fieldMoving;

    if (isSettled) {
      this.idleFrames += 1;
    } else {
      this.idleFrames = 0;
    }

    if (this.idleFrames > 14) {
      this.isAwake = false;
      this.rafId = null;
      this.emitTelemetry(false);
      return;
    }

    this.rafId = requestAnimationFrame(this.tick);
  };

  public applyPreferences(prefs: AntigravityCursorPreferences): void {
    const modeChanged = this.options.mode !== prefs.mode;
    this.options.mode = prefs.mode;
    this.options.feel = prefs.feel;
    this.options.style = prefs.style;
    this.feel = FEEL_PRESETS[prefs.feel] ?? FEEL_PRESETS.silk;
    this.options.color = prefs.color;
    this.options.secondaryColor = prefs.secondaryColor;
    this.options.ringSize = prefs.ringSize;
    this.options.intensity = prefs.intensity;
    this.options.hideNativeCursor = prefs.hideNativeCursor;
    this.options.enableParticles = prefs.enableParticles;
    this.options.enableVortex = prefs.enableVortex;
    this.options.enableCardLevitation = prefs.enableCardLevitation;
    if (!prefs.enableCardLevitation) {
      this.releaseActiveSurface();
      if (this.hover?.type === "card") {
        this.hover = null;
      }
    }
    if (this.options.theme === "auto") {
      this.isLight = this.resolveIsLight();
    }
    this.syncVisualVars();
    this.setEnabled(prefs.enabled);
    if (modeChanged && this.enabled && this.pointer.inside) {
      this.pulse(this.pointer.x, this.pointer.y, 0.72, false);
    }
  }

  public setEnabled(flag: boolean): void {
    const canEnable = (!this.options.respectReducedMotion || !prefersReducedMotion()) && isFinePointerDevice();
    this.enabled = Boolean(flag) && canEnable;
    this.syncNativeCursorVisibility();
    if (!this.enabled) {
      this.releaseAllMagnetic();
      this.clearAllSurfacesImmediate();
      this.ringEl.style.opacity = "0";
      this.coreEl.style.opacity = "0";
      this.badgeEl.style.opacity = "0";
      this.chargeSvgEl.style.opacity = "0";
      this.ctx.clearRect(0, 0, this.width, this.height);
      this.currentState = "PAUSED";
      this.emitTelemetry(false);
    }
    this.wake();
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    document.documentElement.classList.remove(HIDE_NATIVE_CLASS, ENABLED_CLASS, LEVITATE_CLASS);
    this.nativeHidden = false;
    this.enabledClassApplied = false;
    this.levitateClassApplied = false;
    document.documentElement.style.removeProperty("--ag-accent");
    document.documentElement.style.removeProperty("--ag-secondary-accent");
    document.documentElement.style.removeProperty("--ag-intensity");
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.detachEvents();
    this.releaseAllMagnetic();
    this.clearAllSurfacesImmediate();
    this.host.remove();
    this.hostStyle.remove();
  }
}
