"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { CloudFog, MoonStar, Orbit, RotateCcw, Sparkles, Stars } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import { STARFIELD_ACTIVE_CLASS, type AuroraStarfieldEngine } from "@/lib/aurora-starfield";
import {
  DEFAULT_STARFIELD_PREFS,
  loadStarfieldPreferences,
  saveStarfieldPreferences,
  STARFIELD_METEOR_EVENT,
  STARFIELD_PREFS_EVENT,
  STARFIELD_PREFS_STORAGE_KEY,
  type AuroraStarfieldPreferences,
} from "@/lib/starfield-prefs";
import styles from "@/components/AuroraStarfield.module.css";

function SwitchToggle({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`${styles.switch} ${checked ? styles.switchOn : ""}`}
      onClick={onToggle}
    >
      <span className={styles.switchThumb} />
    </button>
  );
}

function applyRootStarfieldClasses(prefs: AuroraStarfieldPreferences): void {
  const root = document.documentElement;
  root.classList.toggle(STARFIELD_ACTIVE_CLASS, prefs.enabled);
  if (prefs.enabled) {
    root.style.setProperty("--ag-starfield-glass", String(prefs.glassOpacity));
  } else {
    root.style.removeProperty("--ag-starfield-glass");
  }
}

function useStarfieldPreferences(): [
  AuroraStarfieldPreferences,
  (patch: Partial<AuroraStarfieldPreferences>) => void,
] {
  const [prefs, setPrefs] = useState<AuroraStarfieldPreferences>(DEFAULT_STARFIELD_PREFS);

  useEffect(() => {
    const sync = () => setPrefs(loadStarfieldPreferences());
    const onPrefsChanged = (event: Event) => {
      const detail = (event as CustomEvent<AuroraStarfieldPreferences>).detail;
      if (detail) setPrefs(detail);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STARFIELD_PREFS_STORAGE_KEY) sync();
    };
    sync();
    window.addEventListener(STARFIELD_PREFS_EVENT, onPrefsChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(STARFIELD_PREFS_EVENT, onPrefsChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  function update(patch: Partial<AuroraStarfieldPreferences>) {
    const next: AuroraStarfieldPreferences = { ...prefs, ...patch };
    setPrefs(next);
    saveStarfieldPreferences(next);
  }

  return [prefs, update];
}

/**
 * 挂载在 AppShell 内的全局「极光银河星云」背景层：
 * - 开启时渲染固定底层极光幕帘 + 3 层视差星场 Canvas，并为 html 挂载 ag-starfield-active
 * - 关闭或卸载时立即销毁 Canvas 动画循环并恢复经典工作台样式
 * - 支持 Alt + S 快捷键随时切换
 */
export function AuroraStarfieldMount() {
  const toast = useToast();
  const toastRef = useRef(toast);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<AuroraStarfieldEngine | null>(null);
  const [active, setActive] = useState(false);

  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  useEffect(() => {
    let disposed = false;
    let latestPrefs = loadStarfieldPreferences();

    const syncState = (prefs: AuroraStarfieldPreferences) => {
      latestPrefs = prefs;
      applyRootStarfieldClasses(prefs);
      setActive(prefs.enabled);
      if (engineRef.current) {
        if (!prefs.enabled) {
          engineRef.current.destroy();
          engineRef.current = null;
        } else {
          engineRef.current.applyPreferences(prefs);
        }
      }
    };

    syncState(latestPrefs);

    const onPrefsChanged = (event: Event) => {
      const detail = (event as CustomEvent<AuroraStarfieldPreferences>).detail;
      if (detail) syncState(detail);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key === STARFIELD_PREFS_STORAGE_KEY) {
        syncState(loadStarfieldPreferences());
      }
    };

    const onMeteorRequest = () => {
      if (!engineRef.current) return;
      engineRef.current.spawnMeteor();
      window.setTimeout(() => engineRef.current?.spawnMeteor(), 220);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      const current = loadStarfieldPreferences();
      const nextEnabled = !current.enabled;
      saveStarfieldPreferences({ ...current, enabled: nextEnabled });
      toastRef.current.info(nextEnabled ? "已开启极光银河星云背景" : "已切换回经典工作台背景");
    };

    window.addEventListener(STARFIELD_PREFS_EVENT, onPrefsChanged);
    window.addEventListener(STARFIELD_METEOR_EVENT, onMeteorRequest);
    window.addEventListener("storage", onStorage);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      disposed = true;
      window.removeEventListener(STARFIELD_PREFS_EVENT, onPrefsChanged);
      window.removeEventListener(STARFIELD_METEOR_EVENT, onMeteorRequest);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("keydown", onKeyDown);
      if (engineRef.current) {
        engineRef.current.destroy();
        engineRef.current = null;
      }
      if (disposed) {
        document.documentElement.classList.remove(STARFIELD_ACTIVE_CLASS);
        document.documentElement.style.removeProperty("--ag-starfield-glass");
      }
    };
  }, []);

  useEffect(() => {
    if (!active || !canvasRef.current) return;
    let cancelled = false;
    const canvas = canvasRef.current;

    void import("@/lib/aurora-starfield").then((mod) => {
      if (cancelled) return;
      const latest = loadStarfieldPreferences();
      if (!latest.enabled) return;
      if (engineRef.current) {
        engineRef.current.destroy();
      }
      engineRef.current = new mod.AuroraStarfieldEngine(canvas, latest);
    });

    return () => {
      cancelled = true;
      if (engineRef.current) {
        engineRef.current.destroy();
        engineRef.current = null;
      }
    };
  }, [active]);

  if (!active) return null;

  return (
    <div className="ag-starfield-root" aria-hidden="true">
      <div className="ag-starfield-backdrop" />
      <canvas ref={canvasRef} className="ag-starfield-canvas" />
    </div>
  );
}

/**
 * 顶栏一键星空开关按钮，方便成员在「极光银河星云」与经典浅色工作台之间随时切换。
 */
export function AuroraStarfieldToggleButton() {
  const [prefs, update] = useStarfieldPreferences();

  return (
    <button
      type="button"
      className={`button small shell-starfield-btn ${prefs.enabled ? "active" : ""}`}
      data-ag-magnetic="0.14"
      aria-pressed={prefs.enabled}
      onClick={() => update({ enabled: !prefs.enabled })}
      title={prefs.enabled ? "关闭极光银河星云背景 (Alt+S)" : "开启极光银河星云背景 (Alt+S)"}
      aria-label={prefs.enabled ? "关闭极光银河星云背景" : "开启极光银河星云背景"}
    >
      <MoonStar size={15} aria-hidden="true" />
      <span>星空</span>
    </button>
  );
}

/**
 * 个人设置页（/settings）中的「星空背景 · 极光银河星云」配置工作台。
 */
export function AuroraStarfieldSettingsSection() {
  const [prefs, update] = useStarfieldPreferences();

  const isDefault =
    prefs.enabled === DEFAULT_STARFIELD_PREFS.enabled &&
    prefs.density === DEFAULT_STARFIELD_PREFS.density &&
    prefs.glassOpacity === DEFAULT_STARFIELD_PREFS.glassOpacity &&
    prefs.enableNebula === DEFAULT_STARFIELD_PREFS.enableNebula &&
    prefs.enableConstellation === DEFAULT_STARFIELD_PREFS.enableConstellation &&
    prefs.enableMeteors === DEFAULT_STARFIELD_PREFS.enableMeteors;

  const densityPct = Math.round(((prefs.density - 40) / (240 - 40)) * 100);
  const glassPct = Math.round(((prefs.glassOpacity - 0.55) / (0.9 - 0.55)) * 100);

  return (
    <section className={`panel ${styles.starfieldSection}`} aria-labelledby="starfield-heading">
      <div className="panel-header">
        <div className={styles.headerCopy}>
          <div className={styles.headerTitleRow}>
            <h2 id="starfield-heading">极光银河星云背景</h2>
            <span className={`${styles.statusPill} ${prefs.enabled ? styles.statusPillOn : ""}`}>
              <span className={styles.statusPillDot} />
              {prefs.enabled ? "星云运行中" : "已关闭"}
            </span>
          </div>
          <p>靛蓝极光幕帘、多色温 3 层视差星场与毛玻璃卡片联动；切换标签页自动休眠，支持随时一键切换回经典画布。</p>
        </div>
        <div className={styles.headerIconBadge} aria-hidden="true">
          <Stars size={19} />
        </div>
      </div>

      <div className={styles.panel}>
        <div className={`${styles.masterCard} ${prefs.enabled ? styles.masterCardActive : ""}`}>
          <div className={styles.masterMain}>
            <div className={styles.labelGroup}>
              <strong>启用极光银河星云</strong>
              <span>仅保存在当前浏览器；遵循系统减弱动态设置，点击页面空白星空可即时召唤流星</span>
            </div>
            <div className={styles.masterActions}>
              <button
                type="button"
                className="button small"
                disabled={!prefs.enabled}
                onClick={() => window.dispatchEvent(new CustomEvent(STARFIELD_METEOR_EVENT))}
              >
                <Sparkles size={14} aria-hidden="true" />
                召唤流星
              </button>
              <SwitchToggle
                checked={prefs.enabled}
                label="启用极光银河星云"
                onToggle={() => update({ enabled: !prefs.enabled })}
              />
            </div>
          </div>
        </div>

        <div className={`${styles.studioGrid} ${prefs.enabled ? "" : styles.mutedBody}`}>
          <div className={styles.sliderCard}>
            <label className={styles.sliderField}>
              <span className={styles.sliderHead}>
                <span>星辰密度</span>
                <strong>{prefs.density} 颗</strong>
              </span>
              <input
                type="range"
                className={styles.range}
                style={{ "--range-pct": `${densityPct}%` } as CSSProperties}
                min={40}
                max={240}
                step={10}
                value={prefs.density}
                onChange={(e) => update({ density: Number(e.target.value) })}
              />
              <span className={styles.sliderHint}>小屏设备会自动按比例稀疏，保持流畅不杂乱</span>
            </label>

            <label className={styles.sliderField}>
              <span className={styles.sliderHead}>
                <span>卡片毛玻璃不透明度</span>
                <strong>{Math.round(prefs.glassOpacity * 100)}%</strong>
              </span>
              <input
                type="range"
                className={styles.range}
                style={{ "--range-pct": `${glassPct}%` } as CSSProperties}
                min={0.55}
                max={0.9}
                step={0.01}
                value={prefs.glassOpacity}
                onChange={(e) => update({ glassOpacity: Number(e.target.value) })}
              />
              <span className={styles.sliderHint}>数值越低星云透出越明显，数值越高表格阅读越沉稳</span>
            </label>
          </div>

          <div className={styles.toggleList}>
            <div className={styles.toggleItem}>
              <span className={styles.toggleIcon} aria-hidden="true">
                <CloudFog size={16} />
              </span>
              <span className={styles.labelGroup}>
                <strong>极光星云雾气</strong>
                <span>靛蓝、青翠与星云紫缓慢呼吸流动，营造深空景深层次</span>
              </span>
              <SwitchToggle
                checked={prefs.enableNebula}
                label="极光星云雾气"
                onToggle={() => update({ enableNebula: !prefs.enableNebula })}
              />
            </div>

            <div className={styles.toggleItem}>
              <span className={styles.toggleIcon} aria-hidden="true">
                <Orbit size={16} />
              </span>
              <span className={styles.labelGroup}>
                <strong>鼠标视差与星轨连线</strong>
                <span>指针掠过时点亮附近星尘并勾勒轻柔星轨丝线</span>
              </span>
              <SwitchToggle
                checked={prefs.enableConstellation}
                label="鼠标视差与星轨连线"
                onToggle={() => update({ enableConstellation: !prefs.enableConstellation })}
              />
            </div>

            <div className={styles.toggleItem}>
              <span className={styles.toggleIcon} aria-hidden="true">
                <Sparkles size={16} />
              </span>
              <span className={styles.labelGroup}>
                <strong>偶发流星与点击召唤</strong>
                <span>间歇划过细长流星，单击空白背景可随时触发流星与星光涟漪</span>
              </span>
              <SwitchToggle
                checked={prefs.enableMeteors}
                label="偶发流星与点击召唤"
                onToggle={() => update({ enableMeteors: !prefs.enableMeteors })}
              />
            </div>
          </div>
        </div>

        <div className={styles.footerBar}>
          <div className={styles.shortcuts}>
            <span className={styles.shortcutLabel}>快捷切换</span>
            <span className={styles.shortcutItem}>
              <kbd className={styles.kbd}>Alt + S</kbd>
              <span>开关极光银河星云</span>
            </span>
          </div>

          <button
            type="button"
            className="button small"
            disabled={isDefault}
            onClick={() => update(DEFAULT_STARFIELD_PREFS)}
          >
            <RotateCcw size={14} aria-hidden="true" />
            恢复默认配置
          </button>
        </div>
      </div>
    </section>
  );
}
