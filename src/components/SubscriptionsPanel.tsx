"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Compass, CalendarRange, Plus, RotateCcw } from "lucide-react";
import { apiRequest, useCreateRequest } from "@/components/ClientPage";
import { ConnectGuideModal } from "@/components/ConnectGuideModal";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import { Modal } from "@/components/Modal";
import { CURRENCY_OPTIONS, SUBSCRIPTION_PRESETS, type SubscriptionPreset } from "@/lib/connect-guides";
import {
  DEFAULT_USD_TO_CNY,
  cashKinds,
  estimateMonthlySubscriptionsCny,
  formatMoneyDisplay,
  minorToCost,
  nextRenewal,
  parseMinor,
  subscriptionHasEnded,
  toCnyRate,
  type CashEntry,
  type CostRow,
  type MonthBill,
  type SubscriptionCatalog,
} from "@/lib/finance";
import { shiftUsageDate } from "@/lib/usage-analytics";
import type { Subscription } from "@/lib/types";
import discoverStyles from "@/app/(workbench)/discover/discover.module.css";

function approxCnyText(priceMinor: number, currency: string, usdRate = DEFAULT_USD_TO_CNY): string | null {
  const code = currency.trim().toUpperCase();
  if (!code || code === "CNY") return null;
  const rate = toCnyRate(code, usdRate);
  if (rate === null) return null;
  return `≈ ¥${((priceMinor / 100) * rate).toFixed(0)}`;
}

function PaymentRows({ entries, onEdit, onDelete, disabled }: {
  entries: CashEntry[]; onEdit: (entry: CashEntry) => void; onDelete: (entry: CashEntry) => void; disabled: boolean;
}) {
  const hidden = useAmountsHidden();
  return <ul className="payment-rows">{entries.map((entry) => <li className="subscription-line" key={entry.id}>
    <div><time dateTime={entry.paidOn}>{entry.paidOn}</time> · {cashKinds[entry.kind]} · {entry.title}</div>
    <div className="sub-card-actions">
      <strong>{hidden ? amountMask : formatMoneyDisplay(minorToCost(entry.amountMinor) * (entry.kind === "refund" ? -1 : 1), entry.currency)}</strong>
      <button className="button small" type="button" disabled={disabled} onClick={() => onEdit(entry)}>编辑付款</button>
      <button className="button small danger" type="button" disabled={disabled} onClick={() => onDelete(entry)}>删除付款</button>
    </div>
  </li>)}</ul>;
}

function CostRows({ rows }: { rows: CostRow[] }) {
  const hidden = useAmountsHidden();
  return <ul className="payment-rows">{rows.map((row) => <li key={row.key}>
    <div className="subscription-line"><span>{row.kind === "api" ? `中转实扣 · ${row.title}` : `订阅分摊 · ${row.title}`}</span><strong>{hidden && row.amount !== null ? amountMask : formatMoneyDisplay(row.amount, row.currency ?? "")}</strong></div>
    {row.gap && <details className="cost-gaps"><summary>{row.gap} · {row.dates.length} 天</summary><div className="finance-dates">{row.dates.join("、")}</div></details>}
  </li>)}</ul>;
}

export function SubscriptionsPanel({ catalog, today, month, bill, loading, onChange, onRecordPayment, onEditPayment, onDeletePayment, paymentPending }: {
  catalog?: SubscriptionCatalog; today?: string; month: string; bill: MonthBill | null; loading: boolean;
  onChange: () => Promise<void>;
  onRecordPayment: (subscription?: Subscription) => void;
  onEditPayment: (entry: CashEntry) => void;
  onDeletePayment: (entry: CashEntry) => void;
  paymentPending: boolean;
}) {
  const create = useCreateRequest();
  const [editor, setEditor] = useState<Subscription | "new" | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideToast, setGuideToast] = useState("");
  const [presetDraft, setPresetDraft] = useState<SubscriptionPreset | null>(null);
  const [presetFormKey, setPresetFormKey] = useState(0);
  const [scope, setScope] = useState("all");
  const [saving, setSaving] = useState(false);
  const hidden = useAmountsHidden();
  const [error, setError] = useState("");
  const editing = editor === "new" ? null : editor;
  const { subscriptions = [], accounts = [] } = catalog ?? {};
  const sub2apiAccounts = accounts.filter((account) => account.adapter === "sub2api");
  const unarchived = subscriptions.filter((item) => !item.archivedAt);
  const archived = subscriptions.filter((item) => Boolean(item.archivedAt));
  const hasEnded = (item: Subscription) => Boolean(today && subscriptionHasEnded(item, today));
  const activeCount = unarchived.filter((item) => !hasEnded(item)).length;
  const dueBefore = today && shiftUsageDate(today, 14);
  const renewal = (item: Subscription) => today && !item.archivedAt ? nextRenewal(item, today) : item.renewDate;
  const isDue = (item: Subscription) => {
    const date = renewal(item);
    return Boolean(today && dueBefore && !item.archivedAt && date && date >= today && date <= dueBefore);
  };
  const dueList = unarchived.filter(isDue);
  const list = scope === "archived" ? archived : scope === "due" ? dueList : [...unarchived, ...archived];
  const monthlyEstimate = today ? estimateMonthlySubscriptionsCny(unarchived, today, bill?.usdRate) : null;
  const subscriptionIds = new Set(subscriptions.map((item) => item.id));
  const otherPayments = bill?.cash.filter((entry) => entry.subscriptionId == null || !subscriptionIds.has(entry.subscriptionId)) ?? [];
  const otherCosts = bill?.rows.filter((row) => row.subscriptionId === undefined || !subscriptionIds.has(row.subscriptionId)) ?? [];
  const paymentActions = { onEdit: onEditPayment, onDelete: onDeletePayment, disabled: paymentPending };

  async function write(method: string, id?: number, body?: object, suffix = "") {
    setSaving(true);
    setError("");
    try {
      if (method === "POST" && body) await create("/api/subscriptions", body);
      else await apiRequest(`/api/subscriptions${id === undefined ? "" : `/${id}`}${suffix}`, {
        method,
        body: body ? JSON.stringify(body) : undefined,
      });
      setEditor(null);
      if (method === "POST") setScope("all");
      await onChange();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "保存失败"); }
    finally { setSaving(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const amount = value("price");
    try {
      void write(editing ? "PATCH" : "POST", editing?.id, {
        name: value("name"),
        billingStart: editing ? undefined : value("billingStart") || undefined,
        priceMinor: amount === "" ? null : parseMinor(amount),
        currency: value("currency") || "CNY",
        billingCycle: value("cycle"),
        renewDate: value("renew") || null,
        autoRenew: form.has("autoRenew"),
        manualUsed: value("usage"),
        notes: value("notes"),
        accountId: form.has("account") ? Number(value("account")) || null : undefined,
        includedAccountId: form.has("included") ? Number(value("included")) || null : undefined,
      });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "请检查金额"); }
  }

  function open(next: Subscription | "new") {
    if (hidden && next !== "new" && next.priceMinor != null) {
      setError("请先点击顶部眼睛显示金额，再编辑已有订阅。");
      return;
    }
    setError("");
    setPresetDraft(null);
    setPresetFormKey((k) => k + 1);
    setEditor(next);
  }

  function pickPreset(preset: SubscriptionPreset) {
    setPresetDraft(preset);
    setPresetFormKey((k) => k + 1);
  }

  const hasAdvancedValues = Boolean(
    editing && (editing.accountId || editing.includedAccountId || editing.manualUsed.trim() || editing.notes.trim()),
  );

  return <section id="subscriptions" className="panel ledger-panel subscription-ledger" aria-labelledby="subscriptions-heading">
    <div className="panel-header" id="bill-details">
      <div><h2 id="subscriptions-heading"><CalendarRange size={19} aria-hidden="true" />订阅与月度明细</h2>{month && <p>{month} 账期 · 订阅状态为当前状态，分摊和实付按所选月份展示</p>}</div>
      <div className="finance-toolbar">
        <button type="button" className="button small primary" disabled={!catalog || saving} onClick={() => open("new")}>
          <Plus size={14} aria-hidden="true" />
          添加订阅
        </button>
        <button type="button" className="button small" disabled={!bill || paymentPending} onClick={() => onRecordPayment()}>记一笔付款</button>
        <button type="button" className="button small" disabled={!catalog || saving} onClick={() => setGuideOpen(true)}>
          <Compass size={14} aria-hidden="true" />
          接入指引
        </button>
      </div>
    </div>

    {unarchived.length > 0 && (
      <div className="sub-summary-bar">
        <span>在用 <strong>{activeCount}</strong> 项</span>
        {monthlyEstimate && monthlyEstimate.counted > 0 && <span>
          当前折合固定月支出{" "}
          <strong>
            {hidden ? `${amountMask} / 月` : `${monthlyEstimate.hasForeign ? "≈ " : ""}${formatMoneyDisplay(minorToCost(monthlyEstimate.totalCnyMinor), "CNY")} / 月`}
          </strong>
        </span>}
        {unarchived.length > activeCount && <span>{unarchived.length - activeCount} 项已到期</span>}
        {dueList.length > 0 && <span className="tag warn">{dueList.length} 项 14 天内到期</span>}
      </div>
    )}

    {guideToast && <p className="secondary-text" style={{ paddingInline: 22 }} role="status">{guideToast}</p>}
    {!editor && error && <p className="notice page-error" role="alert">{error}</p>}
    <div className="ledger-controls" role="group" aria-label="订阅范围">
      {[
        ["all", `全部订阅 (${subscriptions.length})`],
        ["due", `14 天内到期 (${dueList.length})`],
        ["archived", `已归档 (${archived.length})`],
      ].map(([key, label]) => (
        <button type="button" key={key} aria-pressed={scope === key} onClick={() => setScope(key)}>{label}</button>
      ))}
    </div>

    {list.map((item) => {
      const account = accounts.find((entry) => entry.id === item.accountId);
      const approx = item.priceMinor !== null && item.currency ? approxCnyText(item.priceMinor, item.currency, bill?.usdRate) : null;
      const cycleText = item.billingCycle === "monthly" ? "月" : item.billingCycle === "yearly" ? "年" : "次";
      const payments = bill?.cash.filter((entry) => entry.subscriptionId === item.id) ?? [];
      const costs = bill?.rows.filter((row) => row.subscriptionId === item.id) ?? [];
      const paidByCurrency = new Map<string, number>();
      for (const entry of payments) {
        const paid = entry.kind === "refund" ? -entry.amountMinor : entry.amountMinor;
        paidByCurrency.set(entry.currency, (paidByCurrency.get(entry.currency) ?? 0) + paid);
      }
      const detailSummary = <>
        {costs.length ? `当月分摊 ${hidden ? amountMask : costs.map((row) => `${formatMoneyDisplay(row.amount, row.currency ?? "")}${row.amount !== null && row.gap ? "（部分）" : ""}`).join(" · ")}` : "当月无分摊"}
        {" · "}
        {payments.length ? `已登记实付 ${hidden ? amountMask : [...paidByCurrency].map(([currency, amount]) => formatMoneyDisplay(minorToCost(amount), currency)).join(" · ")}` : "未登记付款"}
      </>;
      return <article className="subscription-row" key={item.id} aria-label={item.name} data-ag-spotlight="">
        <div className="subscription-line">
          <h3>{item.name}</h3>
          <strong>
            {item.priceMinor === null || !item.currency
              ? "价格未填"
              : hidden
                ? `${amountMask} / ${cycleText}`
                : `${formatMoneyDisplay(minorToCost(item.priceMinor), item.currency)} / ${cycleText}`}
            {!hidden && approx && <span className="secondary-text" style={{ fontWeight: 400, fontSize: 13, marginLeft: 6 }}>{approx}</span>}
          </strong>
        </div>
        <div className="subscription-line">
          <div className="finance-toolbar">
            {item.archivedAt && <span className="tag">已归档</span>}
            <span className={isDue(item) ? "renewal-soon" : "secondary-text"}>
              {item.autoRenew ? "自动续费" : hasEnded(item) ? "已到期" : "到期停止"} · {renewal(item) || "续费日未填"}
            </span>
            {account && <Link className="text-link" style={{ fontSize: 13.5 }} href={`/ai#account-${account.id}`}>查看 {account.name} 额度</Link>}
          </div>
          <div className="sub-card-actions">
            <button type="button" className="button small" disabled={!bill || saving || paymentPending} onClick={() => onRecordPayment(item)}>记付款</button>
            {!item.archivedAt ? (
              <>
                <button type="button" className="button small" disabled={saving} onClick={() => open(item)}>编辑</button>
                <button
                  type="button"
                  className="button small danger"
                  disabled={saving}
                  onClick={() => { if (window.confirm(`归档“${item.name}”？今天起暂停分摊，以前的账单会保留。`)) void write("DELETE", item.id); }}
                >
                  归档
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="button small primary"
                  disabled={saving}
                  onClick={() => void write("PATCH", item.id, { action: "restore" })}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  从今天恢复
                </button>
                <button type="button" className="button small" disabled={saving} onClick={() => {
                  if (window.confirm(`撤销“${item.name}”的这次归档？将按原规则追算本次归档期间的费用，并更新历史账单与团队排行。仅从今天继续使用请点「从今天恢复」。`)) {
                    void write("PATCH", item.id, { action: "undo_archive" });
                  }
                }}>撤销误归档</button>
                <button
                  type="button"
                  className="button small danger"
                  disabled={saving}
                  onClick={() => { if (window.confirm(`彻底删除已归档订阅“${item.name}”？删除后无法恢复。`)) void write("DELETE", item.id, undefined, "?permanent=1"); }}
                >
                  彻底删除
                </button>
              </>
            )}
          </div>
        </div>
        {(item.notes || item.manualUsed) && (
          <p className="secondary-text" style={{ marginTop: 6, fontSize: 13.5 }}>
            {item.manualUsed ? `用量备注：${item.manualUsed}` : ""}
            {item.manualUsed && item.notes ? " · " : ""}
            {item.notes}
          </p>
        )}
        {bill && (costs.length > 0 || payments.length > 0 ? <details className="subscription-details">
          <summary>{detailSummary}</summary>
          {costs.length > 0 && <CostRows rows={costs} />}
          {payments.length > 0 && <PaymentRows entries={payments} {...paymentActions} />}
        </details> : <p className="secondary-text subscription-month-empty">{detailSummary}</p>)}
      </article>;
    })}

    {!list.length && (
      <p className="empty">
        {!catalog
          ? (loading ? "正在读取订阅…" : "订阅列表暂不可用")
          : scope === "archived"
            ? "暂无归档订阅"
            : scope === "due"
              ? "未来 14 天暂无已登记的续费或到期"
              : "添加第一个 AI 订阅后，这里会显示每月费用和续费日期。"}
      </p>
    )}

    {bill && (otherPayments.length > 0 || otherCosts.length > 0) && <details className="ledger-other subscription-details">
      <summary>其他账单明细{otherPayments.length > 0 && ` · ${otherPayments.length} 笔付款`}</summary>
      {otherCosts.length > 0 && <CostRows rows={otherCosts} />}
      {otherPayments.length > 0 && <PaymentRows entries={otherPayments} {...paymentActions} />}
    </details>}

    {editor && <Modal title={editing ? `编辑订阅 · ${editing.name}` : "添加订阅（默认人民币）"} onClose={() => { if (!saving) setEditor(null); }}>
      {!editing && (
        <div style={{ display: "grid", gap: 8, padding: "18px 22px 0" }}>
          <span className="secondary-text" style={{ fontSize: 13 }}>常见 AI 订阅一键预填（均默认按人民币记账，可自由改价或切外币）：</span>
          {/* Preset list prices stay visible even when amounts are hidden:
              they are public catalogue prices, not the user's own amounts,
              and the editor input below shows the chosen price anyway. */}
          <div className={discoverStyles.chipRow} role="group" aria-label="常见订阅模板">
            {SUBSCRIPTION_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={discoverStyles.chipBtn}
                aria-pressed={presetDraft?.id === preset.id}
                onClick={() => pickPreset(preset)}
              >
                {preset.label} · {preset.currency === "CNY" ? `¥${preset.price}` : `$${preset.price}`}
              </button>
            ))}
          </div>
        </div>
      )}
      <form key={presetFormKey} className="form" onSubmit={submit}>
        <label className="field">
          服务名称
          <input name="name" maxLength={100} required defaultValue={editing?.name ?? presetDraft?.name ?? ""} placeholder="例如 Gemini 共享合租 / ChatGPT Plus / 智谱 GLM" />
        </label>
        <div className="form-row">
          <label className="field">
            订阅金额
            <input
              name="price"
              type="number"
              min="0"
              step="0.01"
              placeholder="输入实付金额，如 35 或 145"
              defaultValue={editing ? (editing.priceMinor == null ? "" : editing.priceMinor / 100) : (presetDraft?.price ?? "")}
            />
          </label>
          <div className="field">
            <label htmlFor="subscription-currency">支付币种</label>
            <select id="subscription-currency" name="currency" defaultValue={editing?.currency || presetDraft?.currency || "CNY"}>
              {CURRENCY_OPTIONS.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
              {editing?.currency && !CURRENCY_OPTIONS.some((c) => c.code === editing.currency) && <option value={editing.currency}>{editing.currency}</option>}
            </select>
          </div>
        </div>
        <div className="form-row">
          <div className="field">
            <label htmlFor="subscription-cycle">付费周期</label>
            <select id="subscription-cycle" name="cycle" defaultValue={editing?.billingCycle ?? presetDraft?.billingCycle ?? "monthly"}>
              <option value="monthly">按月付费</option>
              <option value="yearly">按年付费</option>
              <option value="custom">按次 / 不固定</option>
            </select>
          </div>
          <label className="field">
            {editing?.autoRenew ? "续费基准日（按此日期推算后续周期）" : "下次续费或到期日（可选）"}
            <input name="renew" type="date" defaultValue={editing?.renewDate ?? ""} aria-describedby="subscription-renew-hint" />
          </label>
        </div>
        {!editing && <label className="field">
          分摊起始日（北京时间）
          <input name="billingStart" type="date" min="1000-01-01" max={today}
            required={Boolean(today && month < today.slice(0, 7))} />
          <span className="secondary-text">{today && month < today.slice(0, 7)
            ? `正在查看 ${month}，请指定实际开始日期。补录后将从该日持续分摊至今或到期日。`
            : "可指定补录日期。留空时按续费或到期日回算本期，未填日期则从今天开始。"}</span>
        </label>}
        <label className="check-label">
          <input name="autoRenew" type="checkbox" defaultChecked={editing?.autoRenew ?? true} />
          <span>到期自动续费（提前 14 天在首页与订阅页提醒）</span>
        </label>
        <p className="secondary" id="subscription-renew-hint">月付、年付金额按日分摊。自动续费日期按原日期推算，不会自动登记实际付款。</p>

        <details className="advanced-fields" open={hasAdvancedValues || Boolean(presetDraft?.noteHint)}>
          <summary>高级选项：关联额度账户与备注（可选）</summary>
          <div className="advanced-fields-body">
            <div className="form-row">
              <div className="field">
                <label htmlFor="subscription-account">关联额度账户</label>
                <select id="subscription-account" name="account" defaultValue={editing?.accountId ?? ""} disabled={!accounts.length && !editing?.accountId}>
                  <option value="">不关联</option>
                  {editing?.accountId && !accounts.some((account) => account.id === editing.accountId) && <option value={editing.accountId}>原关联账户</option>}
                  {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="subscription-included">套餐已包含的 Sub2API</label>
                <select id="subscription-included" name="included" aria-describedby="subscription-included-hint" defaultValue={editing?.includedAccountId ?? ""} disabled={!sub2apiAccounts.length && !editing?.includedAccountId}>
                  <option value="">无</option>
                  {editing?.includedAccountId && !sub2apiAccounts.some((account) => account.id === editing.includedAccountId) && <option value={editing.includedAccountId}>原关联账户</option>}
                  {sub2apiAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
                </select>
              </div>
            </div>
            <span className="secondary" id="subscription-included-hint" style={{ fontSize: 13 }}>
              仅当某 Sub2API 账户全部扣费已含在当前套餐内时选择，避免账单重复计算。
            </span>
            <label className="field">
              手动用量记录（可选）
              <input name="usage" maxLength={200} defaultValue={editing?.manualUsed} placeholder="例如：本月已用约 40%" />
            </label>
            <label className="field">
              备注（可选）
              <textarea name="notes" rows={2} maxLength={2000} defaultValue={editing?.notes ?? presetDraft?.noteHint ?? ""} placeholder="合租分摊说明、账号归属或优惠到期提示等" />
            </label>
          </div>
        </details>

        {editing && <p className="secondary" style={{ fontSize: 13 }}>价格或周期的修改按北京时间从保存当天生效。</p>}
        {error && <p className="notice page-error" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="button" className="button" disabled={saving} onClick={() => setEditor(null)}>取消</button>
          <button className="button primary" disabled={saving}>{saving ? "保存中…" : "保存订阅"}</button>
        </div>
      </form>
    </Modal>}

    {guideOpen && (
      <ConnectGuideModal
        onClose={() => setGuideOpen(false)}
        onSuccess={async (msg) => {
          setGuideToast(msg);
          setScope("active");
          await onChange();
        }}
      />
    )}
  </section>;
}
