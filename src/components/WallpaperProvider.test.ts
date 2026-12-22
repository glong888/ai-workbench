// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WallpaperProvider } from "@/components/WallpaperProvider";
import { WallpaperSettingsSection } from "@/components/WallpaperSettingsSection";
import { applyThemeToDocument } from "@/lib/theme";
import type { DirectoryHandleLike, FileSystemHandleLike } from "@/lib/wallpaper/engine";
import { type WallpaperPrefs } from "@/lib/wallpaper/store";

const persistedByUser = new Map<number, WallpaperPrefs>();

vi.mock("@/lib/wallpaper/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/wallpaper/store")>();
  return {
    ...actual,
    loadWallpaperPrefs: vi.fn(async (userId: number) => persistedByUser.get(userId) ?? actual.DEFAULT_WALLPAPER_PREFS),
    saveWallpaperPrefs: vi.fn(async (userId: number, prefs: WallpaperPrefs) => {
      persistedByUser.set(userId, prefs);
    }),
    estimateImageTone: vi.fn(async () => "dark" as const),
  };
});

type Tree = { [name: string]: string | Tree };

function createMockDirectory(
  name: string,
  tree: Tree,
  getPermission: () => PermissionState,
  onRequestPermission?: () => PermissionState,
): DirectoryHandleLike {
  const children = new Map<string, FileSystemHandleLike>();
  for (const [childName, value] of Object.entries(tree)) {
    children.set(
      childName,
      typeof value === "string"
        ? { name: childName, kind: "file", getFile: async () => new File([value], childName) }
        : createMockDirectory(childName, value, getPermission, onRequestPermission),
    );
  }
  return {
    name,
    kind: "directory",
    async *entries() {
      yield* children.entries();
    },
    async getDirectoryHandle(childName: string) {
      const handle = children.get(childName);
      if (!handle || handle.kind !== "directory") throw new Error("not found");
      return handle as DirectoryHandleLike;
    },
    async getFileHandle(childName: string) {
      const handle = children.get(childName);
      if (!handle || handle.kind !== "file") throw new Error("not found");
      return handle;
    },
    async queryPermission() {
      return getPermission();
    },
    async requestPermission() {
      return onRequestPermission ? onRequestPermission() : getPermission();
    },
  };
}

let root: Root | undefined;
let objectUrlSeq = 0;

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  persistedByUser.clear();
  document.documentElement.removeAttribute("data-theme");
  delete document.documentElement.dataset.glassTone;
  objectUrlSeq = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test-${++objectUrlSeq}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  if (root) {
    const current = root;
    act(() => current.unmount());
    root = undefined;
  }
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-theme");
  delete document.documentElement.dataset.glassTone;
  delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("WallpaperProvider hydration safety (#42)", () => {
  it("hydrates cleanly without React #418 when showDirectoryPicker IS supported", async () => {
    const originalWindow = globalThis.window;
    // 1. 服务端渲染（模拟无 window 的 SSR）
    vi.stubGlobal("window", undefined);
    const ssrHtml = renderToString(
      createElement(
        WallpaperProvider,
        { userId: 1 },
        createElement(WallpaperSettingsSection),
      ),
    );
    expect(ssrHtml).toContain("正在检测浏览器文件夹连接能力");
    expect(ssrHtml).not.toContain("连接 Wallpaper Engine 文件夹");
    expect(ssrHtml).not.toContain("当前浏览器不支持文件夹连接");

    // 2. 客户端水合（支持 showDirectoryPicker）
    vi.stubGlobal("window", originalWindow);
    (window as unknown as Record<string, unknown>).showDirectoryPicker = vi.fn();
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = ssrHtml;

    const recoverableErrors: unknown[] = [];
    await act(async () => {
      root = hydrateRoot(
        container,
        createElement(
          WallpaperProvider,
          { userId: 1 },
          createElement(WallpaperSettingsSection),
        ),
        {
          onRecoverableError: (err) => recoverableErrors.push(err),
        },
      );
      await flushMicrotasks();
    });

    expect(recoverableErrors).toEqual([]);
    expect(container.textContent).toContain("连接 Wallpaper Engine 文件夹");
  });

  it("hydrates cleanly without React #418 when showDirectoryPicker is NOT supported", async () => {
    const originalWindow = globalThis.window;
    vi.stubGlobal("window", undefined);
    const ssrHtml = renderToString(
      createElement(
        WallpaperProvider,
        { userId: 1 },
        createElement(WallpaperSettingsSection),
      ),
    );

    vi.stubGlobal("window", originalWindow);
    delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = ssrHtml;

    const recoverableErrors: unknown[] = [];
    await act(async () => {
      root = hydrateRoot(
        container,
        createElement(
          WallpaperProvider,
          { userId: 1 },
          createElement(WallpaperSettingsSection),
        ),
        {
          onRecoverableError: (err) => recoverableErrors.push(err),
        },
      );
      await flushMicrotasks();
    });

    expect(recoverableErrors).toEqual([]);
    expect(container.textContent).toContain("当前浏览器不支持文件夹连接");
  });
});

describe("WallpaperProvider workshop directory entry modes (#42)", () => {
  const wallpaperTree: Tree = {
    "project.json": JSON.stringify({
      title: "离线时钟网页",
      type: "web",
      file: "index.html",
      preview: "preview.png",
    }),
    "index.html":
      '<!doctype html><html><head><link rel="stylesheet" href="styles/main.css"></head><body><img src="https://evil.example/tracker.png"></body></html>',
    styles: {
      "main.css": "body { background-image: url(../sky.png); }",
    },
    "sky.png": "PNGDATA",
    "preview.png": "PREVIEWPNG",
  };

  for (const mode of ["content", "431960", "111"] as const) {
    it(`applies, reloads, and reauthorizes web wallpaper cleanly when picking '${mode}' directory`, async () => {
      let permission: PermissionState = "granted";
      const contentDir = createMockDirectory(
        "content",
        { "431960": { "111": wallpaperTree } },
        () => permission,
        () => {
          permission = "granted";
          return "granted";
        },
      );
      const workshopDir = await contentDir.getDirectoryHandle("431960");
      const singleDir = await workshopDir.getDirectoryHandle("111");
      const pickedHandle = mode === "content" ? contentDir : mode === "431960" ? workshopDir : singleDir;

      const pickerMock = vi.fn(async () => pickedHandle);
      (window as unknown as Record<string, unknown>).showDirectoryPicker = pickerMock;
      applyThemeToDocument("liquid-glass");

      const container = document.body.appendChild(document.createElement("div"));
      root = createRoot(container);
      await act(async () => {
        root!.render(
          createElement(
            WallpaperProvider,
            { userId: 7 },
            createElement(WallpaperSettingsSection),
          ),
        );
        await flushMicrotasks();
      });

      // 1. 只读连接所选目录
      const connectBtn = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("连接 Wallpaper Engine 文件夹"),
      )!;
      await act(async () => {
        connectBtn.click();
        await flushMicrotasks();
      });
      expect(pickerMock).toHaveBeenCalledWith({ mode: "read" });
      expect(container.textContent).toContain("离线时钟网页");

      // 2. 首次应用：应离线运行网页壁纸（sandbox="allow-scripts" iframe），并剥离外部图片引用
      const cardBtn = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("离线时钟网页"),
      )!;
      await act(async () => {
        cardBtn.click();
        await flushMicrotasks();
      });
      const firstIframe = container.querySelector<HTMLIFrameElement>('[data-wallpaper-layer] iframe');
      expect(firstIframe).not.toBeNull();
      expect(firstIframe!.getAttribute("sandbox")).toBe("allow-scripts");
      expect(container.textContent).toContain("网页壁纸已离线运行，已剥离 1 个外部引用");
      expect(container.textContent).not.toContain("工坊目录里找不到这张壁纸");

      // 3. 模拟页面刷新恢复（卸载后重新挂载，从本机存储读取）
      act(() => root!.unmount());
      container.replaceChildren();
      root = createRoot(container);
      await act(async () => {
        root!.render(
          createElement(
            WallpaperProvider,
            { userId: 7 },
            createElement(WallpaperSettingsSection),
          ),
        );
        await flushMicrotasks();
      });
      const restoredIframe = container.querySelector<HTMLIFrameElement>('[data-wallpaper-layer] iframe');
      expect(restoredIframe).not.toBeNull();
      expect(restoredIframe!.getAttribute("sandbox")).toBe("allow-scripts");
      expect(container.textContent).toContain("网页壁纸已离线运行，已剥离 1 个外部引用");

      // 4. 模拟权限失效后刷新：回退预览图并提示重新授权；重新授权后恢复网页壁纸
      permission = "prompt";
      act(() => root!.unmount());
      container.replaceChildren();
      root = createRoot(container);
      await act(async () => {
        root!.render(
          createElement(
            WallpaperProvider,
            { userId: 7 },
            createElement(WallpaperSettingsSection),
          ),
        );
        await flushMicrotasks();
      });
      expect(container.querySelector('[data-wallpaper-layer] iframe')).toBeNull();
      expect(container.querySelector('[data-wallpaper-layer] img')).not.toBeNull();
      expect(container.textContent).toContain("需要重新授权");

      const reauthBtn = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("重新授权并连接"),
      )!;
      await act(async () => {
        reauthBtn.click();
        await flushMicrotasks();
      });
      expect(container.querySelector('[data-wallpaper-layer] iframe')).not.toBeNull();
      expect(container.textContent).toContain("网页壁纸已离线运行");
    });
  }
});
