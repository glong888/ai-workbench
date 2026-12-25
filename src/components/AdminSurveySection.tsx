"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ClipboardList, Copy, Download, ExternalLink, RefreshCw, Trash2 } from "lucide-react";
import { apiRequest } from "@/components/ClientPage";
import {
  buildSurveyCsv,
  formatSurveyModelsLabel,
  SURVEY_MAINTAIN_META,
  SURVEY_MAINTAIN_OPTIONS,
  SURVEY_MONTHLY_SPEND_META,
  SURVEY_MONTHLY_SPENDS,
  SURVEY_OPEN,
  type SurveyMaintainOption,
  type SurveyRecord,
  type SurveySummary,
} from "@/lib/survey";
import styles from "@/app/(workbench)/discover/discover.module.css";

const dateFmt = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatIso(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? dateFmt.format(new Date(ms)) : iso;
}

export function AdminSurveySection({
  items,
  summary,
  loading,
  error,
  onRefresh,
  onBanner,
  onError,
}: {
  items: SurveyRecord[];
  summary: SurveySummary;
  loading: boolean;
  error: string;
  onRefresh: () => Promise<void>;
  onBanner: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [filter, setFilter] = useState<SurveyMaintainOption | "all">("all");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);

  const visibleItems = filter === "all"
    ? items
    : items.filter((item) => item.willingToMaintain === filter);

  async function copySurveyUrl() {
    const url = typeof window !== "undefined" ? `${window.location.origin}/survey` : "/survey";
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      onBanner(`已复制手机问卷链接：${url}`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onBanner(`请手动复制手机问卷链接：${url}`);
    }
  }

  function handleExportCsv() {
    const csv = buildSurveyCsv(items);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `ai-workbench-survey-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    onBanner(`已导出 ${items.length} 条问卷记录（CSV）。`);
  }

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleDelete(item: SurveyRecord) {
    if (!window.confirm(`删除「${item.name}（${item.studentId}）」的问卷记录？`)) return;
    setBusyId(item.id);
    onError("");
    onBanner("");
    try {
      await apiRequest("/api/admin/survey", {
        method: "POST",
        body: JSON.stringify({ action: "delete", id: item.id }),
      });
      await onRefresh();
      onBanner(`已删除 ${item.name}（${item.studentId}）的问卷记录。`);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setBusyId(null);
    }
  }

  const topModels = summary.modelCounts.slice(0, 5);
  const spendBuckets = SURVEY_MONTHLY_SPENDS
    .map((key) => ({ key, label: SURVEY_MONTHLY_SPEND_META[key].shortLabel, count: summary.spendCounts[key] }))
    .filter((item) => item.count > 0);

  return (
    <section id="admin-survey" className={styles.card} aria-labelledby="admin-survey-heading">
      <div className={styles.cardHead}>
        <div style={{ minWidth: 0 }}>
          <h2 id="admin-survey-heading" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <ClipboardList size={18} aria-hidden="true" />
            AI 使用情况调查问卷
            <span className={`tag ${SURVEY_OPEN ? "cyan" : "amber"}`}>{SURVEY_OPEN ? "收集中" : "已关闭"}</span>
            <span className="tag cyan">已回收 {summary.total} 份</span>
            {summary.maintainCounts.yes > 0 && (
              <span className="tag cyan">愿意维护 {summary.maintainCounts.yes} 人</span>
            )}
          </h2>
          <p className={styles.cardSub}>
            {SURVEY_OPEN ? "手机端免登录填写，收集成员姓名、学号、每月 AI 花销、常用模型与网站共建意向。" : "已停止接收答卷，仍可查看和导出历史记录。"}
          </p>
        </div>

        <div className={styles.actionRow}>
          {SURVEY_OPEN && <button type="button" className="button small primary" onClick={() => void copySurveyUrl()}>
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copied ? "已复制链接" : "复制问卷链接"}
          </button>}
          <Link className="button small" href="/survey" target="_blank">
            <ExternalLink size={14} aria-hidden="true" />
            预览问卷
          </Link>
          <button
            type="button"
            className="button small"
            disabled={items.length === 0}
            onClick={handleExportCsv}
          >
            <Download size={14} aria-hidden="true" />
            导出 CSV
          </button>
          <button
            type="button"
            className="button small"
            disabled={refreshing || loading}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw size={14} className={refreshing ? "sync-spinner" : undefined} aria-hidden="true" />
            刷新
          </button>
        </div>
      </div>

      {error && <p className="notice" role="alert">{error}</p>}

      {summary.total > 0 && (
        <div
          style={{
            display: "grid",
            gap: 10,
            padding: "12px 14px",
            borderRadius: "var(--radius-md)",
            background: "var(--panel-soft)",
            border: "1px solid var(--line)",
          }}
        >
          <div className={styles.metaRow}>
            <span className="secondary-text"><strong>热门模型：</strong></span>
            {topModels.map((item) => (
              <span key={item.key} className="tag">
                {item.label} · {item.count} 人
              </span>
            ))}
          </div>
          {spendBuckets.length > 0 && (
            <div className={styles.metaRow}>
              <span className="secondary-text"><strong>月花销分布：</strong></span>
              {spendBuckets.map((item) => (
                <span key={item.key} className="tag">
                  {item.label} · {item.count} 人
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className={styles.chipRow} role="tablist" aria-label="按维护意向筛选问卷">
        <button
          type="button"
          className={styles.chipBtn}
          aria-pressed={filter === "all"}
          onClick={() => setFilter("all")}
        >
          全部 ({summary.total})
        </button>
        {SURVEY_MAINTAIN_OPTIONS.map((key) => (
          <button
            key={key}
            type="button"
            className={styles.chipBtn}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {SURVEY_MAINTAIN_META[key].shortLabel} ({summary.maintainCounts[key]})
          </button>
        ))}
      </div>

      {loading && items.length === 0 ? (
        <p className="secondary-text" style={{ margin: 0 }}>正在加载问卷数据…</p>
      ) : visibleItems.length === 0 ? (
        <p className="secondary-text" style={{ margin: 0 }}>
          {summary.total === 0
            ? (SURVEY_OPEN ? "还没有收到问卷提交。可复制问卷链接发给成员。" : "本次调研已结束，暂无答卷。")
            : "当前筛选条件下没有匹配记录。"}
        </p>
      ) : (
        <div className={styles.matchList}>
          {visibleItems.map((item) => {
            const maintainMeta = SURVEY_MAINTAIN_META[item.willingToMaintain];
            const spendMeta = SURVEY_MONTHLY_SPEND_META[item.monthlySpend];
            return (
              <article
                key={item.id}
                style={{
                  padding: "13px 15px",
                  border: "1px solid var(--line)",
                  borderRadius: "var(--radius-md)",
                  background: "var(--panel)",
                  display: "grid",
                  gap: 8,
                  minWidth: 0,
                }}
              >
                <div className={styles.cardHead} style={{ alignItems: "center", gap: 8 }}>
                  <div className={styles.metaRow}>
                    <strong style={{ fontSize: 15, color: "var(--text)" }}>{item.name}</strong>
                    <span className="tag">学号 {item.studentId}</span>
                    <span className="tag">{spendMeta.label}</span>
                    <span className={`tag ${maintainMeta.tone}`}>{maintainMeta.shortLabel}</span>
                  </div>
                  <div className={styles.actionRow}>
                    <span className="secondary-text" style={{ fontSize: 12.5 }}>
                      {formatIso(item.updatedAt)}
                    </span>
                    <button
                      type="button"
                      className="button small danger"
                      disabled={busyId === item.id}
                      onClick={() => void handleDelete(item)}
                      aria-label={`删除 ${item.name} 的问卷记录`}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      删除
                    </button>
                  </div>
                </div>

                <div className="secondary-text" style={{ fontSize: 13.5, lineHeight: 1.55 }}>
                  <strong>常用模型：</strong>
                  {formatSurveyModelsLabel(item.models, item.otherModel)}
                </div>

                {item.note && (
                  <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: "var(--text)", whiteSpace: "pre-wrap" }}>
                    <strong>补充说明：</strong>
                    {item.note}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
