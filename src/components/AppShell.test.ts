// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/AppShell";

const pushMock = vi.fn();
let mockPathname = "/settings";

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("@/components/AntigravityCursor", () => ({
  AntigravityCursorMount: () => null,
}));

vi.mock("@/components/ReleaseNotice", () => ({
  ReleaseNotice: () => null,
}));

vi.mock("@/components/WorkbenchMotion", () => ({
  SelectionMarker: () => null,
}));

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  });
  pushMock.mockReset();
  mockPathname = "/settings";
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  if (root) {
    const current = root;
    act(() => current.unmount());
    root = undefined;
  }
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("AppShell narrow-screen header and more menu (#41)", () => {
  it("keeps amounts toggle, settings, account switch and more menu accessible for admin users", async () => {
    await act(async () =>
      root!.render(
        createElement(
          AppShell,
          { username: "admin", teamAlias: "站长", userId: 1, isAdmin: true },
          createElement("div", null, "设置内容"),
        ),
      ),
    );

    const amountsBtn = document.querySelector<HTMLButtonElement>(".shell-amounts-btn")!;
    const settingsLink = document.querySelector<HTMLAnchorElement>(".shell-profile")!;
    const switchBtn = document.querySelector<HTMLButtonElement>(".shell-switch")!;
    const moreBtn = document.querySelector<HTMLButtonElement>(".shell-more-btn")!;

    expect(amountsBtn).toBeTruthy();
    expect(settingsLink.getAttribute("href")).toBe("/settings");
    expect(switchBtn.getAttribute("aria-label")).toBe("退出并切换账号");
    expect(moreBtn.getAttribute("aria-expanded")).toBe("false");

    // 金额开关可正常点击并同步 aria-pressed
    expect(amountsBtn.getAttribute("aria-pressed")).toBe("false");
    act(() => amountsBtn.click());
    expect(amountsBtn.getAttribute("aria-pressed")).toBe("true");
    expect(amountsBtn.getAttribute("aria-label")).toBe("显示金额");

    // 点击更多菜单展开次要操作与管理后台入口
    act(() => moreBtn.click());
    expect(moreBtn.getAttribute("aria-expanded")).toBe("true");
    const menu = document.querySelector('[role="menu"]')!;
    expect(menu).toBeTruthy();
    expect(menu.textContent).toContain("指令面板");
    expect(menu.textContent).toContain("站长管理后台");
    expect(menu.textContent).toContain("意见反馈");
    expect(menu.textContent).toContain("GitHub 仓库");
    expect(menu.querySelector('a[href="/settings/admin"]')).toBeTruthy();

    // 从更多菜单点击指令面板会关闭菜单并打开指令面板
    const paletteItem = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes("指令面板"),
    )!;
    act(() => paletteItem.click());
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.querySelector('[role="dialog"][aria-label="指令面板"]')).toBeTruthy();
  });

  it("omits admin entry from the more menu for non-admin users and closes on Escape", async () => {
    await act(async () =>
      root!.render(
        createElement(
          AppShell,
          { username: "alice", teamAlias: "爱丽丝", userId: 2, isAdmin: false },
          createElement("div", null, "设置内容"),
        ),
      ),
    );

    const moreBtn = document.querySelector<HTMLButtonElement>(".shell-more-btn")!;
    act(() => moreBtn.click());
    const menu = document.querySelector('[role="menu"]')!;
    expect(menu.textContent).toContain("指令面板");
    expect(menu.textContent).toContain("意见反馈");
    expect(menu.textContent).not.toContain("站长管理后台");
    expect(menu.querySelector('a[href="/settings/admin"]')).toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(moreBtn.getAttribute("aria-expanded")).toBe("false");
  });
});
