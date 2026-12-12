"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowUpRight, ChevronDown, Compass, LoaderCircle, Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { ClientPage, apiRequest, useApi } from "@/components/ClientPage";
import { CodexQuota } from "@/components/CodexQuota";
import { ConnectGuideModal } from "@/components/ConnectGuideModal";
import { DshSnapshot } from "@/components/DshSnapshot";
import { PiSnapshot } from "@/components/PiSnapshot";
import { WorkbuddySnapshot } from "@/components/WorkbuddySnapshot";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { Modal } from "@/components/Modal";
import { ResourceCard } from "@/components/ResourceCard";
import { SharedQuotaCard } from "@/components/SharedQuotaCard";
import { Sub2ApiDetails } from "@/components/Sub2ApiUsage";
import { UsageTrend } from "@/components/UsageTrend";
import { useAccountRefresh } from "@/components/useAccountRefresh";
import { ADAPTER_CONNECT_GUIDES, capabilityDisplayLabel } from "@/lib/connect-guides";
import type { QuotaReport } from "@/lib/codex-connector";
import type { DshReport } from "@/lib/dsh-connector";
import type { PiReport } from "@/lib/pi-connector";
import type { WorkbuddyReport } from "@/lib/workbuddy-connector";
import type { HomeSharedQuotaSummary } from "@/lib/shared-quota";
import type { Account } from "@/lib/types";
import discoverStyles from "@/app/(workbench)/discover/discover.module.css";

interface AccountResponse { accounts: Account[]; sharedQuotas?: HomeSharedQuotaSummary[]; personalCodex?: { report: QuotaReport | null } | null; personalWorkbuddy?: { report: WorkbuddyReport } | null; personalDsh?: { report: DshReport | null } | null; personalPi?: { report: PiReport | null } | null; }

const initialAccount = { name: "", kind: "relay" as Account["kind"], adapter: "newapi" as Account["adapter"], baseUrl: "", currency: "USD", siteTimezone: "Asia/Shanghai", credential: "", credentialKind: "account_token" as "account_token" | "model_key" };

function capabilityLabel(key: string, adapter: Account["adapter"]): string {
  return capabilityDisplayLabel(key, adapter);
}

function AiPageInner() {
  const searchParams = useSearchParams();
  const accounts = useApi<AccountResponse>("/api/accounts", { accounts: [], sharedQuotas: [], personalCodex: null }, 60_000);
  const now = new Date().getTime();
  const [accountForm, setAccountForm] = useState(initialAccount);
  const [guideOpen, setGuideOpen] = useState(searchParams.get("guide") === "1");
  const [modal, setModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<number | null>(null);
  const [editingOrigin, setEditingOrigin] = useState<{ adapter: Account["adapter"]; baseUrl: string; hasCredential: boolean } | null>(null);
  const [manualAccount, setManualAccount] = useState<Account | null>(null);
  const [manualForm, setManualForm] = useState({ consumedQuota: "", balanceQuota: "", remainingQuota: "" });
  const [message, setMessage] = useState("");
  const [formError, setFormError] = useState("");
  const [draftProbeOk, setDraftProbeOk] = useState("");
  const [draftProbing, setDraftProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const { refreshAccount, refreshing } = useAccountRefresh(accounts.refresh, setMessage);

  const probeDraftInModal = async () => {
    if (draftProbing || saving) return;
    setDraftProbing(true);
    setFormError("");
    setDraftProbeOk("");
    try {
      const needsSiteUrl = accountForm.adapter === "sub2api" || accountForm.adapter === "newapi" || accountForm.adapter === "oneapi";
      const result = await apiRequest<{ capabilities: Record<string, boolean> }>("/api/accounts/probe-draft", {
        method: "POST",
        body: JSON.stringify({
          name: accountForm.name.trim() || "连接测试",
          kind: "relay",
          adapter: accountForm.adapter,
          baseUrl: needsSiteUrl ? (accountForm.baseUrl || null) : null,
          currency: accountForm.currency,
          siteTimezone: accountForm.siteTimezone,
          credential: accountForm.credential.trim(),
          credentialKind: accountForm.adapter === "sub2api" || accountForm.adapter === "deepseek" ? "model_key" : accountForm.credentialKind,
        }),
      });
      const labels = Object.entries(result.capabilities)
        .filter(([, ok]) => ok)
        .map(([k]) => capabilityLabel(k, accountForm.adapter));
      setDraftProbeOk(`连接测试通过：${labels.join("、") || "账户认证成功"}`);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "连接测试失败");
    } finally {
      setDraftProbing(false);
    }
  };

  const probeAccount = async (account: Account) => {
    if (account.adapter === "manual") { setMessage("手动账户不需要连接测试"); return; }
    try {
      const result = await apiRequest<{ capabilities: Record<string, boolean> }>(`/api/accounts/${account.id}/probe`, { method: "POST" });
      await accounts.refresh();
      setMessage(Object.entries(result.capabilities).filter(([, supported]) => supported).map(([key]) => capabilityLabel(key, account.adapter)).join("、") || "站点未返回可用能力");
    } catch (error) { setMessage(error instanceof Error ? error.message : "连接测试失败"); }
  };
  const saveManualUsage = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!manualAccount || saving) return;
    setSaving(true); setFormError("");
    const toValue = (value: string) => value.trim() ? Math.round(Number(value)) : null;
    try {
      await apiRequest(`/api/accounts/${manualAccount.id}/manual-usage`, { method: "POST", body: JSON.stringify({ consumedQuota: toValue(manualForm.consumedQuota), balanceQuota: toValue(manualForm.balanceQuota), remainingQuota: toValue(manualForm.remainingQuota) }) });
      setManualAccount(null);
      await accounts.refresh();
      setMessage("手动额度已更新");
    } catch (error) { setFormError(error instanceof Error ? error.message : "保存失败"); }
    finally { setSaving(false); }
  };
  const editAccount = (account: Account) => {
    setFormError("");
    setEditingAccount(account.id);
    setEditingOrigin({ adapter: account.adapter, baseUrl: account.baseUrl || "", hasCredential: Boolean(account.credentialHint) });
    setAccountForm({ name: account.name, kind: account.kind, adapter: account.adapter, baseUrl: account.baseUrl || "", currency: account.currency, siteTimezone: account.siteTimezone, credential: "", credentialKind: account.credentialKind || "account_token" });
    setModal(true);
  };
  const removeAccount = async (account: Account) => {
    if (!window.confirm(`归档“${account.name}”？历史数据会保留。`)) return;
    try { await apiRequest(`/api/accounts/${account.id}`, { method: "DELETE" }); await accounts.refresh(); setMessage("账户已归档"); } catch (error) { setMessage(error instanceof Error ? error.message : "归档失败"); }
  };
  const createAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setFormError("");
    try {
      const needsSiteUrl = accountForm.adapter === "sub2api" || accountForm.adapter === "newapi" || accountForm.adapter === "oneapi";
      const body = accountForm.adapter === "codex"
        ? { name: accountForm.name, kind: "relay", adapter: "codex" }
        : accountForm.adapter === "manual"
          ? { name: accountForm.name, kind: "relay", adapter: "manual", baseUrl: null, currency: accountForm.currency, siteTimezone: accountForm.siteTimezone }
          : { ...accountForm, kind: "relay", baseUrl: needsSiteUrl ? (accountForm.baseUrl || null) : null, credential: accountForm.credential || undefined };
      if (editingAccount) await apiRequest(`/api/accounts/${editingAccount}`, { method: "PATCH", body: JSON.stringify(body) });
      else await apiRequest("/api/accounts", { method: "POST", body: JSON.stringify(body) });
      setAccountForm(initialAccount); setEditingAccount(null); setEditingOrigin(null); setModal(false); await accounts.refresh(); setMessage(editingAccount ? "账户已更新" : "AI 账户已添加");
    } catch (error) { setFormError(error instanceof Error ? error.message : "保存失败"); }
    finally { setSaving(false); }
  };

  const isSub2Api = accountForm.adapter === "sub2api";
  const isCodex = accountForm.adapter === "codex";
  const isManual = accountForm.adapter === "manual";
  const isPlan = accountForm.adapter === "glmcoding" || accountForm.adapter === "opencodego";
  const needsBaseUrl = isSub2Api || accountForm.adapter === "newapi" || accountForm.adapter === "oneapi";
  const normalizedBaseUrl = !needsBaseUrl
    ? ""
    : isSub2Api
      ? accountForm.baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "")
      : accountForm.baseUrl.trim().replace(/\/+$/, "");
  const targetChanged = Boolean(editingOrigin && (accountForm.adapter !== editingOrigin.adapter || normalizedBaseUrl !== editingOrigin.baseUrl));
  const credentialRequired = !isCodex && !isManual && (!editingAccount || targetChanged || !editingOrigin?.hasCredential);
  const addAccount = () => { setFormError(""); setDraftProbeOk(""); setEditingAccount(null); setEditingOrigin(null); setAccountForm(initialAccount); setModal(true); };
  const activeAdapterGuide =
    accountForm.adapter === "sub2api" ||
    accountForm.adapter === "newapi" ||
    accountForm.adapter === "oneapi" ||
    accountForm.adapter === "glmcoding" ||
    accountForm.adapter === "opencodego" ||
    accountForm.adapter === "deepseek"
      ? ADAPTER_CONNECT_GUIDES[accountForm.adapter]
      : null;
  return <ClientPage>
    <WorkspaceHeader area="ai">
      <button className="icon-button" onClick={() => void accounts.refresh()} aria-label="刷新列表" title="刷新列表"><RefreshCw size={16} /></button>
      <button className="button" onClick={addAccount}><Plus size={15} />高级添加</button>
      <button className="button primary" onClick={() => setGuideOpen(true)}><Compass size={15} />接入指引</button>
    </WorkspaceHeader>
    {accounts.error && <div className="notice page-error" role="alert">{accounts.error} <button className="button small" onClick={() => void accounts.refresh()}>重新读取</button></div>}
    <div className="page-grid"><section aria-label="中转站与套餐账户">
      {accounts.data.accounts.length || accounts.data.sharedQuotas?.length || accounts.data.personalCodex?.report || accounts.data.personalWorkbuddy?.report || accounts.data.personalDsh?.report || accounts.data.personalPi?.report ? <div className="resource-grid">
        {accounts.data.personalCodex?.report && (
          <article className="resource-card" aria-label="个人 Codex 额度">
            <div className="resource-top">
              <div>
                <h3 className="resource-name">个人 Codex 额度</h3>
                <div className="resource-sub">ChatGPT · 本机定时同步</div>
              </div>
              <Link className="text-link" href="/ai/codex-connector">同步设置 <ArrowUpRight size={14} /></Link>
            </div>
            <CodexQuota report={accounts.data.personalCodex.report} now={now} showWeeklyReset barStyle />
          </article>
        )}
        {accounts.data.personalWorkbuddy?.report && (
          <article className="resource-card" aria-label="个人 WorkBuddy 用量">
            <div className="resource-top">
              <h3 className="resource-name">个人 WorkBuddy 用量</h3>
              <Link className="text-link" href="/ai/workbuddy-connector">同步设置 <ArrowUpRight size={14} /></Link>
            </div>
            <WorkbuddySnapshot report={accounts.data.personalWorkbuddy.report} now={now} compact />
          </article>
        )}
        {accounts.data.personalDsh?.report && (
          <article className="resource-card" aria-label="个人 DeepSeek Harness 用量">
            <div className="resource-top">
              <div>
                <h3 className="resource-name">个人 DeepSeek Harness 用量</h3>
                <div className="resource-sub">DeepSeek 官方 · 本机定时同步</div>
              </div>
              <Link className="text-link" href="/ai/dsh-connector">同步设置 <ArrowUpRight size={14} /></Link>
            </div>
            <DshSnapshot report={accounts.data.personalDsh.report} now={now} compact />
          </article>
        )}
        {accounts.data.personalPi?.report && (
          <article className="resource-card" aria-label="个人 Pi Agent 用量">
            <div className="resource-top">
              <div>
                <h3 className="resource-name">个人 Pi Agent 用量</h3>
                <div className="resource-sub">pi / PI-Desktop · 本机定时同步</div>
              </div>
              <Link className="text-link" href="/ai/pi-connector">同步设置 <ArrowUpRight size={14} /></Link>
            </div>
            <PiSnapshot report={accounts.data.personalPi.report} now={now} compact />
          </article>
        )}
        {(accounts.data.sharedQuotas ?? []).map((pool) => <SharedQuotaCard key={`shared-${pool.poolId}`} pool={pool} weeklyResetNow={now} />)}
        {accounts.data.accounts.map((account) => <ResourceCard key={account.id} account={account} onRefresh={refreshAccount} refreshing={refreshing.has(account.id)} weeklyResetNow={now}>
        {account.adapter === "sub2api" ? <Sub2ApiDetails usage={account.sub2apiUsage} /> : account.adapter !== "glmcoding" && account.adapter !== "codex" && <div className="trend-wrap"><div className="trend-heading">最近 7 日消耗</div><UsageTrend accountId={account.id} quotaPerUnit={account.quotaPerUnit} currency={account.currency} updatedAt={account.usage?.updatedAt} /></div>}
        {account.adapter === "codex" && <>
          <p className="secondary">在运行工作台的服务器上完成设备授权。将命令里的 <code>用户名</code> 换成你的工作台登录名。</p>
          <div className="notice"><code>npm run codex -- login 用户名 {account.id}</code></div>
          <div className="detail-meta">
            <a className="text-link" href="https://chatgpt.com/codex/settings/usage" target="_blank" rel="noreferrer">Codex 官方用量</a>
            <a className="text-link" href="https://chatgpt.com/Billing" target="_blank" rel="noreferrer">ChatGPT 账单与钱包</a>
            <a className="text-link" href="https://platform.openai.com/settings/organization/billing/overview" target="_blank" rel="noreferrer">OpenAI API 账单</a>
          </div>
        </>}
        {(account.credentialHint || account.lastOkAt || Object.keys(account.capabilities).length > 0) && <div className="detail-meta">
          {account.credentialHint && <span>{account.credentialKind === "model_key" ? "模型 Key" : "账户凭据"} · ****{account.credentialHint}</span>}
          {account.lastOkAt && <span>验证于 {new Date(account.lastOkAt).toLocaleDateString("zh-CN")}</span>}
          {Object.values(account.capabilities).some(Boolean) && (account.adapter !== "glmcoding" || account.glmCodingUsage?.snapshot) && <span>支持：{Object.entries(account.capabilities).filter(([, supported]) => supported).map(([key]) => capabilityLabel(key, account.adapter)).join("、")}</span>}
        </div>}
          <div className="detail-actions">
            {account.adapter === "sub2api" && <Link className="button small" href={`/ai/usage?account=${account.id}`}>查看此账户用量</Link>}
            {account.adapter !== "manual" && account.adapter !== "codex" && <button className="button small" onClick={() => void probeAccount(account)}><ShieldCheck size={13} />测试连接</button>}
            {account.adapter !== "sub2api" && account.adapter !== "glmcoding" && account.adapter !== "codex" && <button className="button small" onClick={() => { setFormError(""); setManualAccount(account); setManualForm({ consumedQuota: account.usage?.consumedQuota?.toString() || "", balanceQuota: account.usage?.balanceQuota?.toString() || "", remainingQuota: account.usage?.planRemainingQuota?.toString() || "" }); }} title="手动修正额度">手动额度</button>}
            <button className="button small" onClick={() => editAccount(account)}><Pencil size={13} />编辑</button><button className="button small danger" onClick={() => void removeAccount(account)}><Trash2 size={13} />归档</button>
          </div>
      </ResourceCard>)}</div> : accounts.loading ? <div className="empty empty-line" role="status">正在读取账户…</div> : !accounts.error && (
        <div className={discoverStyles.leadBar} style={{ padding: "22px 24px" }}>
          <div className={discoverStyles.leadCopy}>
            <h2>还没有接入任何 AI 中转站或套餐账户</h2>
            <p>支持 Sub2API、New API / One API 中转站、智谱 GLM Coding Plan、OpenCode Go 自动同步余额，也支持一键登记 ChatGPT / Claude / Cursor 等常规包月订阅。</p>
          </div>
          <div className={discoverStyles.leadActions}>
            <button type="button" className="button primary" onClick={() => setGuideOpen(true)}>
              <Compass size={15} aria-hidden="true" />
              打开 30 秒接入指引
            </button>
            <Link className="button" href="/finance#subscriptions">去管理订阅账单</Link>
          </div>
        </div>
      )}
    </section></div>
    {manualAccount && <Modal title={`手动更新额度 · ${manualAccount.name}`} onClose={() => { if (!saving) setManualAccount(null); }}><form className="form" onSubmit={saveManualUsage}>
      <div className="notice">按站点的原始 quota 单位填写。留空的字段显示为未知。</div>
      <label className="field">今日消耗 quota<input type="number" min="0" step="1" value={manualForm.consumedQuota} onChange={(event) => setManualForm({ ...manualForm, consumedQuota: event.target.value })} /></label>
      <label className="field">当前余额 quota<input type="number" min="0" step="1" value={manualForm.balanceQuota} onChange={(event) => setManualForm({ ...manualForm, balanceQuota: event.target.value })} /></label>
      <label className="field">套餐剩余 quota<input type="number" min="0" step="1" value={manualForm.remainingQuota} onChange={(event) => setManualForm({ ...manualForm, remainingQuota: event.target.value })} /></label>
      {formError && <p className="notice" role="alert">{formError}</p>}
      <div className="form-actions"><button type="button" className="button" disabled={saving} onClick={() => setManualAccount(null)}>取消</button><button className="button primary" disabled={saving}>{saving ? "保存中…" : "保存额度"}</button></div>
    </form></Modal>}
    {modal && <Modal title={editingAccount ? "编辑账户" : "添加账户"} onClose={() => { if (!saving) setModal(false); }}><form className="form" onSubmit={createAccount}>
      <div className="field"><label htmlFor="account-name">显示名称</label><input id="account-name" required value={accountForm.name} onChange={(event) => setAccountForm({ ...accountForm, name: event.target.value })} placeholder="例如：主力中转站" /></div>
      <div className="field"><label htmlFor="account-adapter">适配器</label><select id="account-adapter" value={accountForm.adapter} disabled={Boolean(editingAccount && isCodex)} onChange={(event) => {
        const nextAdapter = event.target.value as Account["adapter"];
        const nextGuide = nextAdapter !== "codex" && nextAdapter !== "manual" ? ADAPTER_CONNECT_GUIDES[nextAdapter] : null;
        setAccountForm({
          ...accountForm,
          adapter: nextAdapter,
          baseUrl: "",
          credential: "",
          ...(nextGuide ? { currency: nextGuide.defaultCurrency } : {}),
        });
        setDraftProbeOk("");
      }}>
        <option value="newapi">New API</option><option value="oneapi">One API</option><option value="sub2api">Sub2API（模型 Key）</option><option value="deepseek">DeepSeek 官方（API Key 余额）</option><option value="opencodego">OpenCode Go</option><option value="glmcoding">GLM Coding Plan</option><option value="codex" disabled={Boolean(editingAccount && !isCodex)}>ChatGPT · Codex</option><option value="manual">手动</option>
      </select></div>
      {activeAdapterGuide && (
        <div className="notice" style={{ display: "grid", gap: 4 }}>
          <strong>{activeAdapterGuide.title} 接入提示</strong>
          <span>{activeAdapterGuide.pitfall}</span>
        </div>
      )}
      {needsBaseUrl && <div className="field"><label htmlFor="account-url">站点地址</label><input id="account-url" type="url" required value={accountForm.baseUrl} onChange={(event) => { setAccountForm({ ...accountForm, baseUrl: event.target.value }); setDraftProbeOk(""); }} placeholder={activeAdapterGuide?.urlPlaceholder || (isSub2Api ? "https://example.com/v1" : "https://example.com")} /></div>}
      {isCodex ? <div className="notice">保存后，在账户的「明细与管理」里查看服务器授权命令；Windows 用户建议直接去「Codex 本机同步」页一键配置。</div> : isManual ? <div className="notice">{editingAccount && editingOrigin?.hasCredential ? "切换为手动账户后，原有访问凭据和站点地址将被清除。" : "手动账户不配置访问凭据，可通过卡片手动录入额度。"}</div> : <div className="field"><label htmlFor="account-key">{activeAdapterGuide?.keyLabel || (isSub2Api ? "模型 API Key" : isPlan ? "API Key" : "账户访问凭据")}</label><input id="account-key" type="password" required={credentialRequired} autoComplete="new-password" value={accountForm.credential} onChange={(event) => { setAccountForm({ ...accountForm, credential: event.target.value }); setDraftProbeOk(""); }} placeholder={editingAccount ? (credentialRequired ? "更改站点或适配器后需重新填写凭据" : "留空保留原凭据") : activeAdapterGuide?.keyPlaceholder} /></div>}
      {!isCodex && !isManual && accountForm.credential.trim().length >= 4 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
          <button type="button" className="button small" disabled={draftProbing || saving} onClick={() => void probeDraftInModal()}>
            {draftProbing ? <LoaderCircle size={13} className="sync-spinner" aria-hidden="true" /> : <ShieldCheck size={13} aria-hidden="true" />}
            {draftProbing ? "测试中…" : "先测试连接"}
          </button>
          {draftProbeOk && <span className="secondary-text" style={{ color: "var(--forest)", fontWeight: 600 }}>{draftProbeOk}</span>}
        </div>
      )}
      {!isSub2Api && !isCodex && <details className="form-options"><summary>高级设置 <ChevronDown size={14} aria-hidden="true" /></summary><div className="form-row">
        <div className="field"><label htmlFor="account-currency">币种</label><input id="account-currency" value={accountForm.currency} onChange={(event) => setAccountForm({ ...accountForm, currency: event.target.value.toUpperCase() })} /></div>
        <div className="field"><label htmlFor="account-timezone">站点时区</label><input id="account-timezone" value={accountForm.siteTimezone} onChange={(event) => setAccountForm({ ...accountForm, siteTimezone: event.target.value })} /></div>
        {!isManual && <div className="field"><label htmlFor="account-credential-type">凭据类型</label><select id="account-credential-type" value={accountForm.credentialKind} onChange={(event) => setAccountForm({ ...accountForm, credentialKind: event.target.value as typeof accountForm.credentialKind })}><option value="account_token">账户访问凭据</option><option value="model_key">模型调用 Key</option></select></div>}
      </div></details>}
      {formError && <p className="notice" role="alert">{formError}</p>}
      <div className="form-actions"><button type="button" className="button" disabled={saving} onClick={() => setModal(false)}>取消</button><button className="button primary" disabled={saving}>{saving ? "保存中…" : "保存账户"}</button></div>
    </form></Modal>}
    {guideOpen && (
      <ConnectGuideModal
        onClose={() => setGuideOpen(false)}
        onSuccess={async (msg) => {
          await accounts.refresh();
          setMessage(msg);
        }}
      />
    )}
    {message && <button className="toast" onClick={() => setMessage("")}>{message}</button>}
  </ClientPage>;
}

export default function AiPage() {
  return (
    <Suspense fallback={<div className="empty empty-line">正在读取账户…</div>}>
      <AiPageInner />
    </Suspense>
  );
}
