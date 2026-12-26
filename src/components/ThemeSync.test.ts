// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "@/components/CommandPalette";
import { AmountsPrivacyProvider } from "@/components/HomePrivacy";
import { ThemeSettingsSection } from "@/components/ThemeSettingsSection";
import { ToastProvider } from "@/components/ToastProvider";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

let root: Root;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function Harness() {
  const [open, setOpen] = useState(false);
  return createElement(
    ToastProvider,
    null,
    createElement(
      AmountsPrivacyProvider,
      { workspaceId: 1 },
      createElement("button", { type: "button", id: "open-palette", onClick: () => setOpen(true) }, "打开指令面板"),
      createElement(ThemeSettingsSection),
      createElement(CommandPalette, { open, onClose: () => setOpen(false) }),
    ),
  );
}

function themeCard(name: string): HTMLButtonElement {
  const card = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((el) =>
    el.textContent?.includes(name),
  );
  if (!card) throw new Error(`Missing theme card: ${name}`);
  return card;
}

function paletteOption(label: string): HTMLLIElement {
  const item = [...document.querySelectorAll<HTMLLIElement>('[role="option"]')].find((el) =>
    el.textContent?.includes(label),
  );
  if (!item) throw new Error(`Missing palette option: ${label}`);
  return item;
}

function openPalette() {
  const trigger = document.getElementById("open-palette") as HTMLButtonElement;
  act(() => trigger.click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  pushMock.mockReset();
  document.documentElement.removeAttribute("data-theme");
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-theme");
  vi.unstubAllGlobals();
});

describe("ThemeSettingsSection & CommandPalette theme sync (#41/#42)", () => {
  it("contains keyboard focus, respects composition and closes from the list", async () => {
    await act(async () => root.render(createElement(Harness)));
    const trigger = document.getElementById("open-palette")!;
    trigger.focus();
    openPalette();
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜索指令"]')!;
    const list = document.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(document.activeElement).toBe(input);
    for (const shiftKey of [false, true]) {
      const tab = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      act(() => { list.dispatchEvent(tab); });
      expect(tab.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(input);
    }
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true })); });
    expect(pushMock).not.toHaveBeenCalled();
    act(() => { list.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps settings cards and command palette synchronized across alternating switches for all three themes without refresh", async () => {
    const savedThemes: string[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { theme: string };
      savedThemes.push(payload.theme);
      return jsonResponse({ settings: { theme: payload.theme } });
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => root.render(createElement(Harness)));

    // 初始为经典主题
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(themeCard("经典").getAttribute("aria-checked")).toBe("true");
    expect(themeCard("经典").textContent).toContain("当前使用");
    expect(themeCard("黑色橙红").getAttribute("aria-checked")).toBe("false");
    expect(themeCard("蓝天液态玻璃").getAttribute("aria-checked")).toBe("false");

    // 1. 设置页切到黑色橙红并保存成功
    await act(async () => themeCard("黑色橙红").click());
    expect(document.documentElement.dataset.theme).toBe("black-orange");
    expect(themeCard("黑色橙红").getAttribute("aria-checked")).toBe("true");
    expect(themeCard("黑色橙红").textContent).toContain("当前使用");
    expect(themeCard("经典").getAttribute("aria-checked")).toBe("false");

    // 2. 同一页不刷新，通过指令面板切回经典主题
    openPalette();
    expect(paletteOption("切换到黑色橙红主题").textContent).toContain("当前使用");
    expect(paletteOption("切换到经典主题").textContent).toContain("动作");
    expect(paletteOption("切换到蓝天液态玻璃主题").textContent).toContain("动作");
    await act(async () => paletteOption("切换到经典主题").click());

    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(themeCard("经典").getAttribute("aria-checked")).toBe("true");
    expect(themeCard("经典").textContent).toContain("当前使用");
    expect(themeCard("黑色橙红").getAttribute("aria-checked")).toBe("false");
    expect(themeCard("黑色橙红").textContent).not.toContain("当前使用");

    // 3. 同一页不刷新，切到蓝天液态玻璃主题
    await act(async () => themeCard("蓝天液态玻璃").click());
    expect(document.documentElement.dataset.theme).toBe("liquid-glass");
    expect(themeCard("蓝天液态玻璃").getAttribute("aria-checked")).toBe("true");
    expect(themeCard("蓝天液态玻璃").textContent).toContain("当前使用");

    // 4. 通过指令面板从液态玻璃切到黑色橙红
    openPalette();
    expect(paletteOption("切换到蓝天液态玻璃主题").textContent).toContain("当前使用");
    await act(async () => paletteOption("切换到黑色橙红主题").click());
    expect(document.documentElement.dataset.theme).toBe("black-orange");
    expect(themeCard("黑色橙红").getAttribute("aria-checked")).toBe("true");
    expect(themeCard("蓝天液态玻璃").getAttribute("aria-checked")).toBe("false");

    // 5. 不刷新再从设置页点回蓝天液态玻璃（不能被提前返回）
    await act(async () => themeCard("蓝天液态玻璃").click());
    expect(document.documentElement.dataset.theme).toBe("liquid-glass");
    expect(themeCard("蓝天液态玻璃").getAttribute("aria-checked")).toBe("true");

    // 6. 指令面板切回经典，再切回液态玻璃
    openPalette();
    await act(async () => paletteOption("切换到经典主题").click());
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(themeCard("经典").getAttribute("aria-checked")).toBe("true");

    openPalette();
    await act(async () => paletteOption("切换到蓝天液态玻璃主题").click());
    expect(document.documentElement.dataset.theme).toBe("liquid-glass");
    expect(themeCard("蓝天液态玻璃").getAttribute("aria-checked")).toBe("true");

    expect(savedThemes).toEqual([
      "black-orange",
      "classic",
      "liquid-glass",
      "black-orange",
      "liquid-glass",
      "classic",
      "liquid-glass",
    ]);
  });

  it("rolls back both DOM and settings card when a command palette theme save fails", async () => {
    const req1 = deferred<Response>();
    const req2 = deferred<Response>();
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(req1.promise)
      .mockReturnValueOnce(req2.promise);
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => root.render(createElement(Harness)));

    // 先切到黑色橙红并保存成功
    act(() => themeCard("黑色橙红").click());
    expect(document.documentElement.dataset.theme).toBe("black-orange");
    expect(themeCard("黑色橙红").getAttribute("aria-checked")).toBe("true");
    await act(async () => req1.resolve(jsonResponse({ settings: { theme: "black-orange" } })));

    // 通过指令面板切回经典，先乐观生效，随后保存失败
    openPalette();
    act(() => paletteOption("切换到经典主题").click());
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(themeCard("经典").getAttribute("aria-checked")).toBe("true");

    await act(async () => req2.resolve(jsonResponse({ error: "数据库写入失败" }, 500)));

    // 失败后页面样式与设置卡片同步回滚到黑色橙红
    expect(document.documentElement.dataset.theme).toBe("black-orange");
    expect(themeCard("黑色橙红").getAttribute("aria-checked")).toBe("true");
    expect(themeCard("黑色橙红").textContent).toContain("当前使用");
    expect(themeCard("经典").getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("切换到经典主题失败，已恢复原主题");
  });

  it("rolls back settings card on save failure and clears stale error after command palette succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "服务端暂时不可用" }, 500))
      .mockResolvedValueOnce(jsonResponse({ settings: { theme: "black-orange" } }, 200));
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => root.render(createElement(Harness)));

    await act(async () => themeCard("黑色橙红").click());
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(themeCard("经典").getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("服务端暂时不可用");

    // 之后通过指令面板切换成功，旧的设置页错误提示应自动清除
    openPalette();
    await act(async () => paletteOption("切换到黑色橙红主题").click());
    expect(document.documentElement.dataset.theme).toBe("black-orange");
    expect(themeCard("黑色橙红").getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector('section#appearance [role="alert"]')).toBeNull();
  });

  it("serializes overlapping switches and rolls back to the last server-committed theme on failure", async () => {
    const req1 = deferred<Response>();
    const req2 = deferred<Response>();
    const payloads: string[] = [];
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { theme: string };
      payloads.push(payload.theme);
      return payloads.length === 1 ? req1.promise : req2.promise;
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => root.render(createElement(Harness)));

    // 1. 设置页开始保存 black-orange（尚未返回）
    act(() => themeCard("黑色橙红").click());
    expect(payloads).toEqual(["black-orange"]);
    expect(document.documentElement.dataset.theme).toBe("black-orange");

    // 2. 保存未完成时，用户通过指令面板切回 classic：立即乐观更新，但等待前一请求结束再发出
    openPalette();
    act(() => paletteOption("切换到经典主题").click());
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(themeCard("经典").getAttribute("aria-checked")).toBe("true");
    expect(payloads).toEqual(["black-orange"]);

    // 3. 第一个请求成功（服务端已落盘 black-orange），随后第二个请求发出
    await act(async () => req1.resolve(jsonResponse({ settings: { theme: "black-orange" } })));
    expect(payloads).toEqual(["black-orange", "classic"]);

    // 4. 第二个请求失败：应回滚到服务端最后一次成功保存的 black-orange
    await act(async () => req2.resolve(jsonResponse({ error: "保存失败" }, 500)));
    expect(document.documentElement.dataset.theme).toBe("black-orange");
    expect(themeCard("黑色橙红").getAttribute("aria-checked")).toBe("true");
  });
});
