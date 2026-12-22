"use client";

import { useEffect, useMemo, useState, type DragEvent } from "react";
import { FolderOpen, ImagePlus, Link2Off, RefreshCw, RotateCcw, Wallpaper } from "lucide-react";
import { useWallpaper } from "@/components/WallpaperProvider";
import { WALLPAPER_PRESETS, type WeWallpaperType } from "@/lib/wallpaper/store";
import styles from "./Wallpaper.module.css";

const TYPE_LABELS: Record<WeWallpaperType, string> = {
  video: "视频壁纸",
  web: "网页壁纸 · 离线运行",
  scene: "场景壁纸 · 预览图",
  application: "应用壁纸 · 预览图",
  unknown: "未知类型 · 预览图",
};

export function WallpaperSettingsSection() {
  const wallpaper = useWallpaper();
  const { prefs, theme } = wallpaper;
  const [search, setSearch] = useState("");

  const entries = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return keyword
      ? wallpaper.workshopEntries.filter((entry) => entry.title.toLowerCase().includes(keyword))
      : wallpaper.workshopEntries;
  }, [search, wallpaper.workshopEntries]);

  // 工坊预览图 object URL，随列表变化统一回收。
  const thumbUrls = useMemo(() => {
    const urls = new Map<string, string>();
    for (const entry of wallpaper.workshopEntries) {
      if (entry.previewBlob) urls.set(entry.id, URL.createObjectURL(entry.previewBlob));
    }
    return urls;
  }, [wallpaper.workshopEntries]);
  useEffect(() => () => thumbUrls.forEach((url) => URL.revokeObjectURL(url)), [thumbUrls]);

  function onDrop(event: DragEvent) {
    event.preventDefault();
    const file = event.dataTransfer.files?.[0];
    if (file) void wallpaper.uploadImage(file);
  }

  return (
    <section className="panel" id="wallpaper" aria-labelledby="wallpaper-heading">
      <div className="panel-header">
        <div>
          <h2 id="wallpaper-heading">壁纸（液态玻璃）</h2>
          <p>
            壁纸图片与文件夹授权只保存在当前设备、按账号隔离，不会同步到其他设备；
            只有主题偏好本身跨设备同步。
            {theme !== "liquid-glass" && "当前不是液态玻璃主题，切换后即可看到壁纸效果。"}
          </p>
        </div>
        <Wallpaper size={21} aria-hidden="true" />
      </div>
      <div className={styles.body}>
        <div>
          <p className={styles.groupLabel}>预设背景</p>
          <div className={styles.presetGrid} role="radiogroup" aria-label="预设背景">
            {WALLPAPER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={prefs.kind === "preset" && prefs.presetId === preset.id}
                className={styles.presetCard}
                onClick={() => wallpaper.setPreset(preset.id)}
              >
                <span className={styles.presetSwatch} style={{ background: preset.background }} aria-hidden="true" />
                <span className={styles.presetName}>{preset.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className={styles.groupLabel}>本地图片</p>
          <label
            className={styles.dropZone}
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
          >
            <input
              type="file"
              accept="image/*"
              aria-label="上传本地图片作为壁纸"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void wallpaper.uploadImage(file);
                event.target.value = "";
              }}
            />
            <ImagePlus size={22} aria-hidden="true" />
            <span>
              {prefs.kind === "upload" && prefs.upload
                ? `当前壁纸：${prefs.upload.name}，点击或拖放可更换`
                : "点击选择或拖放图片到这里（JPG / PNG / WebP 等，最大 25MB）"}
            </span>
          </label>
        </div>

        <div className={styles.sliders}>
          <div className={styles.sliderRow}>
            <label htmlFor="wallpaper-blur">
              背景模糊 <output>{prefs.blur}px</output>
            </label>
            <input
              id="wallpaper-blur"
              type="range"
              min={0}
              max={24}
              step={1}
              value={prefs.blur}
              onChange={(event) => wallpaper.setBlur(Number(event.target.value))}
            />
          </div>
          <div className={styles.sliderRow}>
            <label htmlFor="wallpaper-darken">
              背景暗化 <output>{Math.round(prefs.darken * 100)}%</output>
            </label>
            <input
              id="wallpaper-darken"
              type="range"
              min={0}
              max={70}
              step={1}
              value={Math.round(prefs.darken * 100)}
              onChange={(event) => wallpaper.setDarken(Number(event.target.value) / 100)}
            />
          </div>
        </div>

        <div>
          <p className={styles.groupLabel}>Wallpaper Engine</p>
          {wallpaper.directorySupport === "checking" ? (
            <p className={styles.hint}>正在检测浏览器文件夹连接能力…</p>
          ) : wallpaper.directorySupport === "supported" ? (
            <>
              <p className={styles.hint}>
                在装有 Wallpaper Engine 的 Windows 电脑上用 Chrome / Edge 打开，
                选择 Steam 的 <code>steamapps\workshop\content\431960</code> 文件夹（只读扫描，不修改、不上传）。
                视频壁纸静音循环播放；网页壁纸离线运行，外部请求一律拦截；场景壁纸显示预览图。
              </p>
              <div className={styles.actions} style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="button small"
                  disabled={wallpaper.busy}
                  onClick={() => void wallpaper.connectWorkshop()}
                >
                  <FolderOpen size={16} aria-hidden="true" />
                  {wallpaper.workshopEntries.length ? "重新选择工坊文件夹" : "连接 Wallpaper Engine 文件夹"}
                </button>
                {wallpaper.needsReauthorize && (
                  <button
                    type="button"
                    className="button small"
                    disabled={wallpaper.busy}
                    onClick={() => void wallpaper.reauthorizeWorkshop()}
                  >
                    <RefreshCw size={16} aria-hidden="true" />
                    重新授权并连接
                  </button>
                )}
                {(wallpaper.workshopEntries.length > 0 || prefs.workshopHandle !== undefined) && (
                  <button type="button" className="button small" onClick={wallpaper.disconnectWorkshop}>
                    <Link2Off size={16} aria-hidden="true" />
                    断开连接
                  </button>
                )}
              </div>
              {wallpaper.workshopEntries.length > 0 && (
                <>
                  <div className={styles.actions} style={{ marginTop: 12 }}>
                    <input
                      type="search"
                      className="analytics-input"
                      placeholder="搜索壁纸标题"
                      aria-label="搜索壁纸标题"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                    <span className={styles.hint}>共 {wallpaper.workshopEntries.length} 张，点击应用</span>
                  </div>
                  <div className={styles.weGrid} style={{ marginTop: 10 }}>
                    {entries.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        className={styles.weCard}
                        aria-pressed={prefs.kind === "we" && prefs.we?.wallpaperId === entry.id}
                        onClick={() => void wallpaper.applyWorkshopWallpaper(entry)}
                      >
                        {thumbUrls.get(entry.id) ? (
                          // 工坊预览图为本地 blob，不走 next/image 优化。
                          // eslint-disable-next-line @next/next/no-img-element
                          <img className={styles.weThumb} src={thumbUrls.get(entry.id)} alt="" loading="lazy" />
                        ) : (
                          <span className={styles.weThumb} aria-hidden="true" />
                        )}
                        <span className={styles.weMeta}>
                          <span className={styles.weTitle}>{entry.title}</span>
                          <span className={styles.weBadge}>{TYPE_LABELS[entry.type]}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </>
          ) : (
            <p className={styles.hint}>
              当前浏览器不支持文件夹连接（Safari / Firefox / 手机浏览器暂不支持）。
              请在 Windows 电脑上用 Chrome / Edge 连接 Wallpaper Engine；
              本机仍可使用上方预设与本地图片壁纸。
            </p>
          )}
        </div>

        <div className={styles.actions}>
          <button type="button" className="button small" onClick={wallpaper.resetWallpaper}>
            <RotateCcw size={16} aria-hidden="true" />
            恢复默认蓝天
          </button>
          {wallpaper.status && (
            <p className={styles.status} role="status">
              {wallpaper.status}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
