/**
 * 主题偏好（#41 主题核心，#42 放开蓝天液态玻璃）。
 *
 * 经典是默认主题：<html> 不输出 data-theme 属性，globals.css 的 :root 变量
 * 原样生效。黑色橙红与蓝天液态玻璃分别通过
 * html[data-theme="black-orange"] / html[data-theme="liquid-glass"] 覆盖变量。
 * 三种主题都可选择并按账号保存（服务端 settings）；未知或为空的值一律
 * 安全回退经典。壁纸只存本机（见 lib/wallpaper），不同步到服务端。
 *
 * 本模块会被服务端 layout 引用，所有 document 访问都必须留在函数内并做
 * typeof document 守卫，模块顶层不得触碰浏览器全局对象。
 */

import { workspaceHeaders } from "./workspace-client";

export type ThemeId = "classic" | "black-orange" | "liquid-glass";

/** 当前可实际应用（并可保存）的主题；#42 起与 ThemeId 相同，保留别名兼容调用方。 */
export type AppliedThemeId = ThemeId;

export const THEME_IDS: readonly ThemeId[] = ["classic", "black-orange", "liquid-glass"];

/** 允许用户选择并保存的主题。 */
export const SELECTABLE_THEME_IDS: readonly AppliedThemeId[] = THEME_IDS;

/** 主题切换广播事件名；壁纸层等需要感知当前主题的组件监听它。 */
export const THEME_CHANGED_EVENT = "aiw-theme-changed";

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEME_IDS as readonly string[]).includes(value);
}

export function isSelectableThemeId(value: unknown): value is AppliedThemeId {
  return isThemeId(value);
}

/** 把任意来源（settings 表、旧数据、外部输入）的值归一化；非法或为空时回退经典。 */
export function normalizeTheme(value: unknown): ThemeId {
  return isThemeId(value) ? value : "classic";
}

/** 把已保存的偏好解析为当前真正要应用的主题；未知值回退经典。 */
export function resolveAppliedTheme(value: unknown): AppliedThemeId {
  return normalizeTheme(value);
}

export interface ThemeState {
  theme: AppliedThemeId;
  saving: boolean;
  /** 每次发起主题切换递增，供 UI 区分当前切换与已被覆盖的旧错误。 */
  version: number;
}

export interface SwitchThemeResult {
  changed: boolean;
  theme: AppliedThemeId;
  /** 本次请求落盘前或完成后已被更新的切换覆盖。 */
  superseded: boolean;
}

const SERVER_THEME_STATE: ThemeState = { theme: "classic", saving: false, version: 0 };

const themeListeners = new Set<() => void>();
let domObserver: MutationObserver | null = null;
let cachedThemeState: ThemeState = SERVER_THEME_STATE;
let isSavingTheme = false;
let themeSwitchVersion = 0;
let committedTheme: AppliedThemeId = "classic";
let pendingTarget: AppliedThemeId | null = null;
let activeSaveDrain: Promise<void> | null = null;

interface ThemeSaveWaiter {
  target: AppliedThemeId;
  resolve: (result: SwitchThemeResult) => void;
  reject: (error: unknown) => void;
}
let pendingWaiters: ThemeSaveWaiter[] = [];

function emitThemeChange(): void {
  getThemeState();
  for (const listener of [...themeListeners]) {
    listener();
  }
}

/** 服务端渲染用的稳定快照，供 useSyncExternalStore 的 getServerSnapshot 使用。 */
export function getServerThemeState(): ThemeState {
  return SERVER_THEME_STATE;
}

/** 读取当前共享主题状态（引用稳定，供 useSyncExternalStore 直接订阅）。 */
export function getThemeState(): ThemeState {
  const theme = currentDocumentTheme();
  if (
    cachedThemeState.theme !== theme ||
    cachedThemeState.saving !== isSavingTheme ||
    cachedThemeState.version !== themeSwitchVersion
  ) {
    cachedThemeState = { theme, saving: isSavingTheme, version: themeSwitchVersion };
  }
  return cachedThemeState;
}

/**
 * 订阅主题状态变化。设置页与指令面板共享此状态源；
 * 同时在浏览器端观察 <html data-theme>，避免外部改写与 UI 脱节。
 */
export function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  if (
    themeListeners.size === 1 &&
    typeof document !== "undefined" &&
    typeof MutationObserver !== "undefined"
  ) {
    domObserver = new MutationObserver(() => {
      if (cachedThemeState.theme !== currentDocumentTheme()) {
        emitThemeChange();
      }
    });
    domObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }
  return () => {
    themeListeners.delete(listener);
    if (themeListeners.size === 0 && domObserver) {
      domObserver.disconnect();
      domObserver = null;
    }
  };
}

/**
 * 把主题应用到 <html> 并通知所有订阅者。经典移除 data-theme 属性以保持原样；
 * 其余主题写入 data-theme 并广播 THEME_CHANGED_EVENT。
 */
export function applyThemeToDocument(theme: ThemeId): void {
  if (typeof document === "undefined") return;
  const applied = resolveAppliedTheme(theme);
  if (applied === "classic") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", applied);
  }
  emitThemeChange();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(THEME_CHANGED_EVENT, { detail: applied }));
  }
}

/** 读取当前文档实际应用的主题；服务端渲染或无属性时为经典。 */
export function currentDocumentTheme(): AppliedThemeId {
  if (typeof document === "undefined") return "classic";
  return normalizeTheme(document.documentElement.dataset.theme);
}

/**
 * 把主题偏好保存到当前账号（服务端 settings，按账号隔离、跨设备同步）。
 * 失败时抛出带服务端 error 文案的 Error，供调用方回滚乐观更新并提示。
 */
export async function saveThemePreference(theme: AppliedThemeId): Promise<void> {
  const response = await fetch("/api/settings", {
    method: "PATCH",
    credentials: "same-origin",
    headers: { ...workspaceHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ theme }),
  });
  if (!response.ok) {
    let message = "主题保存失败，请稍后重试";
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string" && body.error) message = body.error;
    } catch {
      // 响应不是 JSON 时保留默认文案。
    }
    throw new Error(message);
  }
}

async function drainThemeSaves(): Promise<void> {
  try {
    while (pendingTarget !== null) {
      const target = pendingTarget;
      const waiters = pendingWaiters;
      pendingTarget = null;
      pendingWaiters = [];
      try {
        await saveThemePreference(target);
        committedTheme = target;
        const superseded = pendingTarget !== null;
        for (const waiter of waiters) {
          waiter.resolve({ changed: true, theme: target, superseded });
        }
      } catch (cause) {
        if (pendingTarget !== null) {
          // 已有更新的切换覆盖本次请求，不回滚页面也不误报旧请求失败。
          for (const waiter of waiters) {
            waiter.resolve({ changed: true, theme: target, superseded: true });
          }
        } else {
          applyThemeToDocument(committedTheme);
          for (const waiter of waiters) {
            waiter.reject(cause);
          }
        }
      }
    }
  } finally {
    isSavingTheme = false;
    activeSaveDrain = null;
    emitThemeChange();
  }
}

/**
 * 统一的主题切换入口（供设置页与指令面板共用）：
 * 1. 立即乐观更新 <html data-theme> 并同步通知所有订阅者；
 * 2. 串行持久化到 /api/settings，避免快速交替切换时乱序覆盖；
 * 3. 若保存失败且无更新切换覆盖，自动回滚 DOM 与订阅状态到最后一次成功保存的主题。
 */
export function switchThemePreference(next: AppliedThemeId): Promise<SwitchThemeResult> {
  const current = currentDocumentTheme();
  if (next === current) {
    return Promise.resolve({ changed: false, theme: next, superseded: false });
  }
  if (!isSavingTheme) {
    committedTheme = current;
    isSavingTheme = true;
  }
  themeSwitchVersion += 1;

  // 若队列中已有尚未发出的旧目标，标记为已被新切换覆盖，避免 Promise 悬挂。
  if (pendingWaiters.length > 0) {
    const staleWaiters = pendingWaiters;
    pendingWaiters = [];
    for (const waiter of staleWaiters) {
      waiter.resolve({ changed: true, theme: waiter.target, superseded: true });
    }
  }

  pendingTarget = next;
  const result = new Promise<SwitchThemeResult>((resolve, reject) => {
    pendingWaiters.push({ target: next, resolve, reject });
  });

  if (typeof document !== "undefined") {
    applyThemeToDocument(next);
  } else {
    emitThemeChange();
  }

  if (!activeSaveDrain) {
    activeSaveDrain = drainThemeSaves();
  }
  return result;
}
