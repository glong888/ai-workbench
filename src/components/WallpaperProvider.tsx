"use client";

/**
 * 液态玻璃壁纸层与状态（#42）。
 *
 * 主题偏好本身按账号同步到服务端；壁纸（预设选择、上传图片、Wallpaper
 * Engine 文件夹句柄、模糊/暗化）只存本机 IndexedDB 并按账号隔离。
 * 背景层仅在 liquid-glass 主题下渲染，切换到其他主题即卸载视频/iframe。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  getServerThemeState,
  getThemeState,
  subscribeTheme,
  type AppliedThemeId,
} from "@/lib/theme";
import {
  DEFAULT_WALLPAPER_PREFS,
  estimateImageTone,
  loadWallpaperPrefs,
  saveWallpaperPrefs,
  wallpaperPreset,
  type WallpaperPrefs,
} from "@/lib/wallpaper/store";
import {
  directoryPermission,
  pickWorkshopDirectory,
  requestDirectoryPermission,
  resolveWallpaperDirectory,
  scanWorkshopDirectory,
  supportsDirectoryPicker,
  wallpaperResourceResolver,
  type DirectoryHandleLike,
  type WeWallpaperEntry,
} from "@/lib/wallpaper/engine";
import { buildWebWallpaper } from "@/lib/wallpaper/web";
import styles from "./Wallpaper.module.css";

export type DirectorySupportState = "checking" | "supported" | "unsupported";

export interface WallpaperControl {
  prefs: WallpaperPrefs;
  theme: AppliedThemeId;
  /** 文件夹连接能力状态：服务端与客户端首帧均为 checking，挂载后再展示对应控件，避免 hydration 冲突。 */
  directorySupport: DirectorySupportState;
  /** 文件夹连接是否可用（Chromium 系浏览器，挂载后为 true）。 */
  directorySupported: boolean;
  /** 已扫描的工坊壁纸列表（未连接时为空）。 */
  workshopEntries: WeWallpaperEntry[];
  /** 已保存句柄但需要用户重新授权。 */
  needsReauthorize: boolean;
  busy: boolean;
  /** 最近一次壁纸操作的状态/错误说明（回退预览图等如实提示）。 */
  status: string;
  setPreset: (presetId: string) => void;
  uploadImage: (file: File) => Promise<void>;
  setBlur: (value: number) => void;
  setDarken: (value: number) => void;
  connectWorkshop: () => Promise<void>;
  reauthorizeWorkshop: () => Promise<void>;
  applyWorkshopWallpaper: (entry: WeWallpaperEntry) => Promise<void>;
  disconnectWorkshop: () => void;
  resetWallpaper: () => void;
}

const noop = () => {};
const defaultControl: WallpaperControl = {
  prefs: DEFAULT_WALLPAPER_PREFS,
  theme: "classic",
  directorySupport: "checking",
  directorySupported: false,
  workshopEntries: [],
  needsReauthorize: false,
  busy: false,
  status: "",
  setPreset: noop,
  uploadImage: async () => {},
  setBlur: noop,
  setDarken: noop,
  connectWorkshop: async () => {},
  reauthorizeWorkshop: async () => {},
  applyWorkshopWallpaper: async () => {},
  disconnectWorkshop: noop,
  resetWallpaper: noop,
};

const WallpaperContext = createContext<WallpaperControl>(defaultControl);
export const useWallpaper = () => useContext(WallpaperContext);

type LayerContent =
  | { kind: "preset"; background: string }
  | { kind: "image"; url: string }
  | { kind: "video"; url: string; poster?: string }
  | { kind: "web"; url: string };

const subscribeNoop = () => () => {};
const serverDirectorySupport = (): DirectorySupportState => "checking";
const clientDirectorySupport = (): DirectorySupportState =>
  supportsDirectoryPicker() ? "supported" : "unsupported";

export function WallpaperProvider({ userId, children }: { userId: number; children?: ReactNode }) {
  const { theme } = useSyncExternalStore(subscribeTheme, getThemeState, getServerThemeState);
  const directorySupport = useSyncExternalStore(
    subscribeNoop,
    clientDirectorySupport,
    serverDirectorySupport,
  );
  const directorySupported = directorySupport === "supported";
  const [prefs, setPrefs] = useState<WallpaperPrefs>(DEFAULT_WALLPAPER_PREFS);
  const [loadedFor, setLoadedFor] = useState<number | null>(null);
  const [entries, setEntries] = useState<WeWallpaperEntry[]>([]);
  const [needsReauthorize, setNeedsReauthorize] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [layer, setLayer] = useState<LayerContent>({
    kind: "preset",
    background: wallpaperPreset("sky").background,
  });
  const blobUrlsRef = useRef<string[]>([]);

  const replaceBlobUrls = useCallback((urls: string[]) => {
    for (const url of blobUrlsRef.current) URL.revokeObjectURL(url);
    blobUrlsRef.current = urls;
  }, []);

  const persist = useCallback(
    (next: WallpaperPrefs) => {
      setPrefs(next);
      void saveWallpaperPrefs(userId, next).catch(() =>
        setStatus("壁纸偏好保存到本机失败，本次会话内仍生效"),
      );
    },
    [userId],
  );

  // 切账号时先回到默认，避免串显他人壁纸（render 期调整，与 CommandPalette 同模式）。
  const [prevUserId, setPrevUserId] = useState(userId);
  if (userId !== prevUserId) {
    setPrevUserId(userId);
    setPrefs(DEFAULT_WALLPAPER_PREFS);
    setEntries([]);
    setNeedsReauthorize(false);
    setStatus("");
    setLoadedFor(null);
  }

  // 按账号加载本机壁纸。
  useEffect(() => {
    let cancelled = false;
    void loadWallpaperPrefs(userId).then(async (loaded) => {
      if (cancelled) return;
      setPrefs(loaded);
      setLoadedFor(userId);
      if (loaded.workshopHandle) {
        const permission = await directoryPermission(loaded.workshopHandle);
        if (cancelled) return;
        if (permission === "granted") {
          try {
            const scanned = await scanWorkshopDirectory(loaded.workshopHandle as DirectoryHandleLike);
            if (!cancelled) setEntries(scanned);
          } catch {
            if (!cancelled) setNeedsReauthorize(true);
          }
        } else {
          setNeedsReauthorize(true);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // 玻璃色调：深色壁纸时切换为白字深玻璃，保证可读性。
  useEffect(() => {
    if (theme === "liquid-glass") {
      document.documentElement.dataset.glassTone = prefs.tone;
    } else {
      delete document.documentElement.dataset.glassTone;
    }
  }, [theme, prefs.tone]);

  // 解析当前壁纸为可渲染的背景层内容。只依赖壁纸身份相关字段，
  // 模糊/暗化滑杆变化不重建视频/网页壁纸。
  const { kind: prefsKind, presetId: prefsPresetId, upload: prefsUpload, we: prefsWe, workshopHandle: prefsHandle } = prefs;
  useEffect(() => {
    if (theme !== "liquid-glass" || loadedFor !== userId) return;
    let cancelled = false;
    const presetLayer: LayerContent = {
      kind: "preset",
      background: wallpaperPreset(prefsPresetId).background,
    };
    const previewLayer = (): LayerContent => {
      if (prefsWe?.previewBlob) {
        const url = URL.createObjectURL(prefsWe.previewBlob);
        replaceBlobUrls([url]);
        return { kind: "image", url };
      }
      replaceBlobUrls([]);
      return presetLayer;
    };

    void (async () => {
      if (prefsKind === "preset") {
        replaceBlobUrls([]);
        if (!cancelled) setLayer(presetLayer);
        return;
      }
      if (prefsKind === "upload" && prefsUpload) {
        const url = URL.createObjectURL(prefsUpload.blob);
        replaceBlobUrls([url]);
        if (!cancelled) setLayer({ kind: "image", url });
        return;
      }
      if (prefsKind !== "we" || !prefsWe) {
        replaceBlobUrls([]);
        if (!cancelled) setLayer(presetLayer);
        return;
      }
      const we = prefsWe;
      if (we.type === "scene" || we.type === "application" || we.type === "unknown") {
        if (!cancelled) {
          setLayer(previewLayer());
          setStatus(
            we.type === "scene"
              ? "场景壁纸无法在浏览器中渲染，已用预览图作背景"
              : "该壁纸类型不支持在浏览器中运行，已用预览图作背景",
          );
        }
        return;
      }
      const handle = we.dirHandle ?? prefsHandle;
      const permission = await directoryPermission(handle);
      if (cancelled) return;
      if (permission !== "granted") {
        setNeedsReauthorize(true);
        setLayer(previewLayer());
        setStatus("Wallpaper Engine 文件夹需要重新授权，当前显示预览图");
        return;
      }
      const subdir = await resolveWallpaperDirectory(handle, {
        wallpaperId: we.wallpaperId,
        relativePath: we.relativePath,
      });
      if (cancelled) return;
      if (!subdir) {
        setLayer(previewLayer());
        setStatus("工坊目录里找不到这张壁纸，已回退预览图");
        return;
      }
      const resolve = wallpaperResourceResolver(subdir);
      if (we.type === "video") {
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const blob = we.file ? await resolve(we.file) : null;
        if (cancelled) return;
        if (!blob || reducedMotion) {
          setLayer(previewLayer());
          setStatus(
            reducedMotion ? "已按系统「减少动态效果」设置显示预览图" : "视频文件不存在，已回退预览图",
          );
          return;
        }
        const url = URL.createObjectURL(blob);
        const poster = we.previewBlob ? URL.createObjectURL(we.previewBlob) : undefined;
        replaceBlobUrls(poster ? [url, poster] : [url]);
        setLayer({ kind: "video", url, poster });
        return;
      }
      // 网页壁纸：离线化构建，失败回退预览图并说明原因。
      const built = await buildWebWallpaper(we.file || "index.html", resolve);
      if (cancelled) {
        if (built.ok) built.blobUrls.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      if (!built.ok) {
        setLayer(previewLayer());
        setStatus(`${built.reason}（${built.missing.slice(0, 3).join("、")}）`);
        return;
      }
      replaceBlobUrls(built.blobUrls);
      setLayer({ kind: "web", url: built.url });
      setStatus(
        built.externalStripped > 0
          ? `网页壁纸已离线运行，已剥离 ${built.externalStripped} 个外部引用`
          : "网页壁纸已离线运行",
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [theme, prefsKind, prefsPresetId, prefsUpload, prefsWe, prefsHandle, loadedFor, userId, reloadNonce, replaceBlobUrls]);

  useEffect(() => () => replaceBlobUrls([]), [replaceBlobUrls]);

  // 网页壁纸反复尝试自行跳转时，外层看门狗通知顶层：回退预览图，不假装已应用。
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown } | null;
      if (!data || data.type !== "aiw-wallpaper-nav-blocked") return;
      const frame = document.querySelector<HTMLIFrameElement>("[data-wallpaper-layer] iframe");
      if (!frame || event.source !== frame.contentWindow) return;
      if (prefs.we?.previewBlob) {
        const url = URL.createObjectURL(prefs.we.previewBlob);
        replaceBlobUrls([url]);
        setLayer({ kind: "image", url });
      } else {
        replaceBlobUrls([]);
        setLayer({
          kind: "preset",
          background: wallpaperPreset(prefs.presetId).background,
        });
      }
      setStatus("网页壁纸反复尝试跳转到外部页面，已拦截并回退预览图");
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [prefs.we, prefs.presetId, replaceBlobUrls]);

  const setPreset = useCallback(
    (presetId: string) => {
      const preset = wallpaperPreset(presetId);
      setStatus("");
      persist({ ...prefs, kind: "preset", presetId: preset.id, tone: preset.tone });
    },
    [persist, prefs],
  );

  const uploadImage = useCallback(
    async (file: File) => {
      if (!file.type.startsWith("image/")) {
        setStatus("请选择图片文件作为壁纸");
        return;
      }
      if (file.size > 25 * 1024 * 1024) {
        setStatus("图片超过 25MB，请压缩后再上传");
        return;
      }
      try {
        const bitmap = await createImageBitmap(file);
        const pixels = bitmap.width * bitmap.height;
        bitmap.close();
        if (pixels > 40_000_000) {
          setStatus("图片像素超过 4000 万，请缩小后再上传");
          return;
        }
      } catch {
        setStatus("无法读取这张图片，请换一张试试");
        return;
      }
      const tone = await estimateImageTone(file);
      setStatus("");
      persist({ ...prefs, kind: "upload", tone, upload: { blob: file, name: file.name } });
    },
    [persist, prefs],
  );

  const setBlur = useCallback(
    (value: number) => persist({ ...prefs, blur: Math.min(24, Math.max(0, value)) }),
    [persist, prefs],
  );
  const setDarken = useCallback(
    (value: number) => persist({ ...prefs, darken: Math.min(0.7, Math.max(0, value)) }),
    [persist, prefs],
  );

  const connectWorkshop = useCallback(async () => {
    if (!directorySupported) {
      setStatus("当前浏览器不支持文件夹连接，请用 Chrome / Edge，或改用上传图片与预设");
      return;
    }
    setBusy(true);
    try {
      const handle = await pickWorkshopDirectory();
      const scanned = await scanWorkshopDirectory(handle);
      setEntries(scanned);
      setNeedsReauthorize(false);
      // 若当前已应用工坊壁纸且新选目录里能找到同一张，同步更新其相对路径与目录句柄。
      const matched =
        prefs.kind === "we" && prefs.we
          ? scanned.find((item) => item.id === prefs.we?.wallpaperId)
          : undefined;
      const nextWe =
        matched && prefs.we
          ? { ...prefs.we, relativePath: matched.relativePath, dirHandle: handle }
          : prefs.we;
      persist({ ...prefs, workshopHandle: handle, we: nextWe });
      setStatus(
        scanned.length
          ? `已连接工坊目录，找到 ${scanned.length} 张壁纸`
          : "该目录下没有找到壁纸，请确认选的是 steamapps/workshop/content/431960",
      );
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setStatus("连接文件夹失败，请重试");
    } finally {
      setBusy(false);
    }
  }, [directorySupported, persist, prefs]);

  const reauthorizeWorkshop = useCallback(async () => {
    const handle = prefs.we?.dirHandle ?? prefs.workshopHandle;
    if (!handle) return;
    setBusy(true);
    try {
      const permission = await requestDirectoryPermission(handle);
      if (permission !== "granted") {
        setStatus("未获得文件夹读取授权，继续显示预览图");
        return;
      }
      setNeedsReauthorize(false);
      const scanned = await scanWorkshopDirectory(handle as DirectoryHandleLike);
      setEntries(scanned);
      // 触发背景层重新解析当前壁纸。
      setReloadNonce((value) => value + 1);
      setStatus("已重新授权，壁纸恢复");
    } catch {
      setStatus("重新授权失败，请重新连接文件夹");
    } finally {
      setBusy(false);
    }
  }, [prefs]);

  const applyWorkshopWallpaper = useCallback(
    async (entry: WeWallpaperEntry) => {
      const tone = entry.previewBlob ? await estimateImageTone(entry.previewBlob) : "dark";
      const rootHandle = prefs.workshopHandle ?? entry.dir;
      const relativePath = prefs.workshopHandle ? entry.relativePath : [];
      setStatus("");
      persist({
        ...prefs,
        kind: "we",
        tone,
        we: {
          wallpaperId: entry.id,
          relativePath,
          title: entry.title,
          type: entry.type,
          file: entry.file,
          previewBlob:
            entry.previewBlob && entry.previewBlob.size <= 5 * 1024 * 1024 ? entry.previewBlob : undefined,
          dirHandle: rootHandle,
        },
      });
    },
    [persist, prefs],
  );

  const disconnectWorkshop = useCallback(() => {
    setEntries([]);
    setNeedsReauthorize(false);
    setStatus("已断开 Wallpaper Engine 文件夹连接");
    persist({
      ...prefs,
      workshopHandle: undefined,
      kind: prefs.kind === "we" ? "preset" : prefs.kind,
      we: undefined,
      tone: prefs.kind === "we" ? wallpaperPreset(prefs.presetId).tone : prefs.tone,
    });
  }, [persist, prefs]);

  const resetWallpaper = useCallback(() => {
    setStatus("");
    persist({ ...DEFAULT_WALLPAPER_PREFS, workshopHandle: prefs.workshopHandle });
  }, [persist, prefs.workshopHandle]);

  const control = useMemo<WallpaperControl>(
    () => ({
      prefs,
      theme,
      directorySupport,
      directorySupported,
      workshopEntries: entries,
      needsReauthorize,
      busy,
      status,
      setPreset,
      uploadImage,
      setBlur,
      setDarken,
      connectWorkshop,
      reauthorizeWorkshop,
      applyWorkshopWallpaper,
      disconnectWorkshop,
      resetWallpaper,
    }),
    [
      prefs, theme, directorySupport, directorySupported, entries, needsReauthorize, busy, status,
      setPreset, uploadImage, setBlur, setDarken, connectWorkshop,
      reauthorizeWorkshop, applyWorkshopWallpaper, disconnectWorkshop, resetWallpaper,
    ],
  );

  return (
    <WallpaperContext value={control}>
      {theme === "liquid-glass" && (
        <div className={styles.layer} aria-hidden="true" data-wallpaper-layer="">
          <div
            className={styles.layerMedia}
            style={{
              filter: prefs.blur > 0 ? `blur(${prefs.blur}px)` : undefined,
              transform: prefs.blur > 0 ? "scale(1.06)" : undefined,
            }}
          >
            {layer.kind === "preset" && (
              <div className={styles.layerFill} style={{ background: layer.background }} />
            )}
            {layer.kind === "image" && (
              // 本地 blob 壁纸图，不走 next/image 优化。
              // eslint-disable-next-line @next/next/no-img-element
              <img className={styles.layerFill} src={layer.url} alt="" />
            )}
            {layer.kind === "video" && (
              <video
                className={styles.layerFill}
                src={layer.url}
                poster={layer.poster}
                autoPlay
                muted
                loop
                playsInline
              />
            )}
            {layer.kind === "web" && (
              <iframe
                className={styles.layerFill}
                src={layer.url}
                title="网页壁纸"
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                tabIndex={-1}
                allow="autoplay 'none'; camera 'none'; microphone 'none'; geolocation 'none'; fullscreen 'none'; payment 'none'; usb 'none'; serial 'none'; hid 'none'; bluetooth 'none'; midi 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'; screen-wake-lock 'none'; gamepad 'none'; xr-spatial-tracking 'none'"
              />
            )}
          </div>
          {prefs.darken > 0 && (
            <div className={styles.layerDarken} style={{ opacity: prefs.darken }} />
          )}
        </div>
      )}
      {children}
    </WallpaperContext>
  );
}
