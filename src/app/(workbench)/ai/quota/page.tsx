"use client";

import { Suspense, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { Download, ExternalLink, Plus, RefreshCw, SlidersHorizontal, Sparkles, User, Users } from "lucide-react";
import { apiRequest, useApi } from "@/components/ClientPage";
import { formatQuotaTime } from "@/components/CodexQuota";
import { QuotaForecast } from "@/components/QuotaForecast";
import { computeQuotaForecast, SHARED_QUOTA_STALE_MS, WEEKLY_CYCLE } from "@/lib/quota-forecast";
import { formatResetCountdown } from "@/lib/time";
import { Modal } from "@/components/Modal";
import { WindowsSilentFixBanner } from "@/components/WindowsSilentFixBanner";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import {
  DEFAULT_CNY_RATE,
  missingQuotaLabel,
  modelPoolLabels,
  quotaSourceLabels,
  quotaSnapshotStale,
  quotaSyncLabel,
  usageSyncLabel,
  type CollectionStatus,
  windowKindLabels,
  type CycleAttribution,
  type ModelPool,
  type SharedQuotaPoolReport,
  type WindowKind,
} from "@/lib/shared-quota";
import { formatUsageCount } from "@/lib/usage-format";
import styles from "./quota.module.css";

interface WorkspaceUserOption {
  id: number;
  label: string;
}

interface SharedQuotaPayload {
  currentUserId: number;
  now: string;
  workspaceUsers: WorkspaceUserOption[];
  pools: SharedQuotaPoolReport[];
}

const ENDPOINT = "/api/shared-quota";
const AGY_CLI_WIN_PS_CMD = "irm https://antigravity.google/cli/install.ps1 | iex";
const AGY_CLI_WIN_CMD_CMD = 'for %I in ("%TEMP%\\agy-cli-%RANDOM%%RANDOM%") do (mkdir %I && (curl -fsSL https://antigravity.google/cli/install.cmd -o "%~I\\install.cmd" && call "%~I\\install.cmd" & rmdir /s /q %I))';
const AGY_CLI_UNIX_CMD = "curl -fsSL https://antigravity.google/cli/install.sh | bash";
const subscribeToOrigin = () => () => {};
const SEGMENT_CLASSES = [styles.seg0, styles.seg1, styles.seg2, styles.seg3, styles.seg4];

function validWorkbenchOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    return null;
  }
  return /^[a-z0-9:.\[\]-]+$/i.test(url.host) ? url.origin : null;
}

function fmtUsd(value: number) {
  if (value > 0 && value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

function fmtCny(usd: number, rate: number) {
  const cny = usd * rate;
  return cny >= 100 ? `¥${cny.toFixed(0)}` : `¥${cny.toFixed(1)}`;
}

function fmtRelativeSync(iso: string | null, nowMs: number) {
  if (!iso) return "尚未上报";
  const diffSec = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000));
  if (!Number.isFinite(diffSec)) return "未知";
  if (diffSec < 60) return "刚刚同步";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

function remainingSeverity(remainingPct: number | null) {
  if (remainingPct === null) return "";
  if (remainingPct <= 15) return "critical";
  if (remainingPct <= 35) return "warning";
  return "";
}

function CycleCard({
  cycle,
  currentUserId,
  cnyRate,
  nowMs,
  isSolo,
  onOpenManual,
  collection,
}: {
  cycle: CycleAttribution;
  currentUserId: number;
  cnyRate: number;
  nowMs: number;
  isSolo: boolean;
  onOpenManual: (windowKind: WindowKind) => void;
  collection?: CollectionStatus;
}) {
  const hidden = useAmountsHidden();
  const usd = (value: number) => hidden ? amountMask : fmtUsd(value);
  const cny = (value: number) => hidden ? amountMask : fmtCny(value, cnyRate);
  const stale = quotaSnapshotStale(cycle.sampledAt, nowMs);
  const severity = stale ? "warning" : remainingSeverity(cycle.remainingPercent);
  const usedPct = cycle.usedPercent;
  const remainingPct = cycle.remainingPercent;
  const forecast = cycle.windowKind === "weekly" && cycle.isActive && !cycle.isFallbackWindow
    ? computeQuotaForecast({
        usedPercent: cycle.usedPercent,
        resetAt: cycle.resetAt,
        cycleStartAt: cycle.cycleStartAt,
        sampledAt: cycle.sampledAt,
        now: nowMs,
        cycle: WEEKLY_CYCLE,
        staleMs: SHARED_QUOTA_STALE_MS,
        resetEstimated: cycle.resetEstimated,
      })
    : null;

  return (
    <section className={styles.cycleCard} aria-label={`${modelPoolLabels[cycle.modelPool]} ${windowKindLabels[cycle.windowKind]}`}>
      <div className={styles.cycleHead}>
        <div>
          <h2>{windowKindLabels[cycle.windowKind]}</h2>
          <p className={styles.cycleMeta}>
            {cycle.isFallbackWindow
              ? isSolo
                ? "按最近滚动窗口统计 · 尚未收到本轮剩余百分比"
                : "按最近滚动窗口统计 · 尚未收到本轮总池剩余额度"
              : cycle.resetEstimated ? "官方尚未给出重置时间，暂按窗口长度估算周期"
                : `${formatResetCountdown(cycle.resetAt, nowMs)}（${cycle.resetAt ? formatQuotaTime(cycle.resetAt) : "未知"}）`}
          </p>
        </div>
        <div className={styles.pillRow}>
          {cycle.isFallbackWindow && <span className="tag warn">{missingQuotaLabel(collection?.[cycle.windowKind])}</span>}
          {stale && <span className="tag warn">快照已过期 · 超过 2 小时未更新</span>}
          {!stale && !cycle.isFallbackWindow && cycle.estimatedFullCycleUsd !== null && (
            <span className="tag cyan" title={isSolo ? "按本轮已上报等效金额 ÷ 已用百分比反推" : "按当前全员上报等效金额 ÷ 总池已用百分比反推"}>
              估算满额 ≈ {usd(cycle.estimatedFullCycleUsd)}
            </span>
          )}
          <button
            type="button"
            className="button small"
            onClick={() => onOpenManual(cycle.windowKind)}
            title="手动校准当前剩余百分比与重置时间"
          >
            校准
          </button>
        </div>
      </div>

      <div className={styles.quotaSummary}>
        <div className={styles.quotaNumbers}>
          <div>
            {remainingPct !== null && usedPct !== null ? (
              <span className={`${styles.quotaPrimary} ${severity ? styles[severity] : ""}`}>
                {stale ? "上次剩余" : "剩余"} {remainingPct.toFixed(1)}%
              </span>
            ) : (
              <span className={styles.quotaPrimary}>总额度未知</span>
            )}
            {!stale && usedPct !== null && <span className={styles.quotaSub}> · 已用 {usedPct.toFixed(1)}%</span>}
          </div>
          <span className={styles.quotaSub}>
            {isSolo ? "本轮等效消耗" : "已上报合计"} {usd(cycle.totalCostUsd)}（{cny(cycle.totalCostUsd)}）
          </span>
        </div>

        {!stale && <div className={styles.segmentedBar} role="img" aria-label={isSolo ? "已用额度进度条" : "成员占用比例条"}>
          {isSolo ? (
            usedPct !== null && usedPct > 0 ? (
              <div className="plan-bar-fill" style={{ width: `${Math.min(100, usedPct)}%` }} />
            ) : null
          ) : usedPct !== null && cycle.totalCostUsd > 0 ? (
            cycle.members.map((member, index) => {
              const width = member.attributedQuotaPercent ?? 0;
              if (width <= 0) return null;
              return (
                <div
                  key={member.userId}
                  className={`${styles.segment} ${SEGMENT_CLASSES[index % SEGMENT_CLASSES.length]}`}
                  style={{ width: `${Math.min(100, width)}%` }}
                  title={`${member.label}：约占总套餐 ${width.toFixed(1)}%（占已用 ${(member.sharePercent ?? 0).toFixed(1)}%）`}
                />
              );
            })
          ) : cycle.totalCostUsd > 0 ? (
            cycle.members.map((member, index) => {
              const width = member.sharePercent ?? 0;
              if (width <= 0) return null;
              return (
                <div
                  key={member.userId}
                  className={`${styles.segment} ${SEGMENT_CLASSES[index % SEGMENT_CLASSES.length]}`}
                  style={{ width: `${Math.min(100, width)}%` }}
                  title={`${member.label}：占当前已上报金额 ${width.toFixed(1)}%`}
                />
              );
            })
          ) : usedPct !== null && usedPct > 0 ? (
            <div className="plan-bar-fill" style={{ width: `${Math.min(100, usedPct)}%` }} />
          ) : null}
        </div>}

        <p className={styles.quotaSub}>
          {cycle.sampledAt
            ? `${cycle.source ? quotaSourceLabels[cycle.source] : "快照"} · ${formatQuotaTime(cycle.sampledAt)}（北京时间） · 周期起点 ${formatQuotaTime(cycle.cycleStartAt)}`
            : `统计区间自 ${formatQuotaTime(cycle.cycleStartAt)} 起`}
        </p>
        {forecast && <QuotaForecast forecast={forecast} variant="detail" scopeLabel={isSolo ? undefined : "整池"} />}
      </div>

      {!cycle.isComplete && cycle.pendingMembers.length > 0 && (
        <div className="notice" role="status">
          {isSolo ? (
            <>
              <strong>待同步：</strong>
              {cycle.members.some(member => member.syncStatus === "partial")
                ? "本机用量读取不完整。请检查本地对话库，下一次完整上报后将自动重算。"
                : "本机客户端近期尚未上报，在电脑运行同步脚本或保持定时任务开启后将自动更新。"}
            </>
          ) : (
            <>
              <strong>待校准：</strong>
              {cycle.pendingMembers.join("、")} 的用量待补齐，当前占比仅反映已上报数据，补传后将自动重算。
            </>
          )}
        </div>
      )}

      {cycle.members.length === 0 ? (
        <p className="empty">暂无成员</p>
      ) : (
        <ul className={styles.memberList} role="list">
          {cycle.members.map((member, index) => {
            const swatchClass = SEGMENT_CLASSES[index % SEGMENT_CLASSES.length];
            const syncClass = member.syncStatus === "synced"
              ? styles.syncOk
              : member.syncStatus === "stale" || member.syncStatus === "partial"
                ? styles.syncWarn
                : styles.syncMuted;
            const syncLabel = member.syncStatus === "synced"
              ? `已同步 · ${fmtRelativeSync(member.lastSyncedAt, nowMs)}`
              : member.syncStatus === "partial" ? "用量待补传" : member.syncStatus === "stale"
                ? `待同步 · ${fmtRelativeSync(member.lastSyncedAt, nowMs)}`
                : "尚未上报";

            const rowContent = (
              <div className={styles.memberRow}>
                <div>
                  <div className={styles.memberIdentity}>
                    {!isSolo && <span className={`${styles.swatch} ${swatchClass}`} aria-hidden="true" />}
                    <span className={styles.memberName}>
                      {isSolo ? "本轮个人用量明细" : `${member.label}${member.userId === currentUserId ? "（你）" : ""}`}
                    </span>
                    <span className={`secondary-text ${syncClass}`}>{syncLabel}</span>
                  </div>
                  <div className={styles.memberSub}>
                    <span>{usd(member.costUsd)}（{cny(member.costUsd)}）</span>
                    <span>{formatUsageCount(member.requests)} 次请求</span>
                    <span>{formatUsageCount(member.totalTokens)} tok</span>
                  </div>
                </div>
                <div className={styles.memberMetric}>
                  {isSolo ? (
                    <>
                      <div className={styles.memberQuota}>{usd(member.costUsd)}</div>
                      <div className={styles.memberShare}>
                        {member.costUsd > 0 ? `约 ${cny(member.costUsd)}` : "本轮无用量"}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className={styles.memberQuota}>
                        {!stale && member.attributedQuotaPercent !== null
                          ? `约占 ${member.attributedQuotaPercent.toFixed(1)}%`
                          : member.sharePercent !== null
                            ? `${member.sharePercent.toFixed(1)}%`
                            : "—"}
                      </div>
                      <div className={styles.memberShare}>
                        {!stale && member.attributedQuotaPercent !== null && member.sharePercent !== null
                          ? `占已用 ${member.sharePercent.toFixed(1)}%`
                          : member.sharePercent !== null
                            ? "金额占比"
                            : "本轮无用量"}
                      </div>
                    </>
                  )}
                </div>
              </div>
            );

            return (
              <li key={member.userId}>
                {member.models.length > 0 ? (
                  <details className={styles.memberDetails} open={isSolo}>
                    <summary>{rowContent}</summary>
                    <div className={styles.modelBreakdown}>
                      {member.models.map((item) => (
                        <div className={styles.modelLine} key={item.model}>
                          <span>{item.model}</span>
                          <span>
                            {usd(item.costUsd)} · {formatUsageCount(item.requests)} 次 · {formatUsageCount(item.totalTokens)} tok
                          </span>
                        </div>
                      ))}
                    </div>
                  </details>
                ) : (
                  rowContent
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function SharedQuotaPageInner() {
  const hidden = useAmountsHidden();
  const usd = (value: number) => hidden ? amountMask : fmtUsd(value);
  const searchParams = useSearchParams();
  const initialCreateParam = searchParams.get("create");
  const initialCreateMode: "solo" | "shared" = initialCreateParam === "shared" ? "shared" : "solo";

  const state = useApi<SharedQuotaPayload>(ENDPOINT, {
    currentUserId: 0,
    now: "",
    workspaceUsers: [],
    pools: [],
  }, 60_000);

  const selectedPoolId = Number(searchParams.get("pool"));
  function setSelectedPoolId(poolId: number | null) {
    window.history.replaceState(null, "", poolId ? `/ai/quota?pool=${poolId}` : "/ai/quota");
  }
  const [selectedModelPool, setSelectedModelPool] = useState<ModelPool>("gemini");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [issuedToken, setIssuedToken] = useState<{ poolId: number; token: string } | null>(null);
  const [setupAddress, setSetupAddress] = useState<string | null>(null);
  const [sshTarget, setSshTarget] = useState("");

  // Modal states
  const [createOpen, setCreateOpen] = useState(initialCreateParam === "solo" || initialCreateParam === "shared");
  const [createMode, setCreateMode] = useState<"solo" | "shared">(initialCreateMode);
  const [newPoolName, setNewPoolName] = useState(initialCreateMode === "solo" ? "我的 Gemini 额度" : "Gemini 共享套餐");
  const [newPoolRate, setNewPoolRate] = useState(String(DEFAULT_CNY_RATE));
  const [newPoolMembers, setNewPoolMembers] = useState<number[]>([]);

  function openCreateModal(mode: "solo" | "shared") {
    setCreateMode(mode);
    setNewPoolName(mode === "solo" ? "我的 Gemini 额度" : "Gemini 共享套餐");
    setNewPoolMembers([]);
    setCreateOpen(true);
  }

  function switchCreateMode(nextMode: "solo" | "shared") {
    setCreateMode(nextMode);
    if (nextMode === "solo") {
      setNewPoolMembers([]);
      if (newPoolName === "Gemini 共享套餐" || !newPoolName.trim()) {
        setNewPoolName("我的 Gemini 额度");
      }
    } else if (newPoolName === "我的 Gemini 额度" || !newPoolName.trim()) {
      setNewPoolName("Gemini 共享套餐");
    }
  }

  const [membersOpen, setMembersOpen] = useState(false);
  const [addMemberUserId, setAddMemberUserId] = useState("");

  const [manualTarget, setManualTarget] = useState<{ poolId: number; modelPool: ModelPool; windowKind: WindowKind } | null>(null);
  const [manualRemaining, setManualRemaining] = useState("");
  const [manualError, setManualError] = useState("");
  const [manualResetLocal, setManualResetLocal] = useState("");

  const browserOrigin = useSyncExternalStore(subscribeToOrigin, () => window.location.origin, () => "");
  const setupUrl = setupAddress ?? browserOrigin;
  const validOrigin = validWorkbenchOrigin(setupUrl);

  const nowMs = state.data.now ? Date.parse(state.data.now) : 0;
  const activePool = state.data.pools.find((p) => p.id === selectedPoolId) ?? state.data.pools[0] ?? null;
  const activeModelView = activePool
    ? (activePool.modelPools.find((mp) => mp.modelPool === selectedModelPool) ?? activePool.modelPools[0] ?? null)
    : null;

  async function runAction<T = { ok?: boolean }>(payload: object, okMessage: string): Promise<T | null> {
    setBusy(true);
    setMessage("");
    try {
      const result = await apiRequest<T>(ENDPOINT, { method: "POST", body: JSON.stringify(payload) });
      setMessage(okMessage);
      await state.refresh();
      return result;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "操作失败");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePool(event: React.FormEvent) {
    event.preventDefault();
    const rate = Number(newPoolRate);
    const isSoloCreate = createMode === "solo";
    const result = await runAction<{ ok: boolean; poolId: number }>(
      {
        action: "create_pool",
        name: newPoolName.trim(),
        memberUserIds: isSoloCreate ? [] : newPoolMembers,
        cnyRate: Number.isFinite(rate) ? rate : DEFAULT_CNY_RATE,
      },
      isSoloCreate
        ? "个人 Gemini 额度池已创建。请在下方生成上传密钥并配对本机同步客户端。"
        : "共享额度池已创建。请在下方生成上传密钥并完成本机同步配对。",
    );
    if (result?.poolId) {
      setSelectedPoolId(result.poolId);
      setCreateOpen(false);
      setNewPoolMembers([]);
    }
  }

  async function handleIssueToken(poolId: number) {
    setIssuedToken(null);
    const result = await runAction<{ token?: string }>(
      { action: "issue_token", poolId },
      "上传密钥已生成（仅显示一次），请复制到本机同步工具的配对提示中。",
    );
    if (result?.token) setIssuedToken({ poolId, token: result.token });
  }

  async function handleRevokeToken(poolId: number) {
    if (!window.confirm("撤销后，使用这把密钥的所有设备将停止向此池上传。恢复同步需生成新密钥并重新配对。确定撤销吗？")) return;
    setIssuedToken(null);
    await runAction({ action: "revoke_token", poolId }, "你的上传密钥已撤销。");
  }

  async function handleAddMember(event: React.FormEvent) {
    event.preventDefault();
    if (!activePool || !addMemberUserId) return;
    const ok = await runAction(
      { action: "add_member", poolId: activePool.id, userId: Number(addMemberUserId) },
      "成员已加入共享池。",
    );
    if (ok) setAddMemberUserId("");
  }

  async function handleRemoveMember(targetUserId: number, label: string) {
    if (!activePool) return;
    if (!window.confirm(`确定将「${label}」移出共享池吗？对方的上传密钥会同步失效。`)) return;
    await runAction({ action: "remove_member", poolId: activePool.id, userId: targetUserId }, `已移出 ${label}。`);
  }

  async function handleLeavePool() {
    if (!activePool || activePool.role !== "member" || busy) return;
    if (!window.confirm(`退出「${activePool.name}」后，你将无法查看该池，相关设备的上传密钥立即失效。已上报的历史记录会保留。确定退出吗？`)) return;
    const ok = await runAction({ action: "leave_pool", poolId: activePool.id }, "已退出共享池。");
    if (ok) {
      setIssuedToken(null);
      setSelectedPoolId(null);
    }
  }

  async function handleArchivePool() {
    if (!activePool) return;
    if (!window.confirm(`确定归档共享池「${activePool.name}」吗？所有成员的上报密钥将立即停用。`)) return;
    const ok = await runAction({ action: "archive_pool", poolId: activePool.id }, "共享池已归档。");
    if (ok) setSelectedPoolId(null);
  }

  function openManualModal(windowKind: WindowKind) {
    if (!activePool || !activeModelView) return;
    setMessage("");
    const currentCycle = windowKind === "5h" ? activeModelView.active5h : activeModelView.activeWeekly;
    setManualError("");
    setManualRemaining(currentCycle?.remainingPercent != null && !quotaSnapshotStale(currentCycle.sampledAt, nowMs) ? String(currentCycle.remainingPercent) : "");
    setManualResetLocal(currentCycle?.resetAt && !currentCycle.resetEstimated ? new Date(Date.parse(currentCycle.resetAt) + 8 * 3600_000).toISOString().slice(0, 16) : "");
    setManualTarget({ poolId: activePool.id, modelPool: activeModelView.modelPool, windowKind });
  }

  async function handleManualQuota(event: React.FormEvent) {
    event.preventDefault();
    if (!manualTarget) return;
    const remaining = Number(manualRemaining);
    const parsedReset = Date.parse(`${manualResetLocal}+08:00`);
    if (!manualRemaining.trim() || !Number.isFinite(remaining) || remaining < 0 || remaining > 100 || !Number.isFinite(parsedReset)) {
      setManualError("请输入 0–100 的剩余百分比和有效的重置时间。");
      return;
    }
    if (parsedReset <= nowMs || parsedReset > nowMs + 14 * 86_400_000) {
      setManualError("请选择未来 14 天内的重置时间（北京时间）。");
      return;
    }
    setManualError("");
    const ok = await runAction(
      {
        action: "record_manual_quota",
        poolId: manualTarget.poolId,
        modelPool: manualTarget.modelPool,
        windowKind: manualTarget.windowKind,
        remainingPercent: remaining,
        resetAt: new Date(parsedReset).toISOString(),
      },
      "总池额度已校准并重新计算分摊比例。",
    );
    if (ok) setManualTarget(null);
  }

  async function copyText(text: string, feedback: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(feedback);
    } catch {
      setMessage("无法自动复制，请手动选中复制。");
    }
  }

  const windowsSetupCmd = validOrigin
    ? `Unblock-File -LiteralPath .\\sync-win.ps1 -ErrorAction SilentlyContinue; powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\\sync-win.ps1 -Action setup -WorkbenchUrl '${validOrigin}'`
    : "";
  const unixSetupCmd = validOrigin
    ? `./sync.sh setup "${validOrigin}"`
    : "";
  const windowsTunnelCmd = sshTarget.trim() && /^(?:[a-z0-9_][a-z0-9_.-]*@)?[a-z0-9][a-z0-9.-]*$/i.test(sshTarget.trim())
    ? `ssh.exe -N -o ExitOnForwardFailure=yes -L 127.0.0.1:13100:127.0.0.1:3100 '${sshTarget.trim()}'`
    : "";

  const otherWorkspaceUsers = state.data.workspaceUsers.filter((u) => u.id !== state.data.currentUserId);
  const addableMembers = activePool
    ? state.data.workspaceUsers.filter((u) => !activePool.members.some((m) => m.userId === u.id))
    : [];

  const activeIsSolo = Boolean(activePool && activePool.members.length <= 1);

  return (
    <>
      <WorkspaceHeader area="ai">
        <button type="button" className="button primary small" onClick={() => openCreateModal("solo")}>
          <Plus size={15} aria-hidden="true" /> 新建额度池
        </button>
        <button type="button" className="button small" onClick={() => void state.refresh()}>
          <RefreshCw size={14} aria-hidden="true" /> 刷新
        </button>
      </WorkspaceHeader>

      {state.error && <div className="notice page-error" role="alert">{state.error} <button className="button small" onClick={() => void state.refresh()}>重新读取</button></div>}
      {message && <p className="notice page-error" role="status">{message}</p>}
      <WindowsSilentFixBanner />
      {state.loading && <p className="empty" role="status">正在读取 Gemini 额度…</p>}

      {!state.loading && !state.error && state.data.pools.length === 0 && (
        <section className={styles.emptyHero}>
          <h2>接入 Antigravity / Gemini 实时额度</h2>
          <p>
            <strong>支持个人独享与多人合租。</strong>个人池的剩余额度仅本人可见。请求数与 Tokens 计入团队排行，等效花费遵循个人设置中的花费可见范围。
          </p>
          <div className="detail-actions">
            <button type="button" className="button primary" onClick={() => openCreateModal("solo")}>
              <User size={15} aria-hidden="true" /> 新建个人 Gemini 额度（独享）
            </button>
            <button type="button" className="button" onClick={() => openCreateModal("shared")}>
              <Users size={15} aria-hidden="true" /> 新建多人共享池（合租分摊）
            </button>
          </div>
        </section>
      )}

      {!state.loading && activePool && activeModelView && (
        <div className={styles.stack}>
          <div className={styles.poolBar}>
            <div className={styles.poolMeta}>
              {state.data.pools.length > 1 ? (
                <select
                  className="analytics-input"
                  aria-label="选择 Gemini 额度池"
                  value={activePool.id}
                  onChange={(event) => setSelectedPoolId(Number(event.target.value))}
                >
                  {state.data.pools.map((pool) => (
                    <option key={pool.id} value={pool.id}>
                      {pool.name}{pool.members.length <= 1 ? "（个人独享）" : `（${pool.members.length} 人共享）`}
                    </option>
                  ))}
                </select>
              ) : (
                <span className={styles.poolTitle}>{activePool.name}</span>
              )}
              <span className={`tag ${activeIsSolo ? "cyan" : ""}`}>
                {activeIsSolo ? "个人独享 · 剩余额度仅本人可见" : `${activePool.members.length} 位成员共享`}
              </span>
              <span className="secondary-text">参考汇率 1 USD = ¥{activePool.cnyRate}</span>
            </div>

            <div className="detail-actions">
              {activePool.role === "member" && (
                <button type="button" className="button small danger" disabled={busy} onClick={() => void handleLeavePool()}>退出共享池</button>
              )}
              {activePool.role === "owner" && (
                <>
                  <button type="button" className="button small" onClick={() => setMembersOpen(true)}>
                    <Users size={14} aria-hidden="true" /> {activeIsSolo ? "添加成员转为共享" : "管理成员"}
                  </button>
                  <button type="button" className="button small danger" disabled={busy} onClick={() => void handleArchivePool()}>
                    {activeIsSolo ? "归档额度池" : "归档共享池"}
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="filters" role="group" aria-label="模型额度池">
            {activePool.modelPools.map((mp) => (
              <button
                key={mp.modelPool}
                type="button"
                className={`filter${activeModelView.modelPool === mp.modelPool ? " active" : ""}`}
                aria-pressed={activeModelView.modelPool === mp.modelPool}
                onClick={() => setSelectedModelPool(mp.modelPool)}
              >
                {modelPoolLabels[mp.modelPool]}
              </button>
            ))}
          </div>

          <div className={styles.syncSummary}>
            <strong>{quotaSyncLabel(activePool.myToken.lastSyncedAt, activePool.myToken.active, nowMs, activePool.myToken.collection)}</strong>
            {activePool.myToken.lastSyncedAt && <span>我的设备最近上报 · {formatQuotaTime(activePool.myToken.lastSyncedAt)}（北京时间）</span>}
            {activePool.myToken.collection && <span>{usageSyncLabel(activePool.myToken.collection)}</span>}
            {activePool.myToken.collection?.cli === "failed" && <span>官方 CLI 查询失败，请检查 agy 登录状态和网络。</span>}
            {!activePool.myToken.active ? <span>在下方生成上传密钥，再到电脑上配对。</span>
              : activeModelView.active5h?.isFallbackWindow || activeModelView.activeWeekly?.isFallbackWindow
                ? <span>用量和额度分别同步。可用 <code>agy usage --json</code> 核对官方返回的窗口，或在下方校准。</span>
                : null}
          </div>
          <div className={styles.windowGrid}>
            {activeModelView.active5h && (
              <CycleCard
                cycle={activeModelView.active5h}
                collection={activeModelView.modelPool === "gemini" ? activePool.myToken.collection : undefined}
                currentUserId={state.data.currentUserId}
                cnyRate={activePool.cnyRate}
                nowMs={nowMs}
                isSolo={activeIsSolo}
                onOpenManual={openManualModal}
              />
            )}
            {activeModelView.activeWeekly && (
              <CycleCard
                cycle={activeModelView.activeWeekly}
                collection={activeModelView.modelPool === "gemini" ? activePool.myToken.collection : undefined}
                currentUserId={state.data.currentUserId}
                cnyRate={activePool.cnyRate}
                nowMs={nowMs}
                isSolo={activeIsSolo}
                onOpenManual={openManualModal}
              />
            )}
          </div>

          {activeModelView.history.length > 0 && (
            <section className={styles.panelCard}>
              <details className="resource-details" style={{ marginTop: 0, borderTop: 0 }}>
                <summary>
                  <span>{activeIsSolo ? "历史周期记录" : "历史周期分摊"}（共 {activeModelView.history.length} 轮）</span>
                  <span className="secondary-text">按重置时间自动归档</span>
                </summary>
                <div className={styles.historyList} style={{ marginTop: 12 }}>
                  {activeModelView.history.map((item) => (
                    <div className={styles.historyItem} key={`${item.windowKind}-${item.cycleId ?? item.cycleStartAt}`}>
                      <div className={styles.historyHead}>
                        <strong>
                          {windowKindLabels[item.windowKind]} · {formatQuotaTime(item.cycleStartAt)} ~ {item.resetAt ? formatQuotaTime(item.resetAt) : "未知"}
                        </strong>
                        <span className="secondary-text">
                          已用 {item.usedPercent !== null ? `${item.usedPercent.toFixed(1)}%` : "未知"} · {activeIsSolo ? "等效消耗" : "合计"} {usd(item.totalCostUsd)}
                          {!activeIsSolo && !item.isComplete ? " · 含未补齐成员" : ""}
                        </span>
                      </div>
                      {!activeIsSolo && (
                        <div className={styles.historyShares}>
                          {item.members.map((m) => (
                            <span key={m.userId}>
                              {m.label}：{m.attributedQuotaPercent !== null ? `占套餐 ${m.attributedQuotaPercent.toFixed(1)}%` : "—"}（{usd(m.costUsd)}
                              {m.sharePercent !== null ? ` / ${m.sharePercent.toFixed(1)}%` : ""}）
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            </section>
          )}

          <section className={styles.panelCard} aria-labelledby="shared-quota-sync-heading">
            <div className={styles.panelHead}>
              <div>
                <h2 id="shared-quota-sync-heading">本机自动上报与配对（仅本人密钥）</h2>
                <p className="resource-sub">
                  在 Antigravity「费用对账」中配对 <code>agy-cost</code>，默认每 5 分钟同步本机用量与花费。个人独享的桌面端用户建议同时安装 <code>agy</code> CLI 1.5.22+ 并登录同一账号，即可免 PowerTools 自动同步官方剩余百分比（平时照常只用桌面端）；官方只返回周额度时，5 小时窗口保持未知。
                </p>
              </div>
              <a className="button small primary" href={`${ENDPOINT}/download?package=agy-cost`}>
                <Download size={14} aria-hidden="true" /> 下载 agy-cost 插件包 (.zip)
              </a>
            </div>

            <div className={styles.setupGrid}>
              <div className={styles.setupBox}>
                <h3>1. 你的个人上传密钥</h3>
                <p className="secondary-text">
                  {activePool.myToken.expiresAt
                    ? `密钥${activePool.myToken.active ? "有效至" : "已过期于"} ${formatQuotaTime(activePool.myToken.expiresAt)}`
                    : "尚未生成上传密钥"}
                  {activePool.myToken.lastSyncedAt ? ` · 最近同步 ${formatQuotaTime(activePool.myToken.lastSyncedAt)}` : ""}
                </p>

                <div className="detail-actions">
                  <button
                    type="button"
                    className="button small primary"
                    disabled={busy}
                    onClick={() => {
                      if (!activePool.myToken.active || window.confirm("重新生成上传密钥会立即使旧密钥失效。确定生成吗？")) {
                        void handleIssueToken(activePool.id);
                      }
                    }}
                  >
                    {activePool.myToken.active ? "重新生成上传密钥" : "生成上传密钥"}
                  </button>
                  {activePool.myToken.expiresAt && (
                    <button type="button" className="button small danger" disabled={busy} onClick={() => void handleRevokeToken(activePool.id)}>
                      撤销密钥
                    </button>
                  )}
                </div>

                {issuedToken?.poolId === activePool.id && (
                  <div className="field">
                    <label htmlFor="shared-quota-token">一次性显示密钥，请粘贴到 Antigravity「费用对账」插件或命令行客户端中</label>
                    <input
                      id="shared-quota-token"
                      readOnly
                      autoComplete="off"
                      spellCheck={false}
                      value={issuedToken.token}
                      onFocus={(event) => event.target.select()}
                    />
                    <div className="detail-actions">
                      <button type="button" className="button small" onClick={() => void copyText(issuedToken.token, "上传密钥已复制。")}>
                        复制密钥
                      </button>
                      <button type="button" className="button small" onClick={() => setIssuedToken(null)}>
                        隐藏
                      </button>
                    </div>
                  </div>
                )}

                {activePool.myToken.devices.length > 0 && (
                  <div>
                    <p className="secondary-text" style={{ marginBottom: 4 }}>已上报设备（点击可复制设备标识，从旧客户端迁移时保持同标识避免 8 天重算）：</p>
                    <div className={styles.pillRow}>
                      {activePool.myToken.devices.map((dev) => (
                        <button
                          type="button"
                          className="tag"
                          key={dev.deviceId}
                          style={{ cursor: "pointer" }}
                          title={`点击复制设备标识 ${dev.deviceId}`}
                          onClick={() => void copyText(dev.deviceId, `已复制设备标识 ${dev.deviceId}`)}
                        >
                          {dev.deviceId} · {fmtRelativeSync(dev.lastUpdatedAt, nowMs)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className={styles.setupBox}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <h3 style={{ display: "inline-flex", alignItems: "center", gap: 6, margin: 0 }}>
                    <Sparkles size={15} aria-hidden="true" style={{ color: "var(--cyan)" }} />
                    2. 安装 agy-cost 插件（推荐 · 零黑框 · 界面填密钥）
                  </h3>
                  <span className="tag cyan">免开 PowerShell</span>
                </div>

                <div className={styles.pluginCard}>
                  <ol className={styles.pluginSteps}>
                    <li>
                      下载插件包并解压：Windows 双击 <code>install-win.bat</code>（自动兜底 Antigravity 内置 Node，免装 Node.js，部署到固定目录后可删除压缩包）；Linux / macOS 运行 <code>./install.sh</code>。
                    </li>
                    <li>
                      打开或重启 Antigravity，在左侧栏点击 <strong>「费用对账」</strong>（或右侧面板点 <code>+ → 费用对账</code>）。
                    </li>
                    <li>
                      在顶部 <strong>「同步到爱之家」</strong> 卡片中核对并确认目标站点地址{validOrigin ? <>（当前站点：<code>{validOrigin}</code> <button type="button" className="button small" style={{ padding: "1px 8px", marginLeft: 4 }} onClick={() => void copyText(validOrigin, "当前站点地址已复制。")}>复制地址</button>；默认填好 <code>https://ai.ximulong.cn</code>，自托管部署请先替换）</> : "（默认填好 https://ai.ximulong.cn，自托管部署请先替换为当前站点地址）"}，粘贴左侧生成的 <code>aiw_sq_...</code> 密钥并勾选站点确认，点击「验证并开启每 5 分钟自动同步」即可。
                    </li>
                  </ol>
                  <div className="detail-actions">
                    <a className="button small primary" href={`${ENDPOINT}/download?package=agy-cost`}>
                      <Download size={14} aria-hidden="true" /> 下载 agy-cost 插件包 (.zip)
                    </a>
                    <a className="button small" href="https://github.com/glong888/agy-cost" target="_blank" rel="noopener noreferrer">
                      <ExternalLink size={14} aria-hidden="true" /> GitHub 仓库（支持 --update）
                    </a>
                  </div>
                  <p className="secondary-text" style={{ margin: 0, fontSize: 12.5 }}>
                    上报统计范围建议保持默认「桌面端 + CLI」，并确认 CLI 登录的是同一套餐账号（选择「仅桌面端」时会改读 PowerTools 快照）。Windows 用 DPAPI 保存上传密钥；迁移时会沿用同站设备标识，确认额度生效后再清理旧任务。关闭 Antigravity 后仍需上报时，可运行 <code>agy-cost --install-schedule</code>。
                  </p>
                </div>

                <details className={styles.legacyDetails}>
                  <summary>备用：纯命令行同步包（agy-quota-sync，适合无桌面插件环境或已配对老成员）</summary>
                  <div style={{ display: "grid", gap: 10 }}>
                    <div className="detail-actions">
                      <a className="button small" href={`${ENDPOINT}/download`}>
                        <Download size={14} aria-hidden="true" /> 下载纯命令行同步包 (.zip)
                      </a>
                    </div>
                    <div className="field">
                      <label htmlFor="shared-quota-url">客户端访问的爱之家站点地址（填 HTTPS 域名或本机 SSH 隧道）</label>
                      <input
                        id="shared-quota-url"
                        type="url"
                        spellCheck={false}
                        value={setupUrl}
                        onChange={(event) => setSetupAddress(event.target.value)}
                        placeholder="http://127.0.0.1:13100 或 https://aiw.example.com"
                      />
                    </div>
                    {!validOrigin && <p className="secondary-text">请输入 HTTPS 根地址或本机 127.0.0.1 / localhost 隧道地址。</p>}

                    {validOrigin && (
                      <>
                        <div className="field">
                          <label htmlFor="win-setup-cmd">Windows（解压后在目录内运行：自动安装到本机固定目录、免密钥原地升级并注册每 5 分钟无窗后台任务）</label>
                          <textarea id="win-setup-cmd" className="connector-command" rows={2} readOnly value={windowsSetupCmd} onFocus={(e) => e.currentTarget.select()} />
                          <div className="detail-actions">
                            <button type="button" className="button small" onClick={() => void copyText(windowsSetupCmd, "Windows 配对命令已复制。")}>
                              复制 Windows 命令
                            </button>
                          </div>
                        </div>

                        <div className="field">
                          <label htmlFor="unix-setup-cmd">Linux / macOS（配对后可运行 <code>./sync.sh install-timer</code> 注册 systemd 定时任务）</label>
                          <textarea id="unix-setup-cmd" className="connector-command" rows={2} readOnly value={unixSetupCmd} onFocus={(e) => e.currentTarget.select()} />
                          <div className="detail-actions">
                            <button type="button" className="button small" onClick={() => void copyText(unixSetupCmd, "Linux/macOS 配对命令已复制。")}>
                              复制终端命令
                            </button>
                          </div>
                        </div>
                      </>
                    )}

                    <details className="connector-tunnel">
                      <summary>备案前通过 SSH 隧道连接 / 备案后无缝切公网域名</summary>
                      <p className="secondary-text" style={{ marginTop: 6 }}>
                        断网或隧道未开时，定时同步会静默跳过；连通后自动补传最近 8 天的 15 分钟桶并回算比例。后续域名备案完成后，只需执行 <code>set-url https://你的域名</code> 即可切换，无需重配密钥。
                      </p>
                      <div className="field" style={{ marginTop: 8 }}>
                        <label htmlFor="sq-ssh-target">SSH 登录目标（如 ubuntu@your-server）</label>
                        <input
                          id="sq-ssh-target"
                          value={sshTarget}
                          onChange={(event) => setSshTarget(event.target.value)}
                          placeholder="ubuntu@server.example.com"
                          autoComplete="off"
                        />
                      </div>
                      {windowsTunnelCmd && (
                        <div className="detail-actions" style={{ marginTop: 8 }}>
                          <button
                            type="button"
                            className="button small"
                            onClick={() => {
                              setSetupAddress("http://127.0.0.1:13100");
                              void copyText(windowsTunnelCmd, "Windows SSH 隧道命令已复制，地址已设为 http://127.0.0.1:13100。");
                            }}
                          >
                            复制 Windows 隧道命令
                          </button>
                        </div>
                      )}
                    </details>
                  </div>
                </details>
              </div>
            </div>

            <div className={styles.cliGuideBox} aria-labelledby="desktop-cli-guide-heading">
              <div className={styles.cliGuideHead}>
                <h3 id="desktop-cli-guide-heading">只用 Antigravity 桌面端，要不要安装 agy CLI？</h3>
                <p>
                  Antigravity 桌面端不会将剩余额度百分比写入本地磁盘，<code>agy-cost</code> 始终可自动统计 Token 与等效花费；是否需要装 CLI 取决于「5 小时 / 周剩余 %」的同步方式（目前大多数成员为个人独享，推荐一并下载 CLI）：
                </p>
              </div>
              <div className={styles.cliGuideGrid}>
                <div className={`${styles.cliGuideItem} ${styles.cliGuideItemRecommended}`}>
                  <div className={styles.cliGuideItemHead}>
                    <strong>1. 个人独享 · 自动同步剩余 %（推荐）</strong>
                    <span className="tag cyan">推荐装 CLI</span>
                  </div>
                  <p>
                    下载并安装一次 <strong>agy CLI（1.5.22+）</strong> 并登录同一套餐账号即可，<strong>平时照常只用桌面端干活，无需改用终端</strong>。插件内保持默认「桌面端 + CLI」，后台会自动调 <code>agy usage --json</code> 同步官方剩余 %，无需安装 PowerTools。
                  </p>
                </div>
                <div className={styles.cliGuideItem}>
                  <div className={styles.cliGuideItemHead}>
                    <strong>2. 多人共享同一个套餐池</strong>
                    <span className="tag">免装 CLI</span>
                  </div>
                  <p>
                    只要池内<strong>任意 1 位成员</strong>的电脑能上报官方剩余 %，全池进度条即自动同步；其他只用桌面端的成员只需安装 <code>agy-cost</code> 上报自己的 Token 和费用，无需装 CLI 或 PowerTools。
                  </p>
                </div>
                <div className={styles.cliGuideItem}>
                  <div className={styles.cliGuideItemHead}>
                    <strong>3. 个人独享 · 接受手动校准</strong>
                    <span className="tag">免装 CLI</span>
                  </div>
                  <p>
                    只装 <code>agy-cost</code> 照常自动统计本机 Token、请求数与等效花费；5 小时 / 周剩余 % 在上方卡片右上角点<strong>「校准」</strong>手动填入即可。
                  </p>
                </div>
                <div className={styles.cliGuideItem}>
                  <div className={styles.cliGuideItemHead}>
                    <strong>4. 个人独享 · 不装 CLI 但要自动同步</strong>
                    <span className="tag">需 PowerTools</span>
                  </div>
                  <p>
                    不想装 CLI 又希望纯桌面端自动同步剩余 %，可安装 <code>agy-powertools</code> 并在插件中选择「仅桌面端」，<code>agy-cost</code> 会读取 PowerTools 落盘的额度快照。
                  </p>
                </div>
              </div>

              <div className={styles.cliInstallBox}>
                <div className={styles.cliInstallHead}>
                  <strong>安装 agy CLI 命令（Windows / Linux / macOS）</strong>
                  <a
                    className="button small"
                    href="https://antigravity.google/docs/getting-started"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink size={13} aria-hidden="true" /> 官方安装文档
                  </a>
                </div>
                <div className={styles.cliInstallGrid}>
                  <div className={styles.cliCmdCard}>
                    <div className={styles.cliCmdHead}>
                      <span>Windows（PowerShell，推荐）</span>
                      <button
                        type="button"
                        className="button small"
                        onClick={() => void copyText(AGY_CLI_WIN_PS_CMD, "Windows PowerShell 安装命令已复制。")}
                      >
                        复制 PowerShell 命令
                      </button>
                    </div>
                    <pre className={styles.cliCmdCode}>{AGY_CLI_WIN_PS_CMD}</pre>
                    <p className={styles.cliCmdHint}>
                      默认安装到 <code>%LOCALAPPDATA%\agy\bin</code>。若使用 CMD 可执行：
                      {" "}
                      <code>{AGY_CLI_WIN_CMD_CMD}</code>
                      {" "}
                      <button
                        type="button"
                        className="button small"
                        style={{ padding: "1px 7px", marginLeft: 4 }}
                        onClick={() => void copyText(AGY_CLI_WIN_CMD_CMD, "Windows CMD 安装命令已复制。")}
                      >
                        复制 CMD
                      </button>
                    </p>
                  </div>
                  <div className={styles.cliCmdCard}>
                    <div className={styles.cliCmdHead}>
                      <span>Linux / macOS（终端）</span>
                      <button
                        type="button"
                        className="button small"
                        onClick={() => void copyText(AGY_CLI_UNIX_CMD, "Linux / macOS 安装命令已复制。")}
                      >
                        复制 Linux / macOS 命令
                      </button>
                    </div>
                    <pre className={styles.cliCmdCode}>{AGY_CLI_UNIX_CMD}</pre>
                    <p className={styles.cliCmdHint}>
                      默认安装到 <code>~/.local/bin/agy</code>，安装完成后重开终端使 PATH 生效。
                    </p>
                  </div>
                </div>
                <div className={styles.cliPostSteps}>
                  <span>
                    <strong>安装后（新开终端执行一次）：</strong>
                    运行 <code>agy login</code> 登录与桌面端同一套餐账号，再运行 <code>agy usage</code> 确认能看到剩余额度即可关闭终端（之后平时照常只用桌面端，无需再用 CLI；后续升级运行 <code>agy update</code>）。
                  </span>
                  <button
                    type="button"
                    className="button small"
                    onClick={() => void copyText("agy login", "已复制 agy login")}
                  >
                    复制 agy login
                  </button>
                  <button
                    type="button"
                    className="button small"
                    onClick={() => void copyText("agy usage", "已复制 agy usage")}
                  >
                    复制 agy usage
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {createOpen && (
        <Modal title={createMode === "solo" ? "新建个人 Gemini 额度" : "新建多人共享额度池"} onClose={() => setCreateOpen(false)}>
          <form className="form" onSubmit={(e) => void handleCreatePool(e)}>
            <div className="ledger-controls" role="group" aria-label="额度池使用模式">
              <button
                type="button"
                aria-pressed={createMode === "solo"}
                onClick={() => switchCreateMode("solo")}
              >
                <User size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
                个人独享（无需家庭共享）
              </button>
              <button
                type="button"
                aria-pressed={createMode === "shared"}
                onClick={() => switchCreateMode("shared")}
              >
                <Users size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
                多人共享（合租分摊）
              </button>
            </div>

            <p className="secondary-text" style={{ margin: 0 }}>
              {createMode === "solo"
                ? "5 小时与周剩余额度仅本人可见。请求数与 Tokens 计入团队排行，等效花费可在个人设置中隐藏。以后可直接添加成员共享额度池。"
                : "勾选的成员会直接加入，无需接受邀请。所有成员可查看池内额度和用量分摊，可自行退出。"}
            </p>

            <div className="field">
              <label htmlFor="pool-name">{createMode === "solo" ? "额度名称" : "共享池名称"}</label>
              <input
                id="pool-name"
                required
                maxLength={48}
                value={newPoolName}
                onChange={(e) => setNewPoolName(e.target.value)}
                placeholder={createMode === "solo" ? "例如：我的 Gemini 额度" : "例如：Gemini 共享套餐"}
              />
            </div>
            <div className="field">
              <label htmlFor="pool-rate">参考汇率（USD → CNY）</label>
              <input
                id="pool-rate"
                type="number"
                step="0.01"
                min="3"
                max="15"
                value={newPoolRate}
                onChange={(e) => setNewPoolRate(e.target.value)}
              />
            </div>
            {createMode === "shared" && (
              <div className="field">
                <div className={styles.memberPickerHead}>
                  <span className={styles.memberPickerLabel} id="pool-members-label">
                    选择共同使用的工作台成员（创建后仍可随时增删）
                  </span>
                  {newPoolMembers.length > 0 && (
                    <span className={styles.memberPickerCount}>已选 {newPoolMembers.length} 人</span>
                  )}
                </div>
                {otherWorkspaceUsers.length === 0 ? (
                  <p className="secondary-text">当前工作台只有你一位用户。后续站长在「管理后台」开通成员账号后，点「管理成员」加入即可。</p>
                ) : (
                  <div className={styles.memberPicker} role="group" aria-labelledby="pool-members-label">
                    {otherWorkspaceUsers.map((user) => {
                      const checked = newPoolMembers.includes(user.id);
                      return (
                        <label
                          className={`${styles.memberOption} ${checked ? styles.memberOptionChecked : ""}`}
                          key={user.id}
                          title={user.label}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setNewPoolMembers((prev) =>
                                e.target.checked ? [...prev, user.id] : prev.filter((id) => id !== user.id),
                              );
                            }}
                          />
                          <span className={styles.memberOptionName}>{user.label}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            <div className="form-actions">
              <button type="button" className="button" onClick={() => setCreateOpen(false)}>取消</button>
              <button type="submit" className="button primary" disabled={busy || !newPoolName.trim()}>
                {createMode === "solo" ? "创建个人 Gemini 额度" : "创建共享池"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {membersOpen && activePool && (
        <Modal title={`管理成员 · ${activePool.name}`} onClose={() => setMembersOpen(false)}>
          <div className="form">
            <ul className={styles.memberManageList} role="list">
              {activePool.members.map((member) => (
                <li key={member.userId}>
                  <div>
                    <strong>{member.label}{member.userId === state.data.currentUserId ? "（你）" : ""}</strong>
                    <span className="secondary-text"> · {member.role === "owner" ? "管理员" : "成员"}</span>
                  </div>
                  {member.role !== "owner" && (
                    <button
                      type="button"
                      className="button small danger"
                      disabled={busy}
                      onClick={() => void handleRemoveMember(member.userId, member.label)}
                    >
                      移出
                    </button>
                  )}
                </li>
              ))}
            </ul>

            {addableMembers.length > 0 ? (
              <form className="form-row" style={{ alignItems: "end" }} onSubmit={(e) => void handleAddMember(e)}>
                <p className="secondary-text">添加后立即生效，无需对方确认。新成员可查看池内额度和用量分摊，可自行退出。</p>
                <div className="field">
                  <label htmlFor="add-member-select">添加工作台成员</label>
                  <select
                    id="add-member-select"
                    value={addMemberUserId}
                    onChange={(e) => setAddMemberUserId(e.target.value)}
                  >
                    <option value="">请选择成员…</option>
                    {addableMembers.map((u) => (
                      <option key={u.id} value={u.id}>{u.label}</option>
                    ))}
                  </select>
                </div>
                <button type="submit" className="button primary" disabled={busy || !addMemberUserId}>直接添加成员</button>
              </form>
            ) : (
              <p className="secondary-text">所有工作台用户都已加入该额度池。如需新增成员，可由站长在「管理后台」生成邀请链接或新建账号。</p>
            )}

            <div className="form-actions">
              <button type="button" className="button" onClick={() => setMembersOpen(false)}>完成</button>
            </div>
          </div>
        </Modal>
      )}

      {manualTarget && (
        <Modal
          title={`校准总池额度 · ${modelPoolLabels[manualTarget.modelPool]} · ${windowKindLabels[manualTarget.windowKind]}`}
          onClose={() => setManualTarget(null)}
        >
          <form className="form" onSubmit={(e) => void handleManualQuota(e)}>
            <p className="secondary-text">
              <SlidersHorizontal size={14} style={{ verticalAlign: "-2px", marginRight: 4 }} aria-hidden="true" />
              当 CLI 状态栏或桌面端尚未推送总池百分比时，可手动填入当前官方页面看到的剩余百分比和重置时间。
            </p>
            <div className="form-row">
              <div className="field">
                <label htmlFor="manual-rem">当前剩余百分比（0–100%）</label>
                <input
                  id="manual-rem"
                  type="number"
                  step="0.1"
                  min="0"
                  max="100"
                  required
                  value={manualRemaining}
                  onChange={(e) => setManualRemaining(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="manual-reset">下次重置时间（北京时间）</label>
                <input
                  id="manual-reset"
                  type="datetime-local"
                  required
                  value={manualResetLocal}
                  onChange={(e) => setManualResetLocal(e.target.value)}
                />
              </div>
            </div>
            {(manualError || message) && <p role="alert" className="notice">{manualError || message}</p>}
            <div className="form-actions">
              <button type="button" className="button" onClick={() => setManualTarget(null)}>取消</button>
              <button type="submit" className="button primary" disabled={busy}>保存并重算</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

export default function SharedQuotaPage() {
  return (
    <Suspense fallback={<p className="empty" role="status">正在读取 Gemini 额度…</p>}>
      <SharedQuotaPageInner />
    </Suspense>
  );
}
