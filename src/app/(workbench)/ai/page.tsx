"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChevronDown, Compass, LoaderCircle, Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useAccountProbe } from "@/components/useAccountProbe";
import { useAmountsHidden } from "@/components/HomePrivacy";
import { ClientPage, apiRequest, useApi, useCreateRequest } from "@/components/ClientPage";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import { ConnectGuideModal } from "@/components/ConnectGuideModal";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { Modal } from "@/components/Modal";
import { QuotaForecast } from "@/components/QuotaForecast";
import { ResourceBoard } from "@/components/ResourceBoard";
import { accountPlanForecasts } from "@/components/ResourceCard";
import { Sub2ApiDetails } from "@/components/Sub2ApiUsage";
import { UsageTrend } from "@/components/UsageTrend";
import { useAccountRefresh } from "@/components/useAccountRefresh";
import { ADAPTER_CONNECT_GUIDES, capabilityDisplayLabel } from "@/lib/connect-guides";
import { emptyResources } from "@/lib/resources";
import type { Account } from "@/lib/types";
import discoverStyles from "@/app/(workbench)/discover/discover.module.css";

const initialAccount = { name: "", kind: "relay" as Account["kind"], adapter: "newapi" as Account["adapter"], baseUrl: "", currency: "USD", siteTimezone: "Asia/Shanghai", credential: "", credentialKind: "account_token" as "account_token" | "model_key" };

function capabilityLabel(key: string, adapter: Account["adapter"]): string {
  return capabilityDisplayLabel(key, adapter);
}

function AiPageInner() {
  const searchParams = useSearchParams();
  const accounts = useApi("/api/accounts", emptyResources, 60_000);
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
  const probe = useAccountProbe();
  const hidden = useAmountsHidden();
  const create = useCreateRequest();
  const { confirm, dialog } = useConfirmDialog();
  const [saving, setSaving] = useState(false);
  const { refreshAccount, refreshing } = useAccountRefresh(accounts.refresh, setMessage);

  function probeDraftInModal() {
    setFormError("");
    return probe.run({
      ...accountForm,
      baseUrl: needsBaseUrl ? accountForm.baseUrl || null : null,
      credentialKind: isSub2Api || accountForm.adapter === "deepseek" ? "model_key" : accountForm.credentialKind,
    });
  }

  function closeGuide() {
    setGuideOpen(false);
    const url = new URL(window.location.href);
    if (url.searchParams.has("guide")) {
      url.searchParams.delete("guide");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }

  function closeAccount() {
    if (saving) return;
    probe.clear();
    setModal(false);
  }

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
    if (!await confirm({ title: "归档账户", message: `归档“${account.name}”后将停止同步，保留已有用量和账单。关联的订阅仍会按原规则分摊。`, confirmText: "归档" })) return;
    try { await apiRequest(`/api/accounts/${account.id}`, { method: "DELETE" }); await accounts.refresh(); setMessage("账户已归档"); } catch (error) { setMessage(error instanceof Error ? error.message : "归档失败"); }
  };
  const createAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || probe.busy) return;
    setSaving(true); setFormError("");
    try {
      const needsSiteUrl = accountForm.adapter === "sub2api" || accountForm.adapter === "newapi" || accountForm.adapter === "oneapi";
      const body = accountForm.adapter === "codex"
        ? { name: accountForm.name, kind: "relay", adapter: "codex" }
        : accountForm.adapter === "manual"
          ? { name: accountForm.name, kind: "relay", adapter: "manual", baseUrl: null, currency: accountForm.currency, siteTimezone: accountForm.siteTimezone }
          : { ...accountForm, kind: "relay", baseUrl: needsSiteUrl ? (accountForm.baseUrl || null) : null, credential: accountForm.credential || undefined };
      if (editingAccount) {
        if (targetChanged) {
          const { impact } = await apiRequest<{ impact: { days: number; firstDate: string | null; lastDate: string | null; subscriptions: number } }>(
            `/api/accounts/${editingAccount}?impact=1`,
          );
          const history = impact.days ? `保留 ${impact.firstDate} 至 ${impact.lastDate} 的 ${impact.days} 天记录和历史账单。` : "尚无每日用量记录。";
          const linked = impact.subscriptions ? `${impact.subscriptions} 个关联订阅仍绑定旧账户，如需调整请前往订阅与账单。` : "";
          if (!await confirm({
            title: "更换账户来源",
            message: [
              "将归档原账户、清除旧凭据，并独立登记新账户。",
              history + linked,
              "只想更新密钥？请取消并保留原地址和适配器。",
            ].join("\n\n"),
            confirmText: "归档并新建",
          })) return;
        }
        await apiRequest(`/api/accounts/${editingAccount}`, { method: "PATCH", body: JSON.stringify({ ...body, replaceSource: targetChanged }) });
      } else await create("/api/accounts", body);
      setAccountForm(initialAccount); setEditingAccount(null); setEditingOrigin(null); setModal(false); await accounts.refresh(); setMessage(targetChanged ? "原账户已归档，新账户已添加" : editingAccount ? "账户已更新" : "AI 账户已添加");
    } catch (error) { setFormError(error instanceof Error ? error.message : "保存失败"); }
    finally { setSaving(false); }
  };

  const isSub2Api = accountForm.adapter === "sub2api";
  const isCodex = accountForm.adapter === "codex";
  const isManual = accountForm.adapter === "manual";
  const isPlan = accountForm.adapter === "glmcoding" || accountForm.adapter === "opencodego";
  const needsBaseUrl = isSub2Api || accountForm.adapter === "newapi" || accountForm.adapter === "oneapi";
  const enteredBaseUrl = !needsBaseUrl
    ? ""
    : isSub2Api
      ? accountForm.baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "")
      : accountForm.baseUrl.trim().replace(/\/+$/, "");
  let normalizedBaseUrl = enteredBaseUrl;
  if (enteredBaseUrl) {
    try { normalizedBaseUrl = new URL(enteredBaseUrl).toString().replace(/\/$/, ""); }
    catch { /* Let the form and the server report invalid input. */ }
  }
  const targetChanged = Boolean(editingOrigin && (accountForm.adapter !== editingOrigin.adapter || normalizedBaseUrl !== editingOrigin.baseUrl));
  const credentialRequired = !isCodex && !isManual && (!editingAccount || targetChanged || !editingOrigin?.hasCredential);
  const addAccount = () => { setFormError(""); probe.clear(); setEditingAccount(null); setEditingOrigin(null); setAccountForm(initialAccount); setModal(true); };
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
    <div className="page-grid">
      <ResourceBoard key={accounts.data.workspaceId} data={accounts.data} refresh={accounts.refresh} onRefresh={refreshAccount} refreshing={refreshing} now={now} details={(account) => {
        const planForecasts = accountPlanForecasts(account, now);
        return <>
        {planForecasts.length > 0 && (
          <div className="quota-forecast-stack">
            {planForecasts.map((item) => (
              <QuotaForecast
                key={item.key}
                forecast={item.forecast}
                variant="detail"
                windowLabel={item.windowLabel}
              />
            ))}
          </div>
        )}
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
            {account.adapter !== "sub2api" && account.adapter !== "glmcoding" && account.adapter !== "codex" && <button className="button small" onClick={() => { if (hidden && account.usage) { setMessage("请先点击顶部眼睛显示金额，再修改已有额度。"); return; } setFormError(""); setManualAccount(account); setManualForm({ consumedQuota: account.usage?.consumedQuota?.toString() || "", balanceQuota: account.usage?.balanceQuota?.toString() || "", remainingQuota: account.usage?.planRemainingQuota?.toString() || "" }); }} title="手动修正额度">手动额度</button>}
            <button className="button small" onClick={() => editAccount(account)}><Pencil size={13} />编辑</button><button className="button small danger" onClick={() => void removeAccount(account)}><Trash2 size={13} />归档</button>
          </div>
        </>;
      }}>
      {accounts.loading ? <div className="empty empty-line" role="status">正在读取账户…</div> : !accounts.error && (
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
      </ResourceBoard>
    </div>
    {manualAccount && <Modal title={`手动更新额度 · ${manualAccount.name}`} onClose={() => { if (!saving) setManualAccount(null); }}><form className="form" onSubmit={saveManualUsage}>
      <div className="notice">按站点的原始 quota 单位填写。留空的字段显示为未知。</div>
      <label className="field">今日消耗 quota<input type="number" min="0" step="1" value={manualForm.consumedQuota} onChange={(event) => setManualForm({ ...manualForm, consumedQuota: event.target.value })} /></label>
      <label className="field">当前余额 quota<input type="number" min="0" step="1" value={manualForm.balanceQuota} onChange={(event) => setManualForm({ ...manualForm, balanceQuota: event.target.value })} /></label>
      <label className="field">套餐剩余 quota<input type="number" min="0" step="1" value={manualForm.remainingQuota} onChange={(event) => setManualForm({ ...manualForm, remainingQuota: event.target.value })} /></label>
      {formError && <p className="notice" role="alert">{formError}</p>}
      <div className="form-actions"><button type="button" className="button" disabled={saving} onClick={() => setManualAccount(null)}>取消</button><button className="button primary" disabled={saving}>{saving ? "保存中…" : "保存额度"}</button></div>
    </form></Modal>}
    {modal && <Modal title={editingAccount ? "编辑账户" : "添加账户"} onClose={closeAccount}><form className="form" onChangeCapture={probe.clear} onSubmit={createAccount}>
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
        probe.clear();
      }}>
        <option value="newapi">New API</option><option value="oneapi">One API</option><option value="sub2api">Sub2API（模型 Key）</option><option value="deepseek">DeepSeek 官方（API Key 余额）</option><option value="opencodego">OpenCode Go</option><option value="glmcoding">GLM Coding Plan</option><option value="codex" disabled={Boolean(editingAccount && !isCodex)}>ChatGPT · Codex</option><option value="manual">手动</option>
      </select></div>
      {activeAdapterGuide && (
        <div className="notice" style={{ display: "grid", gap: 4 }}>
          <strong>{activeAdapterGuide.title} 接入提示</strong>
          <span>{activeAdapterGuide.pitfall}</span>
        </div>
      )}
      {needsBaseUrl && <div className="field"><label htmlFor="account-url">站点地址</label><input id="account-url" type="url" required value={accountForm.baseUrl} onChange={(event) => { setAccountForm({ ...accountForm, baseUrl: event.target.value }); }} placeholder={activeAdapterGuide?.urlPlaceholder || (isSub2Api ? "https://example.com/v1" : "https://example.com")} /></div>}
      {isCodex ? <div className="notice">本机使用 Codex 时，直接前往 <Link className="text-link" href="/ai/codex-connector">Codex 额度</Link> 配置 Linux 或 Windows 同步。仅服务器授权需要保存此账户。</div> : isManual ? <div className="notice">{editingAccount && editingOrigin?.hasCredential ? "切换后将归档旧账户并清除旧凭据，新建的手动账户无需凭据。" : "手动账户不配置访问凭据，可通过卡片手动录入额度。"}</div> : <div className="field"><label htmlFor="account-key">{activeAdapterGuide?.keyLabel || (isSub2Api ? "模型 API Key" : isPlan ? "API Key" : "账户访问凭据")}</label><input id="account-key" type="password" required={credentialRequired} autoComplete="new-password" value={accountForm.credential} onChange={(event) => { setAccountForm({ ...accountForm, credential: event.target.value }); }} placeholder={editingAccount ? (credentialRequired ? "更改站点或适配器后需重新填写凭据" : "留空保留原凭据") : activeAdapterGuide?.keyPlaceholder} /></div>}
      {probe.error && <p className="notice" role="alert">{probe.error}</p>}
      {!isCodex && !isManual && accountForm.credential.trim().length >= 4 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
          <button type="button" className="button small" disabled={probe.busy || saving} onClick={() => void probeDraftInModal()}>
            {probe.busy ? <LoaderCircle size={13} className="sync-spinner" aria-hidden="true" /> : <ShieldCheck size={13} aria-hidden="true" />}
            {probe.busy ? "测试中…" : "先测试连接"}
          </button>
          {probe.message && <span className="secondary-text" style={{ color: "var(--forest)", fontWeight: 600 }}>{probe.message}</span>}
        </div>
      )}
      {!isSub2Api && !isCodex && <details className="form-options"><summary>高级设置 <ChevronDown size={14} aria-hidden="true" /></summary><div className="form-row">
        <div className="field"><label htmlFor="account-currency">币种</label><input id="account-currency" value={accountForm.currency} onChange={(event) => setAccountForm({ ...accountForm, currency: event.target.value.toUpperCase() })} /></div>
        <div className="field"><label htmlFor="account-timezone">站点时区</label><input id="account-timezone" value={accountForm.siteTimezone} onChange={(event) => setAccountForm({ ...accountForm, siteTimezone: event.target.value })} /></div>
        {!isManual && <div className="field"><label htmlFor="account-credential-type">凭据类型</label><select id="account-credential-type" value={accountForm.credentialKind} onChange={(event) => setAccountForm({ ...accountForm, credentialKind: event.target.value as typeof accountForm.credentialKind })}><option value="account_token">账户访问凭据</option><option value="model_key">模型调用 Key</option></select></div>}
      </div></details>}
      {formError && <p className="notice" role="alert">{formError}</p>}
      <div className="form-actions"><button type="button" className="button" disabled={saving} onClick={closeAccount}>取消</button><button className="button primary" disabled={saving || probe.busy}>{saving ? "处理中…" : targetChanged ? "核对更换影响" : "保存账户"}</button></div>
    </form></Modal>}
    {dialog}
    {guideOpen && (
      <ConnectGuideModal
        onClose={closeGuide}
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
