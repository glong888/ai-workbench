/**
 * Wallpaper Engine 工坊目录连接（#42）。
 *
 * 用户用 File System Access API 选取 steamapps/workshop/content/431960，
 * 本机只读扫描每个订阅壁纸的 project.json。句柄只存本机 IndexedDB，
 * 授权失效时由界面提示重新授权，不假装已连接。场景壁纸无法在浏览器
 * 渲染，用预览图；视频壁纸静音循环；网页壁纸走 web.ts 的离线化构建。
 */

import type { WeWallpaperType } from "./store";

/** 最小结构类型：真实 FileSystemDirectoryHandle 与 E2E 模拟句柄都满足。 */
export interface DirectoryHandleLike {
  name: string;
  kind: "directory";
  entries(): AsyncIterableIterator<[string, FileSystemHandleLike]>;
  getDirectoryHandle(name: string): Promise<DirectoryHandleLike>;
  getFileHandle(name: string): Promise<FileHandleLike>;
  queryPermission?(options: { mode: "read" }): Promise<PermissionState>;
  requestPermission?(options: { mode: "read" }): Promise<PermissionState>;
}

export interface FileHandleLike {
  name: string;
  kind: "file";
  getFile(): Promise<File>;
}

export type FileSystemHandleLike = DirectoryHandleLike | FileHandleLike;

export interface WeWallpaperEntry {
  /** 工坊目录下的子文件夹名（通常是数字 ID）。 */
  id: string;
  /** 相对于用户所选根目录句柄的规范化路径段（单张壁纸目录为 []）。 */
  relativePath: string[];
  title: string;
  type: WeWallpaperType;
  file?: string;
  previewName?: string;
  previewBlob?: Blob;
  dir: DirectoryHandleLike;
}

export function supportsDirectoryPicker(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

export async function pickWorkshopDirectory(): Promise<DirectoryHandleLike> {
  const picker = (
    window as unknown as {
      showDirectoryPicker: (options?: { mode?: string }) => Promise<DirectoryHandleLike>;
    }
  ).showDirectoryPicker;
  return picker({ mode: "read" });
}

function normalizeType(value: unknown): WeWallpaperType {
  const type = typeof value === "string" ? value.toLowerCase() : "";
  if (type === "video" || type === "web" || type === "scene" || type === "application") return type;
  return "unknown";
}

async function readFile(dir: DirectoryHandleLike, name: string): Promise<File | null> {
  try {
    return await (await dir.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

function normalizeRelativePath(segments: readonly string[] | undefined): string[] | null {
  if (!segments) return null;
  const out: string[] = [];
  for (const segment of segments) {
    if (
      typeof segment !== "string" ||
      !segment ||
      segment === "." ||
      segment === ".." ||
      segment.includes("/") ||
      segment.includes("\\")
    ) {
      return null;
    }
    out.push(segment);
  }
  return out;
}

async function getChildDirectory(
  parent: DirectoryHandleLike,
  segment: string,
): Promise<DirectoryHandleLike | null> {
  try {
    return await parent.getDirectoryHandle(segment);
  } catch {
    try {
      for await (const [name, handle] of parent.entries()) {
        if (name.toLowerCase() === segment.toLowerCase() && handle.kind === "directory") {
          return handle as DirectoryHandleLike;
        }
      }
    } catch {
      return null;
    }
    return null;
  }
}

async function readEntry(
  id: string,
  dir: DirectoryHandleLike,
  relativePath: string[],
): Promise<WeWallpaperEntry | null> {
  const projectFile = await readFile(dir, "project.json");
  if (!projectFile) return null;
  let project: Record<string, unknown>;
  try {
    project = JSON.parse(await projectFile.text()) as Record<string, unknown>;
  } catch {
    return null;
  }
  const previewName =
    typeof project.preview === "string" && project.preview.length <= 512
      ? project.preview
      : undefined;
  const previewFile = previewName ? await readFile(dir, previewName) : null;
  return {
    id,
    relativePath,
    title:
      typeof project.title === "string" && project.title
        ? project.title.slice(0, 200)
        : id,
    type: normalizeType(project.type),
    file:
      typeof project.file === "string" && project.file.length <= 512
        ? project.file
        : undefined,
    previewName,
    // 预览图只作回退与列表缩略，过大的不读进内存。
    previewBlob:
      previewFile && previewFile.size <= 5 * 1024 * 1024 ? previewFile : undefined,
    dir,
  };
}

/**
 * 扫描工坊目录：支持三种入口——
 * 1. 单张壁纸目录本身（含 project.json，relativePath = []）；
 * 2. 431960 工坊目录（子目录含 project.json，relativePath = [id]）；
 * 3. 上级目录（如 content 或 workshop，下钻 431960 或 content/431960，
 *    relativePath = ["431960", id] / ["content", "431960", id]）。
 */
export async function scanWorkshopDirectory(
  root: DirectoryHandleLike,
  prefix: readonly string[] = [],
): Promise<WeWallpaperEntry[]> {
  const single = await readEntry(root.name, root, [...prefix]);
  if (single) return [single];
  const entries: WeWallpaperEntry[] = [];
  for await (const [name, handle] of root.entries()) {
    if (handle.kind !== "directory" || entries.length >= 500) continue;
    const entry = await readEntry(name, handle as DirectoryHandleLike, [...prefix, name]);
    if (entry) entries.push(entry);
  }
  if (entries.length === 0 && prefix.length === 0) {
    // 用户可能选了 steamapps/workshop/content 或 workshop 上层目录，下钻找 431960。
    const workshop = await getChildDirectory(root, "431960");
    if (workshop) {
      return scanWorkshopDirectory(workshop, ["431960"]);
    }
    const content = await getChildDirectory(root, "content");
    if (content) {
      const workshopInContent = await getChildDirectory(content, "431960");
      if (workshopInContent) {
        return scanWorkshopDirectory(workshopInContent, ["content", "431960"]);
      }
    }
    return [];
  }
  return entries.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
}

/**
 * 为某张壁纸的子目录生成资源解析器：按 posix 相对路径逐级取句柄，
 * 大小写不敏感兜底（Windows 工坊文件大小写经常与引用不一致）。
 */
export function wallpaperResourceResolver(dir: DirectoryHandleLike) {
  const listingCache = new Map<string, Map<string, FileSystemHandleLike>>();
  async function listing(current: DirectoryHandleLike, cacheKey: string) {
    let cached = listingCache.get(cacheKey);
    if (!cached) {
      cached = new Map();
      for await (const [name, handle] of current.entries()) cached.set(name.toLowerCase(), handle);
      listingCache.set(cacheKey, cached);
    }
    return cached;
  }
  return async (path: string): Promise<Blob | null> => {
    const segments = path.split("/").filter(Boolean);
    let current = dir;
    let prefix = "";
    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i];
      const isLast = i === segments.length - 1;
      try {
        if (isLast) return await (await current.getFileHandle(segment)).getFile();
        current = await current.getDirectoryHandle(segment);
      } catch {
        const entries = await listing(current, prefix);
        const handle = entries.get(segment.toLowerCase());
        if (!handle) return null;
        if (isLast) {
          return handle.kind === "file" ? await (handle as FileHandleLike).getFile() : null;
        }
        if (handle.kind !== "directory") return null;
        current = handle as DirectoryHandleLike;
      }
      prefix = prefix ? `${prefix}/${segment}` : segment;
    }
    return null;
  };
}

/** 检查已保存句柄的读权限；无句柄或 API 不支持时返回 "denied"。 */
export async function directoryPermission(handle: unknown): Promise<PermissionState> {
  const dir = handle as DirectoryHandleLike | undefined;
  if (!dir || typeof dir.queryPermission !== "function") return "denied";
  try {
    return await dir.queryPermission({ mode: "read" });
  } catch {
    return "denied";
  }
}

export async function requestDirectoryPermission(handle: unknown): Promise<PermissionState> {
  const dir = handle as DirectoryHandleLike | undefined;
  if (!dir || typeof dir.requestPermission !== "function") return "denied";
  try {
    return await dir.requestPermission({ mode: "read" });
  } catch {
    return "denied";
  }
}

/**
 * 统一解析某张壁纸的实际目录句柄，供首次应用与刷新恢复共用：
 * - 有规范化 relativePath 时按路径逐级定位（[] 为单张壁纸目录本身、["111"] 为 431960 子目录、
 *   ["431960", "111"] 为上级目录 content 下的子目录），拒绝路径逃逸并校验 project.json 存在；
 * - 未保存 relativePath 的旧记录按与 scanWorkshopDirectory 一致的三种入口顺序兜底查找。
 */
export async function resolveWallpaperDirectory(
  root: unknown,
  target: { wallpaperId: string; relativePath?: readonly string[] },
): Promise<DirectoryHandleLike | null> {
  const dir = root as DirectoryHandleLike | undefined;
  if (!dir) return null;

  if (target.relativePath !== undefined) {
    const normalized = normalizeRelativePath(target.relativePath);
    if (normalized === null) return null;
    let current: DirectoryHandleLike = dir;
    for (const segment of normalized) {
      const child = await getChildDirectory(current, segment);
      if (!child) return null;
      current = child;
    }
    const project = await readFile(current, "project.json");
    return project ? current : null;
  }

  // 兼容未保存 relativePath 的历史记录：按单张目录 -> 直接子目录 -> 431960/id -> content/431960/id 解析。
  const rootProject = await readFile(dir, "project.json");
  if (rootProject && dir.name.toLowerCase() === target.wallpaperId.toLowerCase()) {
    return dir;
  }
  const direct = await getChildDirectory(dir, target.wallpaperId);
  if (direct && (await readFile(direct, "project.json"))) {
    return direct;
  }
  const workshop = await getChildDirectory(dir, "431960");
  if (workshop) {
    const nested = await getChildDirectory(workshop, target.wallpaperId);
    if (nested && (await readFile(nested, "project.json"))) return nested;
  }
  const content = await getChildDirectory(dir, "content");
  if (content) {
    const workshopInContent = await getChildDirectory(content, "431960");
    if (workshopInContent) {
      const nested = await getChildDirectory(workshopInContent, target.wallpaperId);
      if (nested && (await readFile(nested, "project.json"))) return nested;
    }
  }
  return null;
}

/** 兼容旧调用名，内部委托给统一的 resolveWallpaperDirectory。 */
export async function wallpaperSubdirectory(
  root: unknown,
  wallpaperId: string,
  relativePath?: readonly string[],
): Promise<DirectoryHandleLike | null> {
  return resolveWallpaperDirectory(root, { wallpaperId, relativePath });
}
