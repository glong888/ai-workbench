import { describe, expect, it } from "vitest";
import {
  resolveWallpaperDirectory,
  scanWorkshopDirectory,
  wallpaperResourceResolver,
  type DirectoryHandleLike,
  type FileSystemHandleLike,
} from "./engine";
import { wallpaperPreset, wallpaperStorageKey, WALLPAPER_PRESETS } from "./store";

type Tree = { [name: string]: string | Tree };

function mockDir(name: string, tree: Tree): DirectoryHandleLike {
  const children = new Map<string, FileSystemHandleLike>();
  for (const [childName, value] of Object.entries(tree)) {
    children.set(
      childName,
      typeof value === "string"
        ? { name: childName, kind: "file", getFile: async () => new File([value], childName) }
        : mockDir(childName, value),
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
  };
}

describe("wallpaper store keys and presets", () => {
  it("isolates storage per account", () => {
    expect(wallpaperStorageKey(1)).not.toBe(wallpaperStorageKey(2));
    expect(wallpaperStorageKey(1)).toContain("1");
  });

  it("defaults to the sky preset for unknown ids", () => {
    expect(WALLPAPER_PRESETS[0].id).toBe("sky");
    expect(wallpaperPreset("nope").id).toBe("sky");
    expect(wallpaperPreset("aurora").tone).toBe("dark");
  });
});

describe("scanWorkshopDirectory", () => {
  it("parses project.json for video/web/scene and skips non-wallpaper folders", async () => {
    const root = mockDir("431960", {
      "111": {
        "project.json": JSON.stringify({ title: "海边视频", type: "video", file: "sea.mp4", preview: "preview.jpg" }),
        "sea.mp4": "MP4",
        "preview.jpg": "JPG",
      },
      "222": {
        "project.json": JSON.stringify({ title: "时钟网页", type: "web", file: "index.html", preview: "preview.png" }),
        "index.html": "<html></html>",
        "preview.png": "PNG",
      },
      "333": {
        "project.json": JSON.stringify({ title: "山景场景", type: "scene", file: "scene.pkg", preview: "preview.jpg" }),
        "preview.jpg": "JPG",
      },
      "not-a-wallpaper": { "readme.txt": "hi" },
    });
    const entries = await scanWorkshopDirectory(root);
    expect(entries.map((entry) => entry.type).sort()).toEqual(["scene", "video", "web"]);
    const video = entries.find((entry) => entry.type === "video")!;
    expect(video.title).toBe("海边视频");
    expect(video.file).toBe("sea.mp4");
    expect(video.previewBlob).toBeDefined();
    expect(video.relativePath).toEqual(["111"]);
  });

  it("scans and resolves consistently across all three entry levels (content, 431960, and single wallpaper 111)", async () => {
    const wallpaperTree: Tree = {
      "project.json": JSON.stringify({ title: "网页时钟", type: "web", file: "index.html", preview: "preview.png" }),
      "index.html": "<html><body>clock</body></html>",
      "preview.png": "PNG",
    };
    const contentRoot = mockDir("content", {
      "431960": {
        "111": wallpaperTree,
      },
    });
    const workshopRoot = await contentRoot.getDirectoryHandle("431960");
    const singleRoot = await workshopRoot.getDirectoryHandle("111");

    const cases: Array<{
      name: string;
      handle: DirectoryHandleLike;
      expectedPath: string[];
    }> = [
      { name: "parent content dir", handle: contentRoot, expectedPath: ["431960", "111"] },
      { name: "workshop 431960 dir", handle: workshopRoot, expectedPath: ["111"] },
      { name: "single wallpaper 111 dir", handle: singleRoot, expectedPath: [] },
    ];

    for (const item of cases) {
      const scanned = await scanWorkshopDirectory(item.handle);
      expect(scanned, item.name).toHaveLength(1);
      expect(scanned[0].id, item.name).toBe("111");
      expect(scanned[0].relativePath, item.name).toEqual(item.expectedPath);

      // 首次应用与刷新恢复：携带 relativePath 解析
      const resolved = await resolveWallpaperDirectory(item.handle, {
        wallpaperId: scanned[0].id,
        relativePath: scanned[0].relativePath,
      });
      expect(resolved, item.name).not.toBeNull();
      const indexBlob = await wallpaperResourceResolver(resolved!)("index.html");
      expect(await indexBlob?.text(), item.name).toContain("clock");

      // 兼容旧记录（未保存 relativePath）同样能解析三种入口
      const legacyResolved = await resolveWallpaperDirectory(item.handle, {
        wallpaperId: scanned[0].id,
      });
      expect(legacyResolved, `${item.name} legacy`).not.toBeNull();
      expect(await (await wallpaperResourceResolver(legacyResolved!)("index.html"))?.text()).toContain("clock");
    }

    // 拒绝非法路径逃逸与缺失壁纸
    expect(
      await resolveWallpaperDirectory(contentRoot, { wallpaperId: "111", relativePath: ["..", "111"] }),
    ).toBeNull();
    expect(
      await resolveWallpaperDirectory(contentRoot, { wallpaperId: "111", relativePath: ["431960/111"] }),
    ).toBeNull();
    expect(
      await resolveWallpaperDirectory(workshopRoot, { wallpaperId: "999", relativePath: ["999"] }),
    ).toBeNull();
  });
});

describe("wallpaperResourceResolver", () => {
  it("resolves nested paths with case-insensitive fallback", async () => {
    const dir = mockDir("222", {
      "index.html": "<html></html>",
      Styles: { "Main.css": "body{}" },
      "sky.png": "PNG",
    });
    const resolve = wallpaperResourceResolver(dir);
    expect(await (await resolve("styles/main.css"))!.text()).toBe("body{}");
    expect(await (await resolve("sky.png"))!.text()).toBe("PNG");
    expect(await resolve("missing.png")).toBeNull();
  });
});
