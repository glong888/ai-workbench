/**
 * 极光银河星云（Aurora Nebula）背景渲染引擎
 * - 3 层深度视差星场（多色温星尘 + 4 芒十字亮星）
 * - 缓慢呼吸流动的靛蓝/青翠/星云紫极光幕帘
 * - 鼠标引力视差 + 克制星轨连线（最多连接最近 14 颗星体）
 * - 偶发流星 + 点击空白星空召唤流星与星光涟漪
 * - 自动节能：切出标签页完全暂停，系统开启「减弱动态效果」时仅绘静态星图
 */

import {
  DEFAULT_STARFIELD_PREFS,
  type AuroraStarfieldPreferences,
} from "@/lib/starfield-prefs";

export const STARFIELD_ACTIVE_CLASS = "ag-starfield-active";

const AURORA_STAR_COLORS = ["#ffffff", "#fde68a", "#bae6fd", "#c4b5fd", "#6ee7b7"] as const;
const AURORA_LINE_RGB: readonly [number, number, number] = [129, 140, 248];
const AURORA_METEOR_HEAD = "#eef2ff";
const AURORA_NEBULA_BLOBS = [
  { x: 0.22, y: 0.2, r: 0.44, color: "rgba(99, 102, 241, 0.23)" },
  { x: 0.78, y: 0.26, r: 0.39, color: "rgba(45, 212, 191, 0.19)" },
  { x: 0.5, y: 0.82, r: 0.46, color: "rgba(139, 92, 246, 0.17)" },
] as const;

interface StarNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  depth: number;
  size: number;
  baseAlpha: number;
  twinkleSpeed: number;
  twinklePhase: number;
  color: string;
  isHero: boolean;
}

interface ShootingStar {
  x: number;
  y: number;
  vx: number;
  vy: number;
  len: number;
  life: number;
  decay: number;
}

interface StarRipple {
  x: number;
  y: number;
  r: number;
  alpha: number;
}

export function computeEffectiveStarCount(requestedDensity: number, viewportWidth: number): number {
  const safeDensity = Math.max(40, Math.min(240, Math.round(requestedDensity)));
  if (viewportWidth > 0 && viewportWidth < 640) {
    return Math.max(36, Math.round(safeDensity * 0.55));
  }
  if (viewportWidth > 0 && viewportWidth < 1024) {
    return Math.max(40, Math.round(safeDensity * 0.78));
  }
  return safeDensity;
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export class AuroraStarfieldEngine {
  private prefs: AuroraStarfieldPreferences;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private stars: StarNode[] = [];
  private shootingStars: ShootingStar[] = [];
  private ripples: StarRipple[] = [];
  private rafId: number | null = null;
  private destroyed = false;
  private reducedMotion = false;
  private lastTime = 0;
  private nextMeteorAt = 0;

  private mx = -999;
  private my = -999;
  private smx = 0;
  private smy = 0;
  private pointerInside = false;
  private mql: MediaQueryList | null = null;

  constructor(canvas: HTMLCanvasElement, prefs?: Partial<AuroraStarfieldPreferences>) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context unavailable");
    }
    this.ctx = ctx;
    this.prefs = { ...DEFAULT_STARFIELD_PREFS, ...(prefs ?? {}) };
    this.reducedMotion = prefersReducedMotion();
    this.nextMeteorAt = performance.now() + rand(2800, 5600);

    this.resize();
    this.attachEvents();
    this.startLoop();
  }

  private attachEvents(): void {
    window.addEventListener("resize", this.onResize, { passive: true });
    window.addEventListener("pointermove", this.onPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", this.onPointerLeave, { passive: true });
    window.addEventListener("click", this.onWindowClick, { passive: true });
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    if (window.matchMedia) {
      this.mql = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.mql.addEventListener?.("change", this.onMotionPrefChange);
    }
  }

  private detachEvents(): void {
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("pointermove", this.onPointerMove);
    document.documentElement.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("click", this.onWindowClick);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.mql?.removeEventListener?.("change", this.onMotionPrefChange);
  }

  private onResize = (): void => {
    this.resize();
    if (this.reducedMotion) {
      this.renderFrame(performance.now(), 0);
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType === "touch" || e.pointerType === "pen") return;
    this.mx = e.clientX;
    this.my = e.clientY;
    this.pointerInside = true;
  };

  private onPointerLeave = (): void => {
    this.pointerInside = false;
  };

  private onWindowClick = (e: MouseEvent): void => {
    if (this.reducedMotion || !this.prefs.enableMeteors) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    // 仅在点击空白背景区域时召唤流星，不打扰按钮/卡片/链接/弹窗交互
    if (
      target.closest(
        "a, button, input, textarea, select, label, summary, dialog, header, footer, .panel, .resource-card, .finance-card, .analytics-section, .team-library, .ledger-panel, .library-reader, .toast",
      )
    ) {
      return;
    }
    this.spawnMeteor(e.clientX, e.clientY);
    this.ripples.push({ x: e.clientX, y: e.clientY, r: 6, alpha: 0.56 });
  };

  private onVisibilityChange = (): void => {
    if (document.hidden) {
      this.stopLoop();
    } else {
      this.startLoop();
    }
  };

  private onMotionPrefChange = (): void => {
    this.reducedMotion = prefersReducedMotion();
    if (this.reducedMotion) {
      this.stopLoop();
      this.shootingStars.length = 0;
      this.ripples.length = 0;
      this.renderFrame(performance.now(), 0);
    } else {
      this.startLoop();
    }
  };

  private resize(): void {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.buildStars();
  }

  private buildStars(): void {
    const count = computeEffectiveStarCount(this.prefs.density, this.width);
    this.stars = [];
    for (let i = 0; i < count; i++) {
      const depth = Math.random();
      const isHero = depth > 0.87 && Math.random() > 0.55;
      this.stars.push({
        x: Math.random() * this.width,
        y: Math.random() * this.height,
        vx: rand(-0.075, 0.075) * (0.35 + depth),
        vy: rand(-0.11, -0.02) * (0.3 + depth),
        depth,
        size: isHero ? rand(2.0, 3.0) : rand(0.65, 1.8) * (0.55 + depth * 0.65),
        baseAlpha: rand(0.3, 0.92),
        twinkleSpeed: rand(0.0011, 0.0036),
        twinklePhase: rand(0, Math.PI * 2),
        color: AURORA_STAR_COLORS[Math.floor(Math.random() * AURORA_STAR_COLORS.length)],
        isHero,
      });
    }
  }

  public spawnMeteor(startX?: number, startY?: number): void {
    if (this.destroyed || this.reducedMotion) return;
    if (this.shootingStars.length > 6) return;
    const angle = rand(0.32, 0.62);
    const speed = rand(11, 16.5);
    this.shootingStars.push({
      x: startX ?? rand(this.width * 0.12, this.width * 0.78),
      y: startY ?? rand(this.height * 0.04, this.height * 0.34),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      len: rand(95, 170),
      life: 1,
      decay: rand(0.015, 0.023),
    });
  }

  public applyPreferences(next: AuroraStarfieldPreferences): void {
    const densityChanged = this.prefs.density !== next.density;
    this.prefs = { ...next };
    if (densityChanged) {
      this.buildStars();
    }
    if (!next.enableMeteors) {
      this.shootingStars.length = 0;
    }
    if (this.reducedMotion) {
      this.renderFrame(performance.now(), 0);
    }
  }

  private startLoop(): void {
    if (this.destroyed || document.hidden) return;
    if (this.reducedMotion) {
      this.renderFrame(performance.now(), 0);
      return;
    }
    if (this.rafId === null) {
      this.lastTime = performance.now();
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private drawCrossSparkle(x: number, y: number, r: number, color: string, alpha: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r * 0.42, 0, Math.PI * 2);
    ctx.fill();

    const arm = r * 3.1;
    const gradH = ctx.createLinearGradient(x - arm, y, x + arm, y);
    gradH.addColorStop(0, "transparent");
    gradH.addColorStop(0.5, color);
    gradH.addColorStop(1, "transparent");
    ctx.strokeStyle = gradH;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(x - arm, y);
    ctx.lineTo(x + arm, y);
    ctx.stroke();

    const gradV = ctx.createLinearGradient(x, y - arm, x, y + arm);
    gradV.addColorStop(0, "transparent");
    gradV.addColorStop(0.5, color);
    gradV.addColorStop(1, "transparent");
    ctx.strokeStyle = gradV;
    ctx.beginPath();
    ctx.moveTo(x, y - arm);
    ctx.lineTo(x, y + arm);
    ctx.stroke();
    ctx.restore();
  }

  private tick = (now: number): void => {
    if (this.destroyed) return;
    const dt = Math.min((now - this.lastTime) / 16.6667, 2.2);
    this.lastTime = now;
    this.renderFrame(now, dt);
    this.rafId = requestAnimationFrame(this.tick);
  };

  private renderFrame(now: number, dt: number): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    const targetParallaxX =
      this.pointerInside && !this.reducedMotion ? (this.mx / Math.max(1, this.width) - 0.5) * 26 : Math.sin(now * 0.00022) * 7;
    const targetParallaxY =
      this.pointerInside && !this.reducedMotion ? (this.my / Math.max(1, this.height) - 0.5) * 18 : Math.cos(now * 0.00018) * 5;
    if (dt > 0) {
      const lerp = Math.min(0.06 * dt, 0.25);
      this.smx += (targetParallaxX - this.smx) * lerp;
      this.smy += (targetParallaxY - this.smy) * lerp;
    }

    // 1. 极光银河星云呼吸雾气
    if (this.prefs.enableNebula) {
      for (let i = 0; i < AURORA_NEBULA_BLOBS.length; i++) {
        const b = AURORA_NEBULA_BLOBS[i];
        const driftX = this.reducedMotion ? 0 : Math.sin(now * 0.00021 + i * 2.1) * 34 - this.smx * 0.45;
        const driftY = this.reducedMotion ? 0 : Math.cos(now * 0.00017 + i * 1.7) * 24 - this.smy * 0.45;
        const cx = b.x * this.width + driftX;
        const cy = b.y * this.height + driftY;
        const radius = Math.max(this.width, this.height) * b.r;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
        g.addColorStop(0, b.color);
        g.addColorStop(1, "transparent");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, this.width, this.height);
      }
    }

    // 2. 3 层视差星场
    const [lr, lg, lb] = AURORA_LINE_RGB;
    const nearStars: { px: number; py: number; d: number; boost: number }[] = [];

    for (let i = 0; i < this.stars.length; i++) {
      const s = this.stars[i];
      if (dt > 0) {
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        if (s.x < -12) s.x = this.width + 12;
        if (s.x > this.width + 12) s.x = -12;
        if (s.y < -12) s.y = this.height + 12;
        if (s.y > this.height + 12) s.y = -12;
      }

      const px = s.x - this.smx * (0.25 + s.depth * 0.95);
      const py = s.y - this.smy * (0.25 + s.depth * 0.95);
      const twinkle = this.reducedMotion ? 0.85 : 0.62 + 0.38 * Math.sin(now * s.twinkleSpeed + s.twinklePhase);
      let alpha = s.baseAlpha * twinkle;

      if (this.pointerInside && this.prefs.enableConstellation && !this.reducedMotion) {
        const d = Math.hypot(px - this.mx, py - this.my);
        if (d < 155) {
          const boost = 1 - d / 155;
          alpha = Math.min(1, alpha + boost * 0.38);
          nearStars.push({ px, py, d, boost });
        }
      }

      if (s.isHero) {
        this.drawCrossSparkle(px, py, s.size, s.color, alpha);
      } else {
        ctx.fillStyle = s.color;
        ctx.globalAlpha = alpha * 0.22;
        ctx.beginPath();
        ctx.arc(px, py, s.size * 2.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(px, py, s.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // 3. 克制星轨连线
    if (this.pointerInside && this.prefs.enableConstellation && !this.reducedMotion && nearStars.length > 0) {
      nearStars.sort((a, b) => a.d - b.d);
      const limit = Math.min(nearStars.length, 14);
      ctx.lineWidth = 0.85;
      for (let i = 0; i < limit; i++) {
        const n = nearStars[i];
        ctx.strokeStyle = `rgba(${lr}, ${lg}, ${lb}, ${(n.boost * 0.36).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(this.mx, this.my);
        ctx.lineTo(n.px, n.py);
        ctx.stroke();

        for (let j = i + 1; j < Math.min(limit, 8); j++) {
          const m = nearStars[j];
          const dd = Math.hypot(n.px - m.px, n.py - m.py);
          if (dd < 92) {
            ctx.strokeStyle = `rgba(${lr}, ${lg}, ${lb}, ${((1 - dd / 92) * 0.22).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(n.px, n.py);
            ctx.lineTo(m.px, m.py);
            ctx.stroke();
          }
        }
      }
    }

    if (this.reducedMotion || dt === 0) return;

    // 4. 偶发与手动召唤的流星
    if (this.prefs.enableMeteors && now > this.nextMeteorAt) {
      this.spawnMeteor();
      this.nextMeteorAt = now + rand(4200, 8200);
    }
    for (let i = this.shootingStars.length - 1; i >= 0; i--) {
      const m = this.shootingStars[i];
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.life -= m.decay * dt;
      if (m.life <= 0 || m.x > this.width + 220 || m.y > this.height + 220) {
        this.shootingStars.splice(i, 1);
        continue;
      }
      const mag = Math.hypot(m.vx, m.vy) || 1;
      const tx = m.x - (m.vx / mag) * m.len * m.life;
      const ty = m.y - (m.vy / mag) * m.len * m.life;
      const grad = ctx.createLinearGradient(m.x, m.y, tx, ty);
      grad.addColorStop(0, AURORA_METEOR_HEAD);
      grad.addColorStop(0.28, `rgba(${lr}, ${lg}, ${lb}, ${(m.life * 0.72).toFixed(3)})`);
      grad.addColorStop(1, "rgba(129, 140, 248, 0)");

      ctx.save();
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.0;
      ctx.lineCap = "round";
      ctx.globalAlpha = m.life * 0.94;
      ctx.beginPath();
      ctx.moveTo(m.x, m.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      this.drawCrossSparkle(m.x, m.y, 2.1, AURORA_METEOR_HEAD, m.life * 0.94);
      ctx.restore();
    }

    // 5. 空白区点击星光涟漪
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += 3.1 * dt;
      rp.alpha *= Math.pow(0.93, dt);
      if (rp.alpha < 0.02) {
        this.ripples.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.strokeStyle = `rgba(${lr}, ${lg}, ${lb}, ${rp.alpha.toFixed(3)})`;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopLoop();
    this.detachEvents();
    this.ctx.clearRect(0, 0, this.width, this.height);
  }
}
