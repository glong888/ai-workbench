"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { workspaces } from "@/lib/navigation";
import { useRouter } from "next/navigation";
import {
  Blocks, Bot, ChartNoAxesCombined, Compass, Eye, EyeOff, LayoutDashboard, MoonStar,
  CloudSun, Palette, Search, Settings2, Sun, Trophy, UsersRound, Wallet, type LucideIcon,
} from "lucide-react";
import { useAmountsHiddenControl } from "@/components/HomePrivacy";
import { useToast } from "@/components/ToastProvider";
import { filterCommands, type PaletteCommand } from "@/lib/command-palette";
import {
  getServerThemeState,
  getThemeState,
  subscribeTheme,
  switchThemePreference,
  type AppliedThemeId,
} from "@/lib/theme";
import styles from "./CommandPalette.module.css";

interface Command extends PaletteCommand {
  hint: string;
  Icon: LucideIcon;
  run: () => void;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { hidden, toggle } = useAmountsHiddenControl();
  const { theme: currentTheme } = useSyncExternalStore(
    subscribeTheme,
    getThemeState,
    getServerThemeState,
  );
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = `command-palette-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  // Reset synchronously during render whenever the palette (re)opens, so the
  // input value and the filtered list can never disagree on the first frame
  // (the review bug: Esc, reopen, stale query filtering a reset list, and
  // Enter running a different command than the one highlighted).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setActiveIndex(0);
    }
  }

  useLayoutEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current!;
    const opener = document.activeElement;
    dialog.showModal();
    inputRef.current?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const go = (href: string) => () => {
      onClose();
      router.push(href);
    };
    const switchTheme = (theme: AppliedThemeId, label: string) => () => {
      onClose();
      void switchThemePreference(theme).catch(() => {
        toast.error(`切换到${label}失败，已恢复原主题`);
      });
    };
    return [
      { id: "nav-home", label: "总览", keywords: "home 首页 dashboard 工作台", hint: "/", Icon: LayoutDashboard, run: go("/") },
      { id: "nav-ai", label: "账户与用量", keywords: "ai 账户 额度 用量 accounts", hint: "/ai", Icon: Bot, run: go("/ai") },
      { id: "nav-finance", label: "订阅与账单", keywords: "finance 账单 订阅 预算 花费 billing", hint: "/finance", Icon: Wallet, run: go("/finance") },
      { id: "nav-discover", label: "AI 发现", keywords: "discover 发现 排行榜 早报", hint: "/discover", Icon: Compass, run: go("/discover") },
      { id: "nav-team", label: "团队空间", keywords: "team 团队 空间 成员", hint: workspaces.team.href, Icon: UsersRound, run: go(workspaces.team.href) },
      { id: "nav-usage", label: "用量分析", keywords: "usage 分析 趋势 tokens 请求", hint: "/ai/usage", Icon: ChartNoAxesCombined, run: go("/ai/usage") },
      { id: "nav-models", label: "模型调用榜", keywords: "models 模型 榜单 调用", hint: "/team/models", Icon: Trophy, run: go("/team/models") },
      { id: "nav-skills", label: "Skill 仓库", keywords: "skill 仓库 技能", hint: "/discover/skills", Icon: Blocks, run: go("/discover/skills") },
      { id: "nav-settings", label: "个人设置", keywords: "settings 设置 资料 账号", hint: "/settings", Icon: Settings2, run: go("/settings") },
      { id: "nav-security", label: "登录与安全", keywords: "账号 用户名 修改密码 password security", hint: "/settings#security", Icon: Settings2, run: go("/settings#security") },
      { id: "nav-email", label: "邮件通知", keywords: "绑定 邮箱 验证 email", hint: "/settings#email", Icon: Settings2, run: go("/settings#email") },
      { id: "nav-sync", label: "同步与备份", keywords: "刷新 心跳 队列 Worker backup", hint: "/settings/system", Icon: Settings2, run: go("/settings/system") },
      { id: "nav-appearance", label: "外观与主题", keywords: "appearance 主题 外观 皮肤 theme", hint: "/settings#appearance", Icon: Palette, run: go("/settings#appearance") },
      { id: "nav-team-rank", label: "团队排行", keywords: "team 团队 排行 排名 ranking", hint: "/team", Icon: Trophy, run: go("/team") },
      {
        id: "toggle-amounts",
        label: hidden ? "显示金额" : "隐藏金额",
        keywords: "金额 隐藏 显示 眼睛 隐私 privacy amounts",
        hint: "动作",
        Icon: hidden ? Eye : EyeOff,
        run: () => {
          toggle();
          onClose();
        },
      },
      {
        id: "theme-classic",
        label: "切换到经典主题",
        keywords: "theme 主题 经典 classic 浅色",
        hint: currentTheme === "classic" ? "当前使用" : "动作",
        Icon: Sun,
        run: switchTheme("classic", "经典主题"),
      },
      {
        id: "theme-black-orange",
        label: "切换到黑色橙红主题",
        keywords: "theme 主题 黑色 橙红 black orange 深色",
        hint: currentTheme === "black-orange" ? "当前使用" : "动作",
        Icon: MoonStar,
        run: switchTheme("black-orange", "黑色橙红主题"),
      },
      {
        id: "theme-liquid-glass",
        label: "切换到蓝天液态玻璃主题",
        keywords: "theme 主题 蓝天 液态玻璃 liquid glass 壁纸 wallpaper",
        hint: currentTheme === "liquid-glass" ? "当前使用" : "动作",
        Icon: CloudSun,
        run: switchTheme("liquid-glass", "蓝天液态玻璃主题"),
      },
    ];
  }, [currentTheme, hidden, onClose, router, toast, toggle]);

  const filtered = filterCommands(commands, query);
  const active = filtered.length ? Math.min(activeIndex, filtered.length - 1) : -1;
  const activeId = active >= 0 ? `${listId}-${filtered[active].id}` : undefined;

  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  if (!open) return null;

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Tab") {
      // The combobox owns the list via aria-activedescendant. It is the only tab stop.
      event.preventDefault();
      inputRef.current?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!filtered.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((active + step + filtered.length) % filtered.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (active >= 0) filtered[active].run();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      data-command-palette=""
      aria-label="指令面板"
      onKeyDown={onKeyDown}
      onCancel={event => { event.preventDefault(); onClose(); }}
      className={styles.overlay}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.dialog}>
        <div className={styles.searchRow}>
          <Search size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            className={styles.input}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            aria-label="搜索指令"
            placeholder="搜索页面或动作…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
          />
          <kbd className={styles.kbd}>Esc</kbd>
        </div>
        {filtered.length ? (
          <ul className={styles.list} role="listbox" id={listId} aria-label="指令列表">
            {filtered.map((command, index) => (
              <li
                key={command.id}
                id={`${listId}-${command.id}`}
                role="option"
                aria-selected={index === active}
                className={`${styles.item}${index === active ? ` ${styles.itemActive}` : ""}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => command.run()}
              >
                <command.Icon size={17} aria-hidden="true" />
                <span className={styles.itemLabel}>{command.label}</span>
                <span className={styles.itemHint}>{command.hint}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty} role="status">没有匹配的指令，换个关键词试试</p>
        )}
        <div className={styles.footer} aria-hidden="true">
          <span><kbd className={styles.kbd}>↑</kbd><kbd className={styles.kbd}>↓</kbd> 选择</span>
          <span><kbd className={styles.kbd}>Enter</kbd> 执行</span>
          <span><kbd className={styles.kbd}>Esc</kbd> 关闭</span>
        </div>
      </div>
    </dialog>
  );
}
