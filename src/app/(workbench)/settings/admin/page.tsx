"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import {
  Ban,
  Check,
  Copy,
  KeyRound,
  Link2,
  LogOut,
  Plus,
  RefreshCw,
  Rss,
  Save,
  Shield,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Zap,
} from "lucide-react";
import { useIsAdmin } from "@/components/AdminContext";
import { AdminFeedbackSection } from "@/components/AdminFeedbackSection";
import { AdminSurveySection } from "@/components/AdminSurveySection";
import { apiRequest, useApi } from "@/components/ClientPage";
import { Modal } from "@/components/Modal";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import type { SiteAiTodaySummary } from "@/db/site-ai";
import type { NewsSource } from "@/db/news";
import { LEADERBOARD_CATEGORIES, LEADERBOARD_CATEGORY_META, type BoardStatus, type RadarScope, type RadarSyncStatus } from "@/lib/ai-radar";
import { BoardDetails } from "@/components/RadarDetails";
import type { FeedbackCounts, FeedbackRecord } from "@/lib/feedback";
import type { SurveyListResponse } from "@/lib/survey";
import { formatUsageCount } from "@/lib/usage-format";
import { SITE_AI_PRESETS, type SiteAiPreset } from "@/lib/site-ai-presets";
import styles from "@/app/(workbench)/discover/discover.module.css";

interface AdminUserRow {
  id: number;
  username: string;
  teamAlias: string;
  disabledAt: string | null;
  createdAt: string | null;
  activeSessions: number;
  isAdmin: boolean;
  isSelf: boolean;
  aiCallsToday: number;
}

interface InviteRow {
  id: number;
  note: string;
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  revokedAt: string | null;
  createdByName: string;
  createdAt: string;
  status: "active" | "expired" | "exhausted" | "revoked";
}

interface ImportableAccount {
  id: number;
  name: string;
  adapter: string;
  credentialHint: string;
  suggestedBaseUrl: string;
  suggestedModel: string;
}

interface SiteAiAdminResponse {
  configured: boolean;
  enabled: boolean;
  isAdmin: boolean;
  dailyUserLimit: number;
  usedToday: number;
  remainingToday: number;
  adminConfig?: {
    source: "db" | "env" | "none";
    baseUrl: string;
    model: string;
    apiKeyHint: string;
    hasApiKey: boolean;
    dailyUserLimit: number;
    enabled: boolean;
    updatedAt: string | null;
  };
  importableAccounts?: ImportableAccount[];
  todayStats?: SiteAiTodaySummary;
}

interface ProvisionedCredential {
  mode: "created" | "reset";
  username: string;
  password: string;
}

const dateFmt = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatIso(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? dateFmt.format(new Date(ms)) : iso;
}

const inviteStatusLabel: Record<InviteRow["status"], { text: string; tone: string }> = {
  active: { text: "有效", tone: "cyan" },
  exhausted: { text: "已用完", tone: "" },
  expired: { text: "已过期", tone: "" },
  revoked: { text: "已撤销", tone: "danger" },
};

const featureLabels: Record<string, string> = {
  advisor: "AI 选型",
  extract: "一键整理",
  spend_review: "账单体检",
  news_summary: "资讯精读",
  test: "连通测试",
  skill_compare: "Skill 对比",
};

function SiteAiConfigCard({
  status,
  onSaved,
}: {
  status: SiteAiAdminResponse;
  onSaved: () => Promise<void>;
}) {
  const cfg = status.adminConfig;
  const importable = status.importableAccounts ?? [];
  const [enabled, setEnabled] = useState(cfg?.enabled ?? false);
  const [baseUrl, setBaseUrl] = useState(cfg?.baseUrl ?? "");
  const [model, setModel] = useState(cfg?.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [dailyLimit, setDailyLimit] = useState(String(cfg?.dailyUserLimit ?? 20));
  const [selectedPreset, setSelectedPreset] = useState<SiteAiPreset | null>(null);
  const [importAccountId, setImportAccountId] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [err, setErr] = useState("");

  function applyPreset(preset: SiteAiPreset) {
    setSelectedPreset(preset);
    setImportAccountId("");
    if (preset.baseUrl) setBaseUrl(preset.baseUrl);
    if (preset.model) setModel(preset.model);
    setEnabled(true);
    setFeedback(`已填入「${preset.label}」模板，粘贴 API Key 后点测试并保存即可。`);
    setErr("");
  }

  function selectImportAccount(idStr: string) {
    setImportAccountId(idStr);
    setSelectedPreset(null);
    const acc = importable.find((item) => String(item.id) === idStr);
    if (!acc) return;
    if (acc.suggestedBaseUrl) setBaseUrl(acc.suggestedBaseUrl);
    if (acc.suggestedModel && !model.trim()) setModel(acc.suggestedModel);
    setApiKey("");
    setEnabled(true);
    setFeedback(`已选定复用账户「${acc.name}」（密钥尾号 ${acc.credentialHint}），服务端会直接加密导入，无需手动翻 Key。`);
    setErr("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFeedback("");
    setErr("");
    try {
      await apiRequest("/api/site-ai/config", {
        method: "PATCH",
        body: JSON.stringify({
          enabled,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          apiKey: apiKey.trim() || undefined,
          importFromAccountId: importAccountId ? Number(importAccountId) : undefined,
          dailyUserLimit: Number(dailyLimit) || 20,
        }),
      });
      setApiKey("");
      setImportAccountId("");
      await onSaved();
      setFeedback("站点 AI 引擎配置已保存并生效。");
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function testConnection() {
    if (testing) return;
    setTesting(true);
    setFeedback("");
    setErr("");
    try {
      const result = await apiRequest<{ message: string }>("/api/site-ai/config", {
        method: "POST",
        body: JSON.stringify({
          baseUrl: baseUrl.trim() || undefined,
          model: model.trim() || undefined,
          apiKey: apiKey.trim() || undefined,
          importFromAccountId: importAccountId ? Number(importAccountId) : undefined,
        }),
      });
      setFeedback(result.message);
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "连通性测试失败");
    } finally {
      setTesting(false);
      await onSaved();
    }
  }

  const today = status.todayStats;

  return (
    <section className={styles.card} aria-labelledby="admin-site-ai-heading">
      <div className={styles.cardHead}>
        <div>
          <h2 id="admin-site-ai-heading">站点 AI 引擎（一键接入）</h2>
          <p className={styles.cardSub}>
            仅用于站内内置能力（AI 选型深度定制、资料/渠道一键整理、账单体检），不对外开放聊天室，也不向成员暴露密钥。
          </p>
        </div>
        <span className={`tag ${status.enabled ? "cyan" : ""}`}>
          <Sparkles size={13} aria-hidden="true" />
          {status.enabled ? "已启用" : "未启用"}
        </span>
      </div>

      {/* Step 1: Provider Presets */}
      <div style={{ display: "grid", gap: 10 }}>
        <div className="secondary-text" style={{ fontWeight: 600 }}>
          第一步：点选常用免费 / 低价服务商一键填模板（推荐先用智谱免费 glm-4-flash 或 DeepSeek）
        </div>
        <div className={styles.presetGrid} style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 220px), 1fr))", gap: 10 }}>
          {SITE_AI_PRESETS.map((preset) => {
            const active = selectedPreset?.id === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                className={styles.choiceBtn}
                aria-pressed={active}
                style={{ padding: "11px 13px", gap: 5 }}
                onClick={() => applyPreset(preset)}
              >
                <div className={styles.cardHead} style={{ gap: 6 }}>
                  <span className={styles.choiceTitle} style={{ fontSize: 13.5 }}>{preset.label}</span>
                  <span className="tag cyan" style={{ fontSize: 11 }}>{preset.badge}</span>
                </div>
                <span className={styles.choiceDesc} style={{ fontSize: 12 }}>{preset.costHint}</span>
              </button>
            );
          })}
        </div>
        {selectedPreset && (
          <p className="secondary-text" style={{ margin: 0 }}>
            <strong>获取 Key 指引：</strong>{selectedPreset.keyGuide}
          </p>
        )}
      </div>

      {/* Shortcut: Import from Admin's own Accounts */}
      {importable.length > 0 && (
        <div
          className={styles.matchItem}
          style={{ marginBottom: 16, background: "var(--panel-soft)", flexWrap: "wrap" }}
        >
          <div className={styles.matchInfo}>
            <strong>更省事：直接复用你「账户与用量」里已接入的模型 Key</strong>
            <span>服务端直接加密读取对应账户的 API Key，不用重新去原站翻找密钥。</span>
          </div>
          <div className={styles.actionRow}>
            <select
              aria-label="选择要复用密钥的已有账户"
              value={importAccountId}
              onChange={(e) => selectImportAccount(e.target.value)}
              style={{ width: "100%", maxWidth: 300 }}
            >
              <option value="">不复用，手动填写 API Key</option>
              {importable.map((acc) => (
                <option key={acc.id} value={String(acc.id)}>
                  {acc.name}（{acc.adapter} · 尾号 {acc.credentialHint}）
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Config Form */}
      <form className="form" style={{ padding: 0 }} onSubmit={save}>
        <div className="form-row">
          <label className="check-label">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>启用全站 AI 能力</span>
          </label>
          <span className="secondary-text">
            当前来源：{cfg?.source === "db" ? "后台加密存储" : cfg?.source === "env" ? ".env.local 环境变量" : "尚未配置"}
            {cfg?.apiKeyHint ? ` · 密钥 ${cfg.apiKeyHint}` : ""}
          </span>
        </div>
        <div className="form-row">
          <label className="field">
            OpenAI 兼容接口地址（Base URL）
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="例如 https://open.bigmodel.cn/api/paas/v4 或 https://api.deepseek.com/v1"
              maxLength={500}
            />
          </label>
          <label className="field">
            模型名称
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="例如 glm-4-flash / deepseek-chat / gpt-4o-mini"
              maxLength={120}
            />
          </label>
        </div>
        <div className="form-row">
          <label className="field">
            API Key（AES-256-GCM 加密保存）
            <input
              type="password"
              value={apiKey}
              disabled={Boolean(importAccountId)}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                importAccountId
                  ? "保存时将直接从上方所选账户服务端加密导入"
                  : cfg?.hasApiKey
                    ? `已保存（${cfg.apiKeyHint}），留空则保持不变`
                    : "粘贴 sk-... 或服务商 API Key"
              }
              autoComplete="new-password"
              maxLength={500}
            />
          </label>
          <label className="field">
            单用户每日操作额度（不含 Skill 对比）
            <input
              type="number"
              min="1"
              max="500"
              step="1"
              value={dailyLimit}
              onChange={(e) => setDailyLimit(e.target.value)}
              required
            />
          </label>
        </div>

        {err && <p className="notice" role="alert">{err}</p>}
        {feedback && <p className="secondary-text" role="status">{feedback}</p>}

        <div className="form-actions">
          <button type="button" className="button" disabled={testing || saving} onClick={() => void testConnection()}>
            <Zap size={14} aria-hidden="true" />
            {testing ? "测试连通性…" : "测试连通性"}
          </button>
          <button className="button primary" disabled={saving}>
            <Save size={14} aria-hidden="true" />
            {saving ? "保存中…" : "保存并应用"}
          </button>
        </div>
      </form>

      {/* Today's usage overview */}
      {today && (
        <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--line)", display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between" }}>
          <div className={styles.metaRow}>
            <span className="secondary-text"><strong>全站用量 · {today.date}</strong></span>
            <span className="tag cyan" title={today.totalCalls.toLocaleString("zh-CN")}>已用额度 {formatUsageCount(today.totalCalls)} 次</span>
            <span className="tag">上游尝试 {formatUsageCount(today.attempts)} 次</span>
            <span className="tag">其中重试 {formatUsageCount(today.retries)} 次</span>
            <span className="tag">失败操作 {formatUsageCount(today.failedOperations)} 次</span>
            <span className="tag" title={`输入 ${today.inputTokens.toLocaleString("zh-CN")} / 输出 ${today.outputTokens.toLocaleString("zh-CN")} Tokens`}>
              输入 {formatUsageCount(today.inputTokens)} / 输出 {formatUsageCount(today.outputTokens)} Tokens
            </span>
          </div>
          <div className={styles.metaRow}>
            <span className="secondary-text">上游尝试含连通测试和格式降级，Skill 对比每组发两次。失败按最终未完成的操作计。新增统计从升级后开始，实际费用以服务商账单为准。</span>
            {Object.entries(today.byFeature).map(([key, stat]) => (
              <span className="tag" key={key} title={stat.calls.toLocaleString("zh-CN")}>
                {featureLabels[key] ?? key} · 额度 {formatUsageCount(stat.calls)} / 上游 {formatUsageCount(stat.attempts)}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

const adminSections = [
  ["admin-users", "成员与邀请"], ["admin-feedback", "用户反馈"], ["admin-survey", "调查问卷"],
  ["admin-site-ai", "站点 AI"], ["admin-radar", "榜单同步"], ["admin-feeds", "早报订阅源"],
] as const;

function subscribeHash(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

function currentSection() {
  const hash = window.location.hash.slice(1).replace(/-heading$/, "");
  return adminSections.find(([id]) => id === hash)?.[0] ?? "admin-users";
}

export default function AdminConsolePage() {
  if (useIsAdmin()) return <AdminConsole />;
  return <>
    <WorkspaceHeader area="settings" />
    <section className="panel"><div className="panel-header">
      <div><h2>无访问权限</h2><p>管理后台仅对站点管理员开放。</p></div>
      <Shield size={20} aria-hidden="true" />
    </div><Link className="button" href="/settings">返回个人设置</Link></section>
  </>;
}

function AdminConsole() {
  const section = useSyncExternalStore(subscribeHash, currentSection, () => "admin-users");
  const usersApi = useApi<{ users: AdminUserRow[] }>(section === "admin-users" ? "/api/admin/users" : null, { users: [] });
  const invitesApi = useApi<{ invites: InviteRow[] }>(section === "admin-users" ? "/api/admin/invites" : null, { invites: [] });
  const feedbackApi = useApi<{ items: FeedbackRecord[]; counts: FeedbackCounts }>(section === "admin-feedback" ? "/api/admin/feedback" : null, {
    items: [],
    counts: { all: 0, open: 0, in_progress: 0, resolved: 0, dismissed: 0 },
  });
  const surveyApi = useApi<SurveyListResponse>(section === "admin-survey" ? "/api/admin/survey" : null, {
    items: [],
    summary: {
      total: 0,
      maintainCounts: { yes: 0, maybe: 0, no: 0 },
      spendCounts: {
        free_0: 0,
        "1_30": 0,
        "31_100": 0,
        "101_200": 0,
        "201_500": 0,
        "500_plus": 0,
      },
      modelCounts: [],
    },
  });
  const siteAiApi = useApi<SiteAiAdminResponse | null>(section === "admin-site-ai" ? "/api/site-ai/config" : null, null);
  const sourcesApi = useApi<{ sources: NewsSource[] }>(section === "admin-feeds" ? "/api/news/sources" : null, { sources: [] });
  const radarApi = useApi<{ nowIso: string; syncStatuses: RadarSyncStatus[]; boardStatuses: (BoardStatus & { count: number; selected: boolean })[] }>(
    section === "admin-radar" ? "/api/discover/radar?view=status" : null, { nowIso: "", syncStatuses: [], boardStatuses: [] });

  const [createOpen, setCreateOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<AdminUserRow | null>(null);
  const [provisioned, setProvisioned] = useState<ProvisionedCredential | null>(null);
  const [createdInvite, setCreatedInvite] = useState<{ url: string; id: number } | null>(null);
  const createdInviteUrl = createdInvite && invitesApi.data.invites.some((item) => item.id === createdInvite.id && item.status === "active")
    ? createdInvite.url : "";

  const [busy, setBusy] = useState(false);
  const [syncingNews, setSyncingNews] = useState(false);
  const [syncingRadar, setSyncingRadar] = useState(false);
  const [banner, setBanner] = useState("");
  const [err, setErr] = useState("");
  const [copiedKey, setCopiedKey] = useState("");

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? "" : curr)), 2000);
    } catch {
      setBanner("浏览器禁止自动复制，请手动选中复制。");
    }
  }

  async function handleCreateUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const username = String(form.get("username") ?? "").trim();
    const teamAlias = String(form.get("teamAlias") ?? "").trim();
    const password = String(form.get("password") ?? "");
    setBusy(true);
    setErr("");
    setBanner("");
    try {
      const res = await apiRequest<{ provisioned: { username: string; password: string } }>("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({
          action: "create",
          username,
          teamAlias,
          password: password || undefined,
          autoGeneratePassword: !password.trim(),
        }),
      });
      setCreateOpen(false);
      setProvisioned({ mode: "created", username: res.provisioned.username, password: res.provisioned.password });
      await usersApi.refresh();
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "创建账号失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleResetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !resetTarget) return;
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    setBusy(true);
    setErr("");
    setBanner("");
    try {
      const res = await apiRequest<{ provisioned: { username: string; password: string } }>("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({
          action: "reset_password",
          username: resetTarget.username,
          password: password || undefined,
          autoGeneratePassword: !password.trim(),
        }),
      });
      setResetTarget(null);
      setProvisioned({ mode: "reset", username: res.provisioned.username, password: res.provisioned.password });
      await usersApi.refresh();
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "重置密码失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleDisable(user: AdminUserRow) {
    const nextDisabled = !user.disabledAt;
    if (nextDisabled && !window.confirm(`停用成员「${user.username}」？停用后将立即踢下线且无法登录，数据会保留。`)) return;
    setBusy(true);
    setErr("");
    setBanner("");
    try {
      await apiRequest("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ action: "toggle_disable", userId: user.id, disabled: nextDisabled }),
      });
      await usersApi.refresh();
      setBanner(nextDisabled ? `已停用成员 ${user.username} 并注销其会话。` : `已恢复启用成员 ${user.username}。`);
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeSessions(user: AdminUserRow) {
    setBusy(true);
    setErr("");
    setBanner("");
    try {
      const res = await apiRequest<{ revokedSessions: number }>("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ action: "revoke_sessions", userId: user.id }),
      });
      await usersApi.refresh();
      setBanner(`已注销 ${user.username} 的 ${res.revokedSessions} 个活跃会话。`);
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteUser(user: AdminUserRow) {
    const confirmName = window.prompt(`此操作会永久删除成员「${user.username}」及其独立工作区数据！\n请输入该登录名 "${user.username}" 确认删除：`);
    if (!confirmName) return;
    setBusy(true);
    setErr("");
    setBanner("");
    try {
      await apiRequest("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ action: "delete", userId: user.id, confirmUsername: confirmName.trim() }),
      });
      await usersApi.refresh();
      setBanner(`已删除成员 ${user.username} 及其工作区。`);
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setErr("");
    setBanner("");
    try {
      const res = await apiRequest<{ invitePath: string; invite: InviteRow; invites: InviteRow[] }>("/api/admin/invites", {
        method: "POST",
        body: JSON.stringify({
          action: "create",
          note: String(form.get("note") ?? "").trim(),
          maxUses: Number(form.get("maxUses") ?? 1),
          ttlHours: Number(form.get("ttlHours") ?? 24),
        }),
      });
      const fullUrl = typeof window !== "undefined" ? `${window.location.origin}${res.invitePath}` : res.invitePath;
      setInviteOpen(false);
      setCreatedInvite({ url: fullUrl, id: res.invite.id });
      setCopiedKey("");
      invitesApi.acceptSaved({ invites: res.invites });
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "生成邀请链接失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeInvite(invite: InviteRow) {
    setBusy(true);
    setErr("");
    try {
      await apiRequest("/api/admin/invites", {
        method: "POST",
        body: JSON.stringify({ action: "revoke", id: invite.id }),
      });
      if (createdInvite?.id === invite.id) setCreatedInvite(null);
      await invitesApi.refresh();
      setBanner("已撤销该邀请链接。");
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "撤销失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncNews() {
    if (syncingNews) return;
    setSyncingNews(true);
    setBanner("");
    setErr("");
    try {
      const res = await apiRequest<{
        summary: { sourcesSucceeded: number; sourcesFailed: number; insertedItems: number };
      }>("/api/news", { method: "POST", body: JSON.stringify({ action: "sync" }) });
      await sourcesApi.refresh();
      setBanner(`早报同步完成：成功 ${res.summary.sourcesSucceeded} 个源，新增 ${res.summary.insertedItems} 期。`);
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "同步失败");
    } finally {
      setSyncingNews(false);
    }
  }

  async function handleSyncRadar(scope: RadarScope = "all") {
    if (syncingRadar) return;
    setSyncingRadar(true);
    setBanner("");
    setErr("");
    try {
      const res = await apiRequest<{
        summary: {
          leaderboard?: { ok: boolean; count: number; error?: string; partial?: boolean };
          releases?: { ok: boolean; count: number; newlyAdded: number; error?: string };
          priceai?: { ok: boolean; count: number; error?: string };
        };
      }>("/api/discover/radar?view=status", { method: "POST", body: JSON.stringify({ action: "sync", scope }) });
      await radarApi.refresh();
      const s = res.summary;
      setBanner([
        s.leaderboard && (s.leaderboard.error || `榜单 ${s.leaderboard.count} 条${s.leaderboard.partial ? "（部分来源异常）" : ""}`),
        s.releases && (s.releases.ok ? `目录 ${s.releases.count} 条（新增 ${s.releases.newlyAdded}）` : "模型目录同步失败"),
        s.priceai && (s.priceai.ok ? `PriceAI ${s.priceai.count} 项` : "PriceAI 同步失败"),
      ].filter(Boolean).join(" · "));
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "榜单同步失败");
    } finally {
      setSyncingRadar(false);
    }
  }

  async function handleAddSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const formEl = event.currentTarget;
    setBusy(true);
    setErr("");
    try {
      await apiRequest("/api/news/sources", {
        method: "POST",
        body: JSON.stringify({
          action: "add",
          name: String(form.get("name") ?? "").trim(),
          category: "tech_news",
          url: String(form.get("url") ?? "").trim(),
        }),
      });
      formEl.reset();
      await sourcesApi.refresh();
      setBanner("已添加自定义订阅源。");
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "添加失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleSource(src: NewsSource) {
    setBusy(true);
    setErr("");
    try {
      await apiRequest("/api/news/sources", {
        method: "POST",
        body: JSON.stringify({ action: "toggle", id: src.id, enabled: !src.enabled }),
      });
      await sourcesApi.refresh();
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "更新失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSource(src: NewsSource) {
    if (!window.confirm(`删除订阅源「${src.name}」及其历史条目？`)) return;
    setBusy(true);
    setErr("");
    try {
      await apiRequest("/api/news/sources", {
        method: "POST",
        body: JSON.stringify({ action: "delete", id: src.id }),
      });
      await sourcesApi.refresh();
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setBusy(false);
    }
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const deliveryMessage = provisioned
    ? [
        `爱之家登录地址：${origin}/login`,
        `登录名：${provisioned.username}`,
        `${provisioned.mode === "created" ? "初始密码" : "新密码"}：${provisioned.password}`,
        "首次登录后可在右上角「个人设置 → 资料与安全」修改为你自己的密码。",
      ].join("\n")
    : "";

  return (
    <div className={styles.pageStack}>
      <WorkspaceHeader area="settings">
        <button type="button" className="button" onClick={() => { setErr(""); setInviteOpen(true); }}>
          <Link2 size={15} aria-hidden="true" />
          生成邀请链接
        </button>
        <button type="button" className="button primary" onClick={() => { setErr(""); setCreateOpen(true); }}>
          <UserPlus size={15} aria-hidden="true" />
          新建成员账号
        </button>
      </WorkspaceHeader>
      <nav className="workspace-views" aria-label="管理后台栏目">
        {adminSections.map(([id, label]) => <a key={id} href={`#${id}`} aria-current={section === id ? "page" : undefined}>{label}</a>)}
      </nav>
      {(err || usersApi.error || invitesApi.error || siteAiApi.error || sourcesApi.error || radarApi.error) && (
        <p className="notice" role="alert">{err || usersApi.error || invitesApi.error || siteAiApi.error || sourcesApi.error || radarApi.error}</p>
      )}
      {(usersApi.loading || siteAiApi.loading || sourcesApi.loading || radarApi.loading) && <p role="status">正在读取栏目数据…</p>}
      {banner && <p className="secondary-text" role="status">{banner}</p>}

      {/* Provisioned one-time credential card */}
      {provisioned && (
        <section className={styles.aiBox} aria-label="一次性账号交付卡片">
          <div className={styles.cardHead}>
            <span className={styles.aiBadge}>
              <KeyRound size={15} aria-hidden="true" />
              {provisioned.mode === "created" ? "成员账号已创建" : "密码已重置"}（密码仅本次显示）
            </span>
            <button type="button" className="button small" onClick={() => setProvisioned(null)}>
              我知道了，隐藏卡片
            </button>
          </div>
          <pre
            style={{
              margin: 0,
              padding: "12px 14px",
              borderRadius: 10,
              background: "var(--panel)",
              border: "1px solid var(--line)",
              fontSize: 13.5,
              lineHeight: 1.7,
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {deliveryMessage}
          </pre>
          <div className={styles.actionRow}>
            <button
              type="button"
              className="button primary small"
              onClick={() => void copyText(deliveryMessage, "delivery")}
            >
              {copiedKey === "delivery" ? <Check size={14} /> : <Copy size={14} />}
              {copiedKey === "delivery" ? "已复制整段发给对方" : "一键复制发给对方"}
            </button>
          </div>
        </section>
      )}

      {/* Newly created invite link card */}
      {createdInviteUrl && (
        <section className={styles.aiBox} aria-label="新建邀请链接">
          <div className={styles.cardHead}>
            <span className={styles.aiBadge}>
              <Link2 size={15} aria-hidden="true" />
              邀请注册链接已生成（仅本次显示完整链接）
            </span>
            <button type="button" className="button small" onClick={() => setCreatedInvite(null)}>
              关闭
            </button>
          </div>
          <p className="secondary-text" style={{ margin: 0 }}>
            直接发给朋友或同事，对方打开后可自己设置登录名和密码（无需经由聊天软件传明文密码）：
          </p>
          <div className={styles.matchItem} style={{ background: "var(--panel)" }}>
            <code style={{ fontSize: 13.5, wordBreak: "break-all" }}>{createdInviteUrl}</code>
            <button
              type="button"
              className="button primary small"
              onClick={() => void copyText(createdInviteUrl, "invite")}
            >
              {copiedKey === "invite" ? <Check size={14} /> : <Copy size={14} />}
              {copiedKey === "invite" ? "已复制" : "复制链接"}
            </button>
          </div>
        </section>
      )}

      {/* Section 1: Member Accounts & Invites */}
      {section === "admin-users" && <section className={styles.card} aria-labelledby="admin-users-heading">
        <div className={styles.cardHead}>
          <div>
            <h2 id="admin-users-heading">成员账号分配（共 {usersApi.data.users.length} 人）</h2>
            <p className={styles.cardSub}>每个成员拥有独立隔离的 AI 账户、账单与私有工作区；可直接替对方开号，或发限时邀请链接让对方自助注册。</p>
          </div>
          <Users size={20} aria-hidden="true" />
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>登录名 / 代号</th>
                <th>角色与状态</th>
                <th>活跃会话</th>
                <th>今日 AI</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {usersApi.data.users.map((u) => (
                <tr key={u.id}>
                  <td>#{u.id}</td>
                  <td>
                    <strong>{u.username}</strong>
                    {u.teamAlias && <span className="secondary-text" style={{ marginLeft: 8 }}>({u.teamAlias})</span>}
                  </td>
                  <td>
                    <div className={styles.metaRow}>
                      <span className={`tag ${u.isAdmin ? "cyan" : ""}`}>{u.isAdmin ? "站长" : "成员"}</span>
                      {u.disabledAt ? <span className="tag danger">已停用</span> : <span className="tag">正常</span>}
                    </div>
                  </td>
                  <td>{u.activeSessions}</td>
                  <td>{u.aiCallsToday} 次</td>
                  <td>{formatIso(u.createdAt)}</td>
                  <td>
                    <div className={styles.actionRow}>
                      <button
                        type="button"
                        className="button small"
                        disabled={busy}
                        onClick={() => { setErr(""); setResetTarget(u); }}
                      >
                        <KeyRound size={13} aria-hidden="true" />
                        重置密码
                      </button>
                      {!u.isSelf && u.activeSessions > 0 && (
                        <button
                          type="button"
                          className="button small"
                          disabled={busy}
                          onClick={() => void handleRevokeSessions(u)}
                        >
                          <LogOut size={13} aria-hidden="true" />
                          踢下线
                        </button>
                      )}
                      {!u.isAdmin && (
                        <>
                          <button
                            type="button"
                            className="button small"
                            disabled={busy}
                            onClick={() => void handleToggleDisable(u)}
                          >
                            {u.disabledAt ? <UserCheck size={13} aria-hidden="true" /> : <Ban size={13} aria-hidden="true" />}
                            {u.disabledAt ? "启用" : "停用"}
                          </button>
                          <button
                            type="button"
                            className="button small danger"
                            disabled={busy}
                            onClick={() => void handleDeleteUser(u)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            删除
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Invite links sub-section */}
        <div style={{ marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--line)", display: "grid", gap: 10 }}>
          <div className="section-heading" style={{ marginBottom: 0 }}>
            <div>
              <h3>邀请注册链接</h3>
              <span className="secondary-text">适合直接发微信/群聊，用完或过期自动失效（明文链接仅创建时展示一次）。</span>
            </div>
            <button type="button" className="button small" onClick={() => { setErr(""); setInviteOpen(true); }}>
              <Plus size={14} aria-hidden="true" />
              新建邀请链接
            </button>
          </div>
          {invitesApi.data.invites.length === 0 ? (
            <p className="secondary-text" style={{ margin: 0 }}>暂未生成邀请链接。</p>
          ) : (
            <div className={styles.matchList}>
              {invitesApi.data.invites.map((inv) => {
                const st = inviteStatusLabel[inv.status];
                return (
                  <div key={inv.id} className={styles.sourceRow}>
                    <div className={styles.sourceInfo}>
                      <strong>
                        {inv.note || `邀请 #${inv.id}`}
                        <span className={`tag ${st.tone}`} style={{ marginLeft: 8 }}>{st.text}</span>
                      </strong>
                      <span className="secondary-text">
                        已注册 {inv.usedCount} / {inv.maxUses} 人 · 截止 {formatIso(inv.expiresAt)} · 创建于 {formatIso(inv.createdAt)}
                      </span>
                    </div>
                    {inv.status === "active" && (
                      <button
                        type="button"
                        className="button small danger"
                        disabled={busy}
                        onClick={() => void handleRevokeInvite(inv)}
                      >
                        撤销
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>}

      {/* Section 2: User Feedback Inbox */}
      {section === "admin-feedback" && <AdminFeedbackSection
        items={feedbackApi.data.items}
        counts={feedbackApi.data.counts}
        loading={feedbackApi.loading}
        error={feedbackApi.error}
        onRefresh={async () => { await feedbackApi.refresh(); }}
        onBanner={setBanner}
        onError={setErr}
      />}

      {/* Section 2.5: Mobile AI Usage Survey */}
      {section === "admin-survey" && <AdminSurveySection
        items={surveyApi.data.items}
        summary={surveyApi.data.summary}
        loading={surveyApi.loading}
        error={surveyApi.error}
        onRefresh={async () => { await surveyApi.refresh(); }}
        onBanner={setBanner}
        onError={setErr}
      />}

      {/* Section 3: Site AI Onboarding */}
      {section === "admin-site-ai" && siteAiApi.data?.isAdmin && (
        <SiteAiConfigCard
          key={siteAiApi.data.adminConfig?.updatedAt ?? siteAiApi.data.adminConfig?.source ?? "init"}
          status={siteAiApi.data}
          onSaved={async () => { await siteAiApi.refresh(); }}
        />
      )}

      {/* Section 4: AI Leaderboard, New Models & PriceAI Sync */}
      {section === "admin-radar" && <section className={styles.card} aria-labelledby="admin-radar-heading">
        <div className={styles.cardHead}>
          <div style={{ minWidth: 0 }}>
            <h2 id="admin-radar-heading">AI 榜单、新模型与 PriceAI 比价同步</h2>
            <p className={styles.cardSub}>
              默认每小时检查模型目录，每 2 小时检查各榜，每 4 小时检查比价。来源异常时自动重试。
            </p>
          </div>
          <div className={styles.actionRow}>
            <Link className="button small" href="/discover/rankings">查看榜单与比价</Link>
            <button type="button" className="button small primary" disabled={syncingRadar} onClick={() => void handleSyncRadar()}>
              <RefreshCw size={14} className={syncingRadar ? "sync-spinner" : undefined} aria-hidden="true" />
              {syncingRadar ? "同步中…" : "立即同步榜单与比价"}
            </button>
          </div>
        </div>
        <div className={styles.matchList}>
          {LEADERBOARD_CATEGORIES.map(category => (
            <div className={styles.sourceRow} key={category}>
              <div className={styles.sourceInfo}>
                <strong>{LEADERBOARD_CATEGORY_META[category].label}</strong>
                {radarApi.data.boardStatuses.filter(b => b.category === category).map(board => (
                  <div key={board.provider}>{board.selected && <small>当前展示 · {board.count} 条</small>}
                    <BoardDetails board={board} now={Date.parse(radarApi.data.nowIso)} />
                  </div>
                ))}
              </div>
              <button className="button small" disabled={syncingRadar} onClick={() => void handleSyncRadar(category)}>同步{LEADERBOARD_CATEGORY_META[category].label}榜</button>
            </div>
          ))}
          {radarApi.data.syncStatuses.filter(st => st.sourceKey !== "leaderboard").map((st) => (
            <div key={st.sourceKey} className={styles.sourceRow}>
              <div className={styles.sourceInfo}>
                <strong>
                  {st.sourceLabel}
                  <span className={`tag ${st.lastOkAt ? "cyan" : ""}`} style={{ marginLeft: 8 }}>
                    {st.lastOkAt ? `${st.itemCount} 条` : "待同步"}
                  </span>
                </strong>
                <span className="secondary-text">
                  {st.lastOkAt ? `上次成功 ${formatIso(st.lastOkAt)}` : "尚未完成首次同步"}
                  {st.lastError ? ` · 提示：${st.lastError}` : ""}
                </span>
              </div>
              <button className="button small" disabled={syncingRadar} onClick={() => void handleSyncRadar(st.sourceKey)}>单独同步</button>
            </div>
          ))}
        </div>
      </section>}

      {/* Section 5: Juya AI Daily & Feed Sources */}
      {section === "admin-feeds" && <section className={styles.card} aria-labelledby="admin-feeds-heading">
        <div className={styles.cardHead}>
          <div style={{ minWidth: 0 }}>
            <h2 id="admin-feeds-heading">AI 早报订阅源</h2>
            <p className={styles.cardSub} style={{ overflowWrap: "anywhere" }}>默认仅保留「橘鸦 AI 早报」（<code>https://daily.juya.uk/rss.xml</code>），保持高信噪比；后台每小时自动检查更新。</p>
          </div>
          <div className={styles.actionRow}>
            <Link className="button small" href="/discover/news">查看早报</Link>
            <button type="button" className="button small primary" disabled={syncingNews} onClick={() => void handleSyncNews()}>
              <RefreshCw size={14} className={syncingNews ? "sync-spinner" : undefined} aria-hidden="true" />
              {syncingNews ? "同步中…" : "立即同步早报"}
            </button>
          </div>
        </div>

        <div className={styles.matchList} style={{ marginBottom: 14 }}>
          {sourcesApi.data.sources.map((src) => (
            <div key={src.id} className={styles.sourceRow}>
              <div className={styles.sourceInfo}>
                <strong>
                  <Rss size={13} style={{ display: "inline", verticalAlign: "-2px", marginRight: 6 }} aria-hidden="true" />
                  {src.name}
                  {src.isBuiltin && <span className="tag cyan" style={{ marginLeft: 8 }}>默认推荐</span>}
                </strong>
                <span className="secondary-text">{src.url}</span>
                <span className="secondary-text">
                  {src.lastOkAt ? `上次成功 ${formatIso(src.lastOkAt)}` : "尚未同步"}
                  {src.lastError ? ` · 最近报错：${src.lastError}` : ""}
                </span>
              </div>
              <div className={styles.actionRow}>
                <button type="button" className="button small" disabled={busy} onClick={() => void handleToggleSource(src)}>
                  {src.enabled ? "已启用" : "已停用"}
                </button>
                <button type="button" className="button small danger" disabled={busy} onClick={() => void handleDeleteSource(src)}>
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>

        <form className="form" style={{ padding: 0 }} onSubmit={handleAddSource}>
          <div className="form-row">
            <label className="field">
              追加自定义源名称（可选）
              <input name="name" required maxLength={80} placeholder="例如 某个精选中文 AI 周刊" />
            </label>
            <label className="field">
              RSS / Atom 链接
              <input name="url" type="url" required maxLength={500} placeholder="https://example.com/rss.xml" />
            </label>
          </div>
          <div className="form-actions">
            <button className="button" disabled={busy}>
              <Plus size={14} aria-hidden="true" />
              添加自定义源
            </button>
          </div>
        </form>
      </section>}

      {/* Modal: Create User */}
      {createOpen && (
        <Modal title="新建成员账号" onClose={() => { if (!busy) setCreateOpen(false); }}>
          <form className="form" onSubmit={handleCreateUser}>
            <label className="field">
              登录名（3–40 位英文/数字/点/下划线，以字母或数字开头）
              <input name="username" required minLength={3} maxLength={40} placeholder="例如 zhangsan" autoCapitalize="none" spellCheck={false} />
            </label>
            <label className="field">
              团队显示代号（可选，可填中文昵称）
              <input name="teamAlias" maxLength={32} placeholder="例如 老张（留空则显示匿名编号）" />
            </label>
            <label className="field">
              初始密码（留空则自动生成 12 位随机强密码）
              <input name="password" type="text" maxLength={128} placeholder="留空自动生成，创建后可一键复制发给对方" autoComplete="off" />
            </label>
            <div className="form-actions">
              <button type="button" className="button" disabled={busy} onClick={() => setCreateOpen(false)}>取消</button>
              <button className="button primary" disabled={busy}>
                <UserPlus size={14} aria-hidden="true" />
                {busy ? "创建中…" : "确认创建"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Modal: Reset Password */}
      {resetTarget && (
        <Modal title={`重置密码 · ${resetTarget.username}`} onClose={() => { if (!busy) setResetTarget(null); }}>
          <form className="form" onSubmit={handleResetPassword}>
            <p className="secondary-text" style={{ margin: 0 }}>
              重置密码后会立即注销该账号的所有旧登录会话，并撤销旧的本机上报密钥。
            </p>
            <label className="field">
              新密码（留空则自动生成 12 位随机强密码）
              <input name="password" type="text" maxLength={128} placeholder="留空自动生成" autoComplete="off" />
            </label>
            <div className="form-actions">
              <button type="button" className="button" disabled={busy} onClick={() => setResetTarget(null)}>取消</button>
              <button className="button primary" disabled={busy}>
                <KeyRound size={14} aria-hidden="true" />
                {busy ? "重置中…" : "确认重置"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Modal: Create Invite Link */}
      {inviteOpen && (
        <Modal title="生成自助注册邀请链接" onClose={() => { if (!busy) setInviteOpen(false); }}>
          <form className="form" onSubmit={handleCreateInvite}>
            <label className="field">
              备注（仅站长可见）
              <input name="note" maxLength={80} placeholder="例如 给小李 / 给硬件组朋友" />
            </label>
            <div className="form-row">
              <div className="field">
                <label htmlFor="invite-max-uses">允许注册人数</label>
                <select id="invite-max-uses" name="maxUses" defaultValue="1">
                  <option value="1">1 人（一次性链接，最安全）</option>
                  <option value="3">3 人</option>
                  <option value="5">5 人</option>
                  <option value="10">10 人</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="invite-ttl-hours">链接有效期</label>
                <select id="invite-ttl-hours" name="ttlHours" defaultValue="24">
                  <option value="24">24 小时</option>
                  <option value="72">3 天</option>
                  <option value="168">7 天</option>
                  <option value="720">30 天</option>
                </select>
              </div>
            </div>
            <div className="form-actions">
              <button type="button" className="button" disabled={busy} onClick={() => setInviteOpen(false)}>取消</button>
              <button className="button primary" disabled={busy}>
                <Link2 size={14} aria-hidden="true" />
                {busy ? "生成中…" : "生成邀请链接"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
