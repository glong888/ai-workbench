"use client";

import { useState, useSyncExternalStore } from "react";
import { Check, Palette } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import { useAmountsHiddenControl } from "@/components/HomePrivacy";
import {
  getServerThemeState,
  getThemeState,
  subscribeTheme,
  switchThemePreference,
  type AppliedThemeId,
  type ThemeId,
} from "@/lib/theme";
import styles from "./ThemeSettingsSection.module.css";

interface ThemeOption {
  id: ThemeId;
  name: string;
  description: string;
  previewClass: string;
  /** #41 仅经典与黑色橙红可选；液态玻璃在 #42 接入。 */
  selectable: boolean;
}

const THEME_OPTIONS: ThemeOption[] = [
  {
    id: "classic",
    name: "经典",
    description: "现有界面，跟随系统明暗。",
    previewClass: styles.previewClassic,
    selectable: true,
  },
  {
    id: "black-orange",
    name: "黑色橙红",
    description: "纯黑底色配橙红强调，夜间更沉浸。",
    previewClass: styles.previewBlackOrange,
    selectable: true,
  },
  {
    id: "liquid-glass",
    name: "蓝天液态玻璃",
    description: "蓝天背景与高透明液态玻璃面板。",
    previewClass: styles.previewLiquidGlass,
    selectable: false,
  },
];

/** 迷你界面预览：侧栏条 + 内容块 + 强调点，纯装饰，配色在 module.css 中按主题硬编码。 */
function ThemePreview({ previewClass }: { previewClass: string }) {
  return (
    <span className={`${styles.preview} ${previewClass}`} aria-hidden="true">
      <span className={styles.previewSidebar}>
        <span className={styles.previewNavActive} />
        <span className={styles.previewNav} />
        <span className={styles.previewNav} />
        <span className={styles.previewNav} />
      </span>
      <span className={styles.previewMain}>
        <span className={styles.previewTitle} />
        <span className={styles.previewBlock} />
        <span className={styles.previewRow}>
          <span className={styles.previewChip} />
          <span className={styles.previewDot} />
        </span>
      </span>
    </span>
  );
}

export function ThemeSettingsSection() {
  const toast = useToast();
  const { hidden: amountsHidden, setHidden: setAmountsHidden } = useAmountsHiddenControl();
  // 与指令面板订阅同一份主题状态，双方切换（含保存失败回滚）均实时同步。
  const { theme, saving, version } = useSyncExternalStore(
    subscribeTheme,
    getThemeState,
    getServerThemeState,
  );
  const [failed, setFailed] = useState<{ version: number; message: string } | null>(null);
  const error = failed && failed.version === version ? failed.message : "";

  async function selectTheme(next: AppliedThemeId, name: string) {
    if (saving || next === theme) return;
    setFailed(null);
    const pending = switchThemePreference(next);
    const startedVersion = getThemeState().version;
    try {
      const result = await pending;
      if (result.changed && !result.superseded) {
        toast.success(`已切换为「${name}」主题，将同步到你的其他设备`);
      }
    } catch (cause) {
      setFailed({
        version: startedVersion,
        message: cause instanceof Error ? cause.message : "主题保存失败，已恢复之前的主题",
      });
    }
  }

  return (
    <section className="panel" id="appearance" aria-labelledby="appearance-heading">
      <div className="panel-header">
        <div>
          <h2 id="appearance-heading">外观与主题</h2>
          <p>主题按账号保存、跨设备同步，切换立即生效，可随时切回经典。</p>
        </div>
        <Palette size={21} aria-hidden="true" />
      </div>
      <div className={styles.body}>
        <div className={styles.grid} role="radiogroup" aria-labelledby="appearance-heading">
          {THEME_OPTIONS.map((option) => {
            const selected = option.selectable && theme === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-disabled={!option.selectable || undefined}
                disabled={!option.selectable || saving}
                className={`${styles.card} ${selected ? styles.cardSelected : ""} ${option.selectable ? "" : styles.cardDisabled}`}
                onClick={() => {
                  if (option.selectable) void selectTheme(option.id as AppliedThemeId, option.name);
                }}
              >
                <ThemePreview previewClass={option.previewClass} />
                <span className={styles.cardMeta}>
                  <span className={styles.cardNameRow}>
                    <strong className={styles.cardName}>{option.name}</strong>
                    {selected && (
                      <span className={styles.badge}>
                        <Check size={12} aria-hidden="true" />
                        当前使用
                      </span>
                    )}
                    {!option.selectable && <span className={styles.badgeMuted}>将在 #42 接入</span>}
                  </span>
                  <span className={styles.cardDescription}>{option.description}</span>
                </span>
              </button>
            );
          })}
        </div>
        {saving && (
          <p className={styles.status} role="status">
            正在保存主题…
          </p>
        )}
        {error && (
          <div className="notice" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className={styles.privacyRow}>
        <input
          id="appearance-hide-amounts"
          type="checkbox"
          checked={amountsHidden}
          aria-describedby="appearance-hide-amounts-hint"
          onChange={(event) => setAmountsHidden(event.target.checked)}
        />
        <div className={styles.privacyCopy}>
          <label htmlFor="appearance-hide-amounts">
            <strong>在本浏览器隐藏金额</strong>
          </label>
          <span className="profile-hint" id="appearance-hide-amounts-hint">
            与顶部眼睛按钮、指令面板中的开关同步；仅影响本机当前账号的显示，不改动数据，也不会同步到其他设备。
          </span>
        </div>
      </div>
    </section>
  );
}
