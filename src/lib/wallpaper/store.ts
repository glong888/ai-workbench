/**
 * 壁纸偏好本机存储（#42）。
 *
 * 壁纸图片、Wallpaper Engine 文件夹句柄、模糊/暗化只存在当前设备的
 * IndexedDB 里，按账号隔离（键含 userId），绝不同步到服务端；
 * 服务端只保存主题偏好本身。切换账号时读不到他人的壁纸。
 */

export type WallpaperTone = "light" | "dark";

export interface WallpaperPreset {
  id: string;
  name: string;
  tone: WallpaperTone;
  /** CSS background 值，纯渐变实现，不往仓库塞图片资产。 */
  background: string;
}

export const WALLPAPER_PRESETS: readonly WallpaperPreset[] = [
  {
    id: "sky",
    name: "蓝天白云",
    tone: "light",
    background:
      "linear-gradient(180deg,#7ec3f7 0%,#a8d8fb 34%,#cfeaff 58%,#eef8ff 82%,#ffffff 100%)",
  },
  {
    id: "aurora",
    name: "深色极光",
    tone: "dark",
    background:
      "radial-gradient(ellipse 80% 55% at 22% 12%,rgb(52 211 153 / 55%),transparent 62%),radial-gradient(ellipse 70% 50% at 82% 22%,rgb(56 189 248 / 50%),transparent 60%),radial-gradient(ellipse 90% 60% at 55% 88%,rgb(167 139 250 / 45%),transparent 65%),linear-gradient(180deg,#04121f 0%,#07263b 55%,#0a1a2e 100%)",
  },
  {
    id: "black",
    name: "纯黑",
    tone: "dark",
    background: "linear-gradient(180deg,#050607 0%,#0b0d10 100%)",
  },
  {
    id: "sunset",
    name: "落日渐变",
    tone: "dark",
    background:
      "radial-gradient(ellipse 65% 45% at 50% 78%,rgb(255 176 102 / 85%),transparent 62%),linear-gradient(180deg,#2b3a67 0%,#7b4b94 42%,#d96c5f 72%,#f2a65a 100%)",
  },
];

export function wallpaperPreset(id: string | undefined): WallpaperPreset {
  return WALLPAPER_PRESETS.find((preset) => preset.id === id) ?? WALLPAPER_PRESETS[0];
}

export type WeWallpaperType = "video" | "web" | "scene" | "application" | "unknown";

export interface WallpaperPrefs {
  kind: "preset" | "upload" | "we";
  presetId: string;
  /** 背景模糊 px（0–24）与暗化 0–0.7。 */
  blur: number;
  darken: number;
  tone: WallpaperTone;
  upload?: { blob: Blob; name: string };
  /** 已连接的 Wallpaper Engine 工坊目录句柄（本机、按账号隔离）。 */
  workshopHandle?: unknown;
  we?: {
    wallpaperId: string;
    /** 相对于已授权目录句柄的规范化路径段（[] 表示单张壁纸目录本身）。 */
    relativePath?: string[];
    title: string;
    type: WeWallpaperType;
    /** project.json 的 file 字段（视频文件名 / 网页入口）。 */
    file?: string;
    /** 预览图 blob：场景壁纸直接用它，网页/视频在授权失效时作回退。 */
    previewBlob?: Blob;
    /** 工坊目录句柄（仅 Chromium 可持久化）；授权失效时提示重新授权。 */
    dirHandle?: unknown;
  };
}

export const DEFAULT_WALLPAPER_PREFS: WallpaperPrefs = {
  kind: "preset",
  presetId: "sky",
  blur: 0,
  darken: 0,
  tone: "light",
};

export function wallpaperStorageKey(userId: number): string {
  return `user:${userId}`;
}

const DB_NAME = "aiw-wallpaper";
const STORE_NAME = "prefs";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(db.transaction(STORE_NAME, mode).objectStore(STORE_NAME));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function loadWallpaperPrefs(userId: number): Promise<WallpaperPrefs> {
  try {
    const stored = await idb<WallpaperPrefs | undefined>("readonly", (store) =>
      store.get(wallpaperStorageKey(userId)),
    );
    if (!stored || typeof stored !== "object") return DEFAULT_WALLPAPER_PREFS;
    return {
      ...DEFAULT_WALLPAPER_PREFS,
      ...stored,
      blur: Math.min(24, Math.max(0, Number(stored.blur) || 0)),
      darken: Math.min(0.7, Math.max(0, Number(stored.darken) || 0)),
      tone: stored.tone === "dark" ? "dark" : "light",
    };
  } catch {
    return DEFAULT_WALLPAPER_PREFS;
  }
}

export async function saveWallpaperPrefs(userId: number, prefs: WallpaperPrefs): Promise<void> {
  await idb("readwrite", (store) => store.put(prefs, wallpaperStorageKey(userId)));
}

export async function clearWallpaperPrefs(userId: number): Promise<void> {
  await idb("readwrite", (store) => store.delete(wallpaperStorageKey(userId)));
}

/** 估算图片平均亮度决定玻璃色调；失败时按浅色处理。 */
export async function estimateImageTone(blob: Blob): Promise<WallpaperTone> {
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext("2d");
    if (!context) return "light";
    context.drawImage(bitmap, 0, 0, 32, 32);
    bitmap.close();
    const { data } = context.getImageData(0, 0, 32, 32);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    return sum / (data.length / 4) < 110 ? "dark" : "light";
  } catch {
    return "light";
  }
}
