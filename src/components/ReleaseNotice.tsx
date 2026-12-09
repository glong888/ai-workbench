"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Sparkles, X } from "lucide-react";
import { apiRequest, useApi } from "@/components/ClientPage";
import { Modal } from "@/components/Modal";
import type { ReleaseNote } from "@/lib/release-notes";

const endpoint = "/api/releases";
const POLL_INTERVAL_MS = 30_000;
const releaseTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
type ReleaseStatus = { releaseId: number; readId: number };

export function ReleaseNotice() {
  const [data, setData] = useState<ReleaseStatus | null>(null);
  const [initialDeployId, setInitialDeployId] = useState<string | null>(null);
  const [latestDeployId, setLatestDeployId] = useState<string | null>(null);
  const [initialReleaseId, setInitialReleaseId] = useState<number | null>(null);
  const [dismissedDeployId, setDismissedDeployId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [acknowledged, setAcknowledged] = useState(0);
  const [dismissedReleaseId, setDismissedReleaseId] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);

  const checkReleases = useCallback(async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    try {
      const response = await fetch(`${endpoint}?view=status`, { cache: "no-store", signal: controller.signal });
      if (!response.ok || controller.signal.aborted) return;
      const deployId = response.headers.get("X-AIW-Deploy-Id")?.trim() || null;
      const payload = await response.json() as ReleaseStatus;
      if (controller.signal.aborted || !Number.isInteger(payload?.releaseId)) return;
      setData(payload);
      setInitialReleaseId((prev) => prev ?? payload.releaseId);
      if (deployId) {
        setInitialDeployId((prev) => prev ?? deployId);
        setLatestDeployId(deployId);
      }
    } catch {
      // Transient offline or restart errors are retried on the next poll or window focus.
    } finally {
      if (active.current === controller) active.current = null;
    }
  }, []);

  useEffect(() => {
    const refreshIfVisible = () => {
      if (!document.hidden) void checkReleases();
    };
    refreshIfVisible();
    const timer = window.setInterval(refreshIfVisible, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", refreshIfVisible);
    window.addEventListener("focus", refreshIfVisible);
    return () => {
      active.current?.abort();
      active.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
      window.removeEventListener("focus", refreshIfVisible);
    };
  }, [checkReleases]);

  const releaseId = data?.releaseId ?? 0;
  const unread = Math.max(data?.readId ?? 0, acknowledged) < releaseId;
  const showUnread = unread && dismissedReleaseId !== releaseId;
  const content = useApi<(ReleaseStatus & { notes: ReleaseNote[] }) | null>(
    showHistory || showUnread ? `${endpoint}?view=${showHistory ? "history" : "latest"}&release=${releaseId}&deploy=${latestDeployId ?? ""}` : null,
    null, 0,
  );
  if (!releaseId) return null;
  const hasNewDeploy = Boolean(initialDeployId && latestDeployId && latestDeployId !== initialDeployId);
  const hasNewReleaseInSession = Boolean(initialReleaseId !== null && releaseId > initialReleaseId);
  const needsReload = hasNewDeploy || hasNewReleaseInSession;
  const showHotfixBanner = !showUnread && !showHistory && hasNewDeploy && dismissedDeployId !== latestDeployId;
  const entries = content.data?.notes ?? [];

  async function close() {
    if (saving) return;
    const displayedId = entries[0]?.id;
    if (!unread || !displayedId) {
      if (unread) setDismissedReleaseId(releaseId);
      setShowHistory(false);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const result = await apiRequest<{ readId: number }>(endpoint, { method: "POST", body: JSON.stringify({ releaseId: displayedId }) });
      setAcknowledged(result.readId);
      setShowHistory(false);
      if (needsReload) {
        window.location.reload();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "未能记录已读，请重试");
    } finally {
      setSaving(false);
    }
  }

  return <>
    <button className="shell-footer-link release-log-button" type="button" onClick={() => setShowHistory(true)}>
      更新日志{hasNewDeploy ? "（有新版本）" : ""}
    </button>
    {showHotfixBanner && (
      <div className="deploy-update-banner" role="status" aria-live="polite">
        <Sparkles size={16} aria-hidden="true" className="deploy-update-icon" />
        <div className="deploy-update-copy">
          <strong>发现站点新版本</strong>
          <span>已部署最新修复（#{latestDeployId}），刷新即可应用最新界面与脚本。</span>
        </div>
        <div className="deploy-update-actions">
          <button type="button" className="button small primary" onClick={() => window.location.reload()}>
            <RefreshCw size={13} aria-hidden="true" />
            立即刷新
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="稍后提醒"
            title="稍后提醒"
            onClick={() => setDismissedDeployId(latestDeployId)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    )}
    {(showUnread || showHistory) && <Modal title={showHistory ? "更新日志" : "网站更新了"} onClose={() => void close()}>
      <div className="release-notes">
        {content.loading && <p role="status">正在读取公告…</p>}
        {content.error && <p className="notice" role="alert">{content.error} <button type="button" className="button small" onClick={() => void content.refresh()}>重新读取</button></p>}
        {entries.map((entry) => <section className="release-note" key={entry.id}>
          <div className="release-note-meta">
            <span className="tag cyan">v{entry.version}</span>
            <time className="secondary-text" dateTime={entry.publishedAt}>{releaseTime.format(new Date(entry.publishedAt))} 发布（北京时间）</time>
          </div>
          <h3>{entry.title}</h3>
          <ul>{entry.changes.map((change) => <li key={change.title}>
            <strong>{change.title}</strong>
            <p>{change.description}</p>
          </li>)}</ul>
        </section>)}
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="form-actions">
          {!showHistory && releaseId > 1 && (
            <button type="button" className="button" disabled={saving} onClick={() => setShowHistory(true)}>查看全部更新</button>
          )}
          <button type="button" className="button primary" disabled={saving || (unread && !entries.length)} onClick={() => void close()}>
            {saving ? "正在保存…" : unread && needsReload ? "知道了并刷新页面" : "知道了"}
          </button>
        </div>
      </div>
    </Modal>}
  </>;
}
