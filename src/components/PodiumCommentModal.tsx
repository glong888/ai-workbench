"use client";

import { workspaceHeaders } from "@/lib/workspace-client";

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { Bookmark, CloudRain, CloudUpload, Send, Sparkles, Trash2, Upload, X } from "lucide-react";
import { AnimatedEmoji, type CustomEmojiAssetInput } from "@/components/AnimatedEmoji";
import { AvatarDisplay } from "@/components/AvatarDisplay";
import { apiRequest } from "@/components/ClientPage";
import { useToast } from "@/components/ToastProvider";
import {
  countVisualUnits,
  MAX_COMMENT_EMOJIS,
  MAX_COMMENT_VISUAL_UNITS,
  sanitizeCommentText,
  type PodiumCommentRecord,
  type PodiumCommentScope,
} from "@/lib/podium-comments";
import {
  CUSTOM_EMOJI_ACCEPT,
  CUSTOM_EMOJI_FORMAT_HINT,
  getPodiumEmoji,
  MAX_CUSTOM_EMOJI_LABEL_LENGTH,
  MAX_CUSTOM_EMOJIS_PER_USER,
  PODIUM_EMOJIS,
  PODIUM_EMOJI_TABS,
  sanitizeCustomEmojiLabel,
  type CustomEmojiFormat,
  type PodiumEmojiTab,
  type ServerCustomEmojiRecord,
  type ServerCustomEmojisResponse,
} from "@/lib/podium-emojis";
import {
  deleteLocalCustomEmoji,
  inspectClientEmojiFile,
  listLocalCustomEmojis,
  saveLocalCustomEmoji,
  type LocalCustomEmojiRecord,
} from "@/lib/podium-local-emojis";
import styles from "./PodiumCommentModal.module.css";

interface StagedCustomEmoji {
  file: File;
  format: CustomEmojiFormat;
  mimeType: string;
  bytes: ArrayBuffer;
  label: string;
}

interface PodiumCommentModalProps {
  scope: PodiumCommentScope;
  scopeLabel: string;
  targetName: string;
  targetAvatarUrl?: string;
  stale: boolean;
  comments: PodiumCommentRecord[];
  loading: boolean;
  loadError: string;
  onRetry: () => void;
  autoRainEnabled: boolean;
  onToggleAutoRain: () => void;
  onReplayRain: () => void;
  onPreviewLocalDrop: (emoji: LocalCustomEmojiRecord) => void;
  onCommentCreated: (comment: PodiumCommentRecord) => void;
  onCommentDeleted: () => void;
  onClose: () => void;
}

function formatCommentTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(ms).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

export function PodiumCommentModal({
  scope,
  scopeLabel,
  targetName,
  targetAvatarUrl,
  stale,
  comments,
  loading,
  loadError,
  onRetry,
  autoRainEnabled,
  onToggleAutoRain,
  onReplayRain,
  onPreviewLocalDrop,
  onCommentCreated,
  onCommentDeleted,
  onClose,
}: PodiumCommentModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<PodiumEmojiTab>("default");
  const [text, setText] = useState("");
  const [selectedEmojis, setSelectedEmojis] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState("");

  const [serverEmojis, setServerEmojis] = useState<ServerCustomEmojiRecord[]>([]);
  const [myServerCount, setMyServerCount] = useState(0);
  const [localEmojis, setLocalEmojis] = useState<LocalCustomEmojiRecord[]>([]);
  const [staged, setStaged] = useState<StagedCustomEmoji | null>(null);
  const [customBusy, setCustomBusy] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const toast = useToast();

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const opener = document.activeElement;
    dialog.showModal();
    inputRef.current?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    apiRequest<ServerCustomEmojisResponse>("/api/team-podium-emojis")
      .then((res) => {
        if (cancelled) return;
        setServerEmojis(res.items);
        setMyServerCount(res.myCount);
      })
      .catch(() => {
        // Ignore transient fetch failure; user can still use built-in & local emojis.
      });

    listLocalCustomEmojis().then((items) => {
      if (!cancelled) setLocalEmojis(items);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const serverEmojiByToken = new Map<string, ServerCustomEmojiRecord>();
  for (const item of serverEmojis) {
    serverEmojiByToken.set(item.token, item);
  }

  function resolveTokenAsset(token: string): CustomEmojiAssetInput | undefined {
    const serverItem = serverEmojiByToken.get(token);
    if (serverItem) {
      return {
        format: serverItem.format,
        assetUrl: serverItem.assetUrl,
        label: serverItem.label,
      };
    }
    return undefined;
  }

  const cleanedText = sanitizeCommentText(text);
  const visualUnits = countVisualUnits(cleanedText);
  const remainingUnits = MAX_COMMENT_VISUAL_UNITS - visualUnits;
  const isOverLimit = visualUnits > MAX_COMMENT_VISUAL_UNITS;
  const isWarnLimit = !isOverLimit && visualUnits >= Math.floor(MAX_COMMENT_VISUAL_UNITS * 0.85);
  const progressPercent = Math.min(100, Math.round((visualUnits / MAX_COMMENT_VISUAL_UNITS) * 100));
  const canSubmit = !stale && !pending && !customBusy && !isOverLimit && (cleanedText.length > 0 || selectedEmojis.length > 0);
  const quotaReached = myServerCount >= MAX_CUSTOM_EMOJIS_PER_USER;

  function addEmojiToken(token: string) {
    if (pending || selectedEmojis.length >= MAX_COMMENT_EMOJIS) return;
    setSelectedEmojis((prev) => [...prev, token]);
    setError("");
  }

  function removeEmojiAt(index: number) {
    if (pending) return;
    setSelectedEmojis((prev) => prev.filter((_, idx) => idx !== index));
  }

  async function handleIncomingFile(file: File | undefined) {
    if (!file || customBusy) return;
    setError("");
    const inspected = await inspectClientEmojiFile(file);
    if (!inspected.ok) {
      setError(inspected.error);
      return;
    }
    setActiveTab("custom");
    setStaged({
      file: inspected.file,
      format: inspected.format,
      mimeType: inspected.mimeType,
      bytes: inspected.bytes,
      label: inspected.defaultLabel,
    });
  }

  function handleDragOver(event: DragEvent) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!isDragging) setIsDragging(true);
  }

  function handleDragLeave(event: DragEvent) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragging(false);
    }
  }

  async function handleDrop(event: DragEvent) {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    await handleIncomingFile(file);
  }

  async function handleSaveLocalStaged() {
    if (!staged || customBusy) return;
    setCustomBusy(true);
    setError("");
    try {
      const saved = await saveLocalCustomEmoji({
        label: staged.label,
        format: staged.format,
        mimeType: staged.mimeType,
        bytes: staged.bytes,
      });
      setLocalEmojis((prev) => [saved, ...prev]);
      setStaged(null);
      toast.success("已保存到本机自留表情");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存本机表情失败");
    } finally {
      setCustomBusy(false);
    }
  }

  async function uploadFileToServer(file: File, label: string): Promise<ServerCustomEmojiRecord | null> {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("label", sanitizeCustomEmojiLabel(label));
    const response = await fetch("/api/team-podium-emojis", {
      method: "POST",
      headers: workspaceHeaders(),
      body: formData,
    });
    const payload = (await response.json().catch(() => null)) as
      | { item?: ServerCustomEmojiRecord; myCount?: number; error?: string }
      | null;
    if (!response.ok || !payload?.item) {
      throw new Error(payload?.error || "上传服务器失败");
    }
    setServerEmojis((prev) => [payload.item!, ...prev]);
    if (typeof payload.myCount === "number") {
      setMyServerCount(payload.myCount);
    } else {
      setMyServerCount((prev) => prev + 1);
    }
    return payload.item;
  }

  async function handleUploadStaged() {
    if (!staged || customBusy) return;
    if (quotaReached) {
      setError(`每人最多上传 ${MAX_CUSTOM_EMOJIS_PER_USER} 个表情到服务器，请先删除旧表情`);
      return;
    }
    setCustomBusy(true);
    setError("");
    try {
      const uploaded = await uploadFileToServer(staged.file, staged.label);
      setStaged(null);
      if (uploaded && selectedEmojis.length < MAX_COMMENT_EMOJIS) {
        addEmojiToken(uploaded.token);
      }
      toast.success("已上传服务器并分享给团队");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "上传失败");
    } finally {
      setCustomBusy(false);
    }
  }

  async function handlePromoteLocalToServer(local: LocalCustomEmojiRecord) {
    if (customBusy) return;
    if (quotaReached) {
      setError(`每人最多上传 ${MAX_CUSTOM_EMOJIS_PER_USER} 个表情到服务器，可先删除旧表情释放名额`);
      return;
    }
    setCustomBusy(true);
    setError("");
    try {
      const ext = local.format === "tgs" ? "tgs" : local.mimeType.split("/")[1] || "webp";
      const file = new File([local.bytes], `${local.label}.${ext}`, { type: local.mimeType });
      const uploaded = await uploadFileToServer(file, local.label);
      await deleteLocalCustomEmoji(local.id);
      setLocalEmojis((prev) => prev.filter((item) => item.id !== local.id));
      if (uploaded && selectedEmojis.length < MAX_COMMENT_EMOJIS) {
        addEmojiToken(uploaded.token);
      }
      toast.success("已同步到服务器并分享给团队");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "同步上传失败");
    } finally {
      setCustomBusy(false);
    }
  }

  async function handleDeleteServerEmoji(emoji: ServerCustomEmojiRecord) {
    if (customBusy) return;
    setCustomBusy(true);
    setError("");
    try {
      await apiRequest(`/api/team-podium-emojis/${emoji.id}`, { method: "DELETE" });
      setServerEmojis((prev) => prev.filter((item) => item.id !== emoji.id));
      setSelectedEmojis((prev) => prev.filter((token) => token !== emoji.token));
      setMyServerCount((prev) => Math.max(0, prev - (emoji.canDelete ? 1 : 0)));
      // Re-fetch accurate count in case an admin deleted another user's emoji
      apiRequest<ServerCustomEmojisResponse>("/api/team-podium-emojis")
        .then((res) => {
          setServerEmojis(res.items);
          setMyServerCount(res.myCount);
        })
        .catch(() => {});
      toast.success("已从服务器移除该表情");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setCustomBusy(false);
    }
  }

  async function handleDeleteLocalEmoji(id: string) {
    if (customBusy) return;
    setCustomBusy(true);
    try {
      await deleteLocalCustomEmoji(id);
      setLocalEmojis((prev) => prev.filter((item) => item.id !== id));
    } finally {
      setCustomBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    setError("");
    try {
      const result = await apiRequest<{ item: PodiumCommentRecord; totalCount: number }>(
        "/api/team-podium-comments",
        {
          method: "POST",
          body: JSON.stringify({
            period: scope.period,
            rangeStart: scope.rangeStart,
            rangeEnd: scope.rangeEnd,
            metric: scope.metric,
            targetUserId: scope.targetUserId,
            text: cleanedText,
            emojis: selectedEmojis,
          }),
        },
      );
      setText("");
      setSelectedEmojis([]);
      onCommentCreated(result.item);
      toast.success("已为榜首送出祝福弹幕");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "发送失败，请稍后重试");
    } finally {
      setPending(false);
    }
  }

  async function handleDelete(commentId: number) {
    if (deletingId !== null) return;
    setDeletingId(commentId);
    try {
      await apiRequest(`/api/team-podium-comments/${commentId}`, { method: "DELETE" });
      onCommentDeleted();
      toast.success("已撤回该条评论");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setDeletingId(null);
    }
  }

  const totalCustomCount = serverEmojis.length + localEmojis.length;

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-label={`给 ${targetName} 的榜首留言`}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending && !customBusy) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !pending && !customBusy) {
          onClose();
        }
      }}
    >
      <div className={styles.glassCard}>
        <header className={styles.header}>
          <div className={styles.targetInfo}>
            <AvatarDisplay userId={scope.targetUserId} avatarUrl={targetAvatarUrl} size="medium" />
            <div className={styles.targetMeta}>
              <div className={styles.targetTitleRow}>
                <h2 className={styles.targetName} title={targetName}>{targetName}</h2>
                {!stale && <span className={styles.crownChip}>👑 TOP 1</span>}
              </div>
              <span className={styles.scopeLabel}>{scopeLabel}</span>
            </div>
          </div>
          <div className={styles.headerActions}>
            <button
              type="button"
              className={styles.ghostAction}
              onClick={onReplayRain}
              disabled={comments.length === 0}
              title="重播天降弹幕动效"
            >
              <Sparkles size={13} aria-hidden="true" />
              重播
            </button>
            <button
              type="button"
              className={`${styles.ghostAction}${autoRainEnabled ? ` ${styles.ghostActionActive}` : ""}`}
              aria-pressed={autoRainEnabled}
              onClick={onToggleAutoRain}
              title="进入团队排行时自动天降表情与留言"
            >
              <CloudRain size={13} aria-hidden="true" />
              进页掉落
            </button>
            <button
              type="button"
              className={styles.closeButton}
              onClick={onClose}
              disabled={pending || customBusy}
              aria-label="关闭评论窗口"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className={styles.commentList} aria-live="polite">
          {stale ? (
            <p className={styles.errorBanner} role="alert">榜首或统计周期已变更，给 {targetName} 的草稿已暂停发送。可复制原文，关闭后重新打开留言。</p>
          ) : loadError ? (
            <p className={styles.emptyList} role="alert">留言加载失败 <button type="button" className="button small" onClick={onRetry}>重试</button></p>
          ) : loading ? (
            <p className={styles.emptyList}>正在加载榜首弹幕…</p>
          ) : comments.length === 0 ? (
            <p className={styles.emptyList}>还没有人给这位榜首留言，发第一条动态弹幕吧 ✨</p>
          ) : (
            comments.map((item) => {
              const resolved = item.resolvedEmojis;
              return (
                <div key={item.id} className={styles.commentItem}>
                  <AvatarDisplay
                    userId={item.authorUserId ?? 1}
                    avatarUrl={item.authorAvatarUrl}
                    size="small"
                  />
                  <div className={styles.commentMain}>
                    <div className={styles.commentMeta}>
                      <span className={styles.commentAuthor}>{item.authorLabel}</span>
                      <span className={styles.commentTime}>{formatCommentTime(item.createdAt)}</span>
                    </div>
                    <div className={styles.commentBody}>
                      {resolved && resolved.length > 0 ? (
                        <span className={styles.commentEmojis}>
                          {resolved.map((entry, idx) => (
                            <AnimatedEmoji
                              key={`${item.id}-r-${idx}`}
                              emojiId={entry.id}
                              customAsset={entry.kind === "custom" ? {
                                format: entry.format,
                                assetUrl: entry.assetUrl,
                                label: entry.label,
                              } : undefined}
                              size={item.text ? 24 : 32}
                              loop
                              autoplay
                            />
                          ))}
                        </span>
                      ) : item.emojis.length > 0 ? (
                        <span className={styles.commentEmojis}>
                          {item.emojis.map((emojiId, idx) => (
                            <AnimatedEmoji
                              key={`${item.id}-${idx}`}
                              emojiId={emojiId}
                              size={item.text ? 24 : 32}
                              loop
                              autoplay
                            />
                          ))}
                        </span>
                      ) : null}
                      {item.text && <span className={styles.commentText}>{item.text}</span>}
                    </div>
                  </div>
                  {item.canDelete && (
                    <button
                      type="button"
                      className={styles.deleteBtn}
                      onClick={() => void handleDelete(item.id)}
                      disabled={deletingId === item.id}
                      aria-label="删除此条评论"
                      title="删除"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        <form className={styles.composer} onSubmit={handleSubmit}>
          <div className={styles.selectedTray}>
            <div className={styles.selectedChips}>
              {selectedEmojis.length === 0 ? (
                <span className={styles.selectedHint}>可选默认或团队共享表情</span>
              ) : (
                selectedEmojis.map((token, idx) => {
                  const def = getPodiumEmoji(token);
                  const customAsset = resolveTokenAsset(token);
                  return (
                    <button
                      key={`${token}-${idx}`}
                      type="button"
                      className={styles.selectedChip}
                      onClick={() => removeEmojiAt(idx)}
                      title={`移除 ${customAsset?.label ?? def?.label ?? "表情"}`}
                    >
                      <AnimatedEmoji emojiId={token} customAsset={customAsset} size={22} loop autoplay />
                      <X size={11} aria-hidden="true" />
                    </button>
                  );
                })
              )}
            </div>
            <span className={styles.trayCounter}>
              表情 {selectedEmojis.length}/{MAX_COMMENT_EMOJIS}
            </span>
          </div>

          <div className={styles.inputWrap}>
            <div className={styles.sendRow}>
              <input
                ref={inputRef}
                type="text"
                className={`${styles.input}${isOverLimit ? ` ${styles.inputOver}` : ""}`}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  if (error) setError("");
                }}
                placeholder="给榜首留句话…"
                aria-label={`给 ${targetName} 留言`}
                readOnly={stale}
                disabled={pending}
                aria-describedby="podium-comment-meter"
              />
              <button type="submit" className={styles.submitBtn} disabled={!canSubmit}>
                <Send size={14} aria-hidden="true" />
                {pending ? "发送中…" : stale ? "已暂停" : "发送弹幕"}
              </button>
            </div>
            <div className={styles.meterRow} id="podium-comment-meter">
              <span className={isOverLimit ? styles.meterTextOver : isWarnLimit ? styles.meterTextWarn : undefined}>
                {isOverLimit
                  ? `已超出 ${Math.abs(remainingUnits)} 单位，中文占 2，英文占 1`
                  : `${visualUnits}/${MAX_COMMENT_VISUAL_UNITS} · 还可写 ${Math.floor(remainingUnits / 2)} 汉字或 ${remainingUnits} 英文字符`}
              </span>
              <div className={styles.meterBarTrack} aria-hidden="true">
                <div
                  className={`${styles.meterBarFill}${isOverLimit ? ` ${styles.meterBarOver}` : isWarnLimit ? ` ${styles.meterBarWarn}` : ""}`}
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          </div>

          <div className={styles.pickerBox}>
            <div className={styles.pickerHeaderRow}>
              <div className={styles.categoryTabs} role="tablist" aria-label="表情分类">
                {PODIUM_EMOJI_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.id}
                    className={`${styles.categoryTab}${activeTab === tab.id ? ` ${styles.categoryTabActive}` : ""}`}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    {tab.label}
                    {tab.id === "custom" && totalCustomCount > 0 ? ` (${totalCustomCount})` : ""}
                  </button>
                ))}
              </div>
              {activeTab === "custom" && (
                <span className={styles.quotaPill}>
                  服务器名额 {myServerCount}/{MAX_CUSTOM_EMOJIS_PER_USER}
                </span>
              )}
            </div>

            {activeTab === "default" ? (
              <div className={styles.emojiGrid}>
                {PODIUM_EMOJIS.map((emoji) => {
                  const selected = selectedEmojis.includes(emoji.id);
                  const full = selectedEmojis.length >= MAX_COMMENT_EMOJIS;
                  return (
                    <button
                      key={emoji.id}
                      type="button"
                      className={`${styles.emojiCell}${selected ? ` ${styles.emojiCellSelected}` : ""}`}
                      onClick={() => addEmojiToken(emoji.id)}
                      disabled={pending || full}
                      title={`${emoji.label}（点击加入）`}
                      aria-label={emoji.label}
                    >
                      <AnimatedEmoji emojiId={emoji.id} size={30} hoverPlay loop />
                    </button>
                  );
                })}
              </div>
            ) : (
              <div
                className={`${styles.customArea}${isDragging ? ` ${styles.customAreaDragging}` : ""}`}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={(event) => void handleDrop(event)}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={CUSTOM_EMOJI_ACCEPT}
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    void handleIncomingFile(file);
                  }}
                />

                {staged ? (
                  <div className={styles.stagedCard}>
                    <AnimatedEmoji
                      emojiId="staged"
                      customAsset={{
                        format: staged.format,
                        bytes: staged.bytes,
                        mimeType: staged.mimeType,
                        label: staged.label,
                      }}
                      size={44}
                      loop
                      autoplay
                    />
                    <div className={styles.stagedInfo}>
                      <input
                        type="text"
                        className={styles.stagedNameInput}
                        value={staged.label}
                        maxLength={MAX_CUSTOM_EMOJI_LABEL_LENGTH}
                        onChange={(event) =>
                          setStaged((prev) => (prev ? { ...prev, label: event.target.value } : prev))
                        }
                        placeholder="给表情起个短名称"
                        disabled={customBusy}
                      />
                      <div className={styles.stagedActions}>
                        <button
                          type="button"
                          className={styles.stagedBtnSecondary}
                          onClick={() => void handleSaveLocalStaged()}
                          disabled={customBusy}
                          title="仅保存在当前浏览器，不占服务器名额"
                        >
                          <Bookmark size={12} aria-hidden="true" />
                          自留（仅本机）
                        </button>
                        <button
                          type="button"
                          className={styles.stagedBtnPrimary}
                          onClick={() => void handleUploadStaged()}
                          disabled={customBusy || quotaReached}
                          title={quotaReached ? "你的服务器上传名额已满 5 个" : "上传后团队成员都可见可用"}
                        >
                          <CloudUpload size={12} aria-hidden="true" />
                          {quotaReached
                            ? `名额已满 (${myServerCount}/${MAX_CUSTOM_EMOJIS_PER_USER})`
                            : `上传服务器 (${myServerCount}/${MAX_CUSTOM_EMOJIS_PER_USER})`}
                        </button>
                        <button
                          type="button"
                          className={styles.stagedBtnCancel}
                          onClick={() => setStaged(null)}
                          disabled={customBusy}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={`${styles.dropzone}${isDragging ? ` ${styles.dropzoneActive}` : ""}`}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <span className={styles.dropzoneTitle}>
                      <Upload size={14} aria-hidden="true" />
                      {isDragging ? "松开即可添加表情" : "拖入空白处或点击选择文件添加表情"}
                    </span>
                    <span className={styles.dropzoneHint}>
                      {CUSTOM_EMOJI_FORMAT_HINT} · 添加后可选自留或上传分享
                    </span>
                  </button>
                )}

                {serverEmojis.length > 0 && (
                  <div className={styles.customSection}>
                    <div className={styles.customSectionTitle}>
                      <span>团队共享（服务器 · 点击即可使用）</span>
                      <span>{serverEmojis.length} 个</span>
                    </div>
                    <div className={styles.customGrid}>
                      {serverEmojis.map((item) => {
                        const selected = selectedEmojis.includes(item.token);
                        const full = selectedEmojis.length >= MAX_COMMENT_EMOJIS;
                        return (
                          <div
                            key={item.id}
                            className={`${styles.customItem}${selected ? ` ${styles.customItemSelected}` : ""}`}
                          >
                            <button
                              type="button"
                              className={styles.customItemBtn}
                              onClick={() => addEmojiToken(item.token)}
                              disabled={pending || full}
                              title={`${item.label}（@${item.ownerLabel} 分享）`}
                            >
                              <AnimatedEmoji
                                emojiId={item.token}
                                customAsset={{
                                  format: item.format,
                                  assetUrl: item.assetUrl,
                                  label: item.label,
                                }}
                                size={30}
                                loop
                                autoplay
                              />
                              <span className={styles.customItemLabel}>{item.label}</span>
                              <span className={styles.customItemSub}>@{item.ownerLabel}</span>
                            </button>
                            {item.canDelete && (
                              <div className={styles.customItemControls}>
                                <button
                                  type="button"
                                  className={`${styles.miniIconBtn} ${styles.miniIconBtnDanger}`}
                                  onClick={() => void handleDeleteServerEmoji(item)}
                                  disabled={customBusy}
                                  title="从服务器删除并释放名额"
                                  aria-label={`删除 ${item.label}`}
                                >
                                  <X size={11} />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {localEmojis.length > 0 && (
                  <div className={styles.customSection}>
                    <div className={styles.customSectionTitle}>
                      <span>我的自留（仅本机 · 点击试放 / 点 ↑ 上传分享）</span>
                      <span>{localEmojis.length} 个</span>
                    </div>
                    <div className={styles.customGrid}>
                      {localEmojis.map((item) => (
                        <div key={item.id} className={styles.customItem}>
                          <button
                            type="button"
                            className={styles.customItemBtn}
                            onClick={() => {
                              onPreviewLocalDrop(item);
                              toast.info("本机自留表情试放中 · 点右上角 ↑ 上传服务器后即可发给团队");
                            }}
                            title="点击试放天降效果"
                          >
                            <AnimatedEmoji
                              emojiId={item.id}
                              customAsset={{
                                format: item.format,
                                bytes: item.bytes,
                                mimeType: item.mimeType,
                                label: item.label,
                              }}
                              size={30}
                              loop
                              autoplay
                            />
                            <span className={styles.customItemLabel}>{item.label}</span>
                            <span className={styles.customItemSub}>仅本机</span>
                          </button>
                          <div className={styles.customItemControls}>
                            <button
                              type="button"
                              className={styles.miniIconBtn}
                              onClick={() => void handlePromoteLocalToServer(item)}
                              disabled={customBusy || quotaReached}
                              title={quotaReached ? "服务器名额已满 5 个" : "上传到服务器分享"}
                              aria-label={`上传 ${item.label} 到服务器`}
                            >
                              <CloudUpload size={11} />
                            </button>
                            <button
                              type="button"
                              className={`${styles.miniIconBtn} ${styles.miniIconBtnDanger}`}
                              onClick={() => void handleDeleteLocalEmoji(item.id)}
                              disabled={customBusy}
                              title="删除本机自留表情"
                              aria-label={`删除本机表情 ${item.label}`}
                            >
                              <X size={11} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {error && (
            <p className={styles.errorBanner} role="alert">
              {error}
            </p>
          )}
        </form>
      </div>
    </dialog>
  );
}
