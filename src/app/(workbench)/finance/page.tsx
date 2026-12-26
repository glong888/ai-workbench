"use client";

import { useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { selectedBillMonth } from "@/lib/report-navigation";
import { todayInTimezone } from "@/lib/time";
import { ChevronLeft, ChevronRight, RefreshCw, Sparkles } from "lucide-react";
import { apiRequest, useApi, useCreateRequest } from "@/components/ClientPage";
import { FinanceSummary } from "@/components/FinanceSummary";
import { useAmountsHidden } from "@/components/HomePrivacy";
import { Modal } from "@/components/Modal";
import { SubscriptionsPanel } from "@/components/SubscriptionsPanel";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { useToast } from "@/components/ToastProvider";
import { parseError } from "@/lib/error-handler";
import { CURRENCY_OPTIONS } from "@/lib/connect-guides";
import type { Subscription } from "@/lib/types";
import { cashKinds, parseMinor, resolveBudgetFor, type CashEntry, type CashKind, type MonthBill, type SubscriptionCatalog } from "@/lib/finance";
import { stepUsagePeriod } from "@/lib/usage-analytics";
import discoverStyles from "@/app/(workbench)/discover/discover.module.css";

interface SpendReviewData {
  review: {
    verdict: string;
    healthLabel: string;
    highlights: string[];
    suggestions: string[];
    channelTips: string[];
  };
  cached: boolean;
  model: string;
  createdAt: string;
  remainingToday: number;
}

function SpendReviewSection() {
  const hidden = useAmountsHidden();
  const aiStatus = useApi<{ enabled: boolean; remainingToday: number }>("/api/site-ai/config", { enabled: false, remainingToday: 0 }, 180_000);
  const [data, setData] = useState<SpendReviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function runReview(force = false) {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest<SpendReviewData>("/api/ai/spend-review", {
        method: "POST",
        body: JSON.stringify({ force, amountsHidden: hidden }),
      });
      setData(res);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "账单体检失败");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className={discoverStyles.spendReviewPanel} aria-label="AI 账单与订阅体检">
      <div className={discoverStyles.cardHead}>
        <div>
          <h2>AI 账单与订阅体检</h2>
          <p className={discoverStyles.cardSub}>仅汇总本月预算、在用订阅与模型花费占比（不传任何密钥或账号地址），按需生成省钱建议。</p>
        </div>
        <div className={discoverStyles.actionRow}>
          {data && (
            <button type="button" className="button small" disabled={loading || hidden || !aiStatus.data.enabled} onClick={() => void runReview(true)}>
              <RefreshCw size={14} className={loading ? "sync-spinner" : undefined} aria-hidden="true" />
              重新诊断
            </button>
          )}
          <button type="button" className="button small primary" disabled={loading || hidden || !aiStatus.data.enabled} onClick={() => void runReview(false)}>
            <Sparkles size={14} aria-hidden="true" />
            {loading ? "正在分析账单…" : data ? "查看最新体检" : "开始 AI 账单体检"}
          </button>
        </div>
      </div>

      {aiStatus.error && <p className="notice" role="alert">读取体检设置失败 <button className="button small" onClick={() => void aiStatus.refresh()}>重新读取</button></p>}
      {!aiStatus.loading && !aiStatus.error && !aiStatus.data.enabled && (
        <p className="secondary-text">站长尚未启用站点 AI 引擎，启用后可一键诊断冗余订阅与模型开销。</p>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
      {hidden && (
        <p className="secondary-text">金额隐藏中：AI 体检文本可能引用你的预算与花费金额，隐藏期间不生成、不展示体检结果。显示金额后可查看或重新生成。</p>
      )}

      {!hidden && data && (
        <div className={discoverStyles.aiBox}>
          <div className={discoverStyles.cardHead}>
            <span className={discoverStyles.aiBadge}>
              <Sparkles size={15} aria-hidden="true" />
              {data.review.healthLabel} · {data.model}
            </span>
            <span className="tag">{data.cached ? "今日缓存" : "实时生成"} · 今日剩余 {data.remainingToday} 次</span>
          </div>
          <p className={discoverStyles.itemSummary}><strong>{data.review.verdict}</strong></p>
          <div>
            <p className={discoverStyles.itemMuted} style={{ marginBottom: 4 }}><strong>账单观察</strong></p>
            <ul className={discoverStyles.stepList}>
              {data.review.highlights.map((item, idx) => <li key={idx}>{item}</li>)}
            </ul>
          </div>
          <div>
            <p className={discoverStyles.itemMuted} style={{ marginBottom: 4 }}><strong>优化建议</strong></p>
            <ol className={discoverStyles.stepList}>
              {data.review.suggestions.map((item, idx) => <li key={idx}>{item}</li>)}
            </ol>
          </div>
          {data.review.channelTips.length > 0 && (
            <div>
              <p className={discoverStyles.itemMuted} style={{ marginBottom: 4 }}><strong>站内省钱渠道参考</strong></p>
              <ul className={discoverStyles.stepList}>
                {data.review.channelTips.map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

type Editor =
  | { type: "budget"; currency: string }
  | { type: "cash"; entry?: CashEntry; subscription?: Subscription };

const BUDGET_PRESETS: Record<string, readonly number[]> = {
  CNY: [100, 200, 300, 500, 1000],
  USD: [20, 50, 100, 200],
};

export default function FinancePage() {
  const create = useCreateRequest();
  const hidden = useAmountsHidden();
  const month = selectedBillMonth(useSearchParams().get("month"), todayInTimezone("Asia/Shanghai"));
  const query = useApi<(MonthBill & { catalog: SubscriptionCatalog }) | null>(`/api/finance?include=subscriptions${month ? `&month=${month}` : ""}`, null, 180_000);
  const bill = query.data;
  const [lastWrite, setLastWrite] = useState<{ month: string; previous: typeof query.lastData } | null>(null);
  const [editor, setEditor] = useState<(Editor & { month: string }) | null>(null);
  const [budgetCurrency, setBudgetCurrency] = useState("CNY");
  const [budgetAmount, setBudgetAmount] = useState("");
  const [paymentKind, setPaymentKind] = useState<CashKind>("subscription");
  const [error, setError] = useState(""); // 保留用于表单验证错误
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const selected = month || query.data?.month || "";
  const latest = query.lastData?.today.slice(0, 7);
  const paymentCurrency = editor?.type === "cash" ? editor.entry?.currency || editor.subscription?.currency || "CNY" : "CNY";
  const canLinkPayment = paymentKind === "subscription" || paymentKind === "refund";
  const currentBudget = bill && resolveBudgetFor(bill, budgetCurrency);

  // History navigation must not reuse an open budget or payment form for another month.
  if (editor && editor.month !== selected) setEditor(null);

  function setMonth(value: string) {
    const search = value && value !== latest ? `?month=${value}` : "";
    if (location.search !== search) window.history.pushState(null, "", `/finance${search}${location.hash}`);
  }

  function selectBudgetCurrency(code: string) {
    const amount = bill && resolveBudgetFor(bill, code).limitMinor;
    setBudgetCurrency(code);
    setBudgetAmount(amount == null ? "" : String(amount / 100));
  }

  const openEditor = (next: Editor) => {
    if (hidden && (next.type === "budget" || next.entry || next.subscription?.priceMinor != null)) {
      toast.error("请先点击顶部眼睛显示金额，再编辑预算或已有金额。");
      return;
    }
    setError(""); // 清除表单错误
    if (next.type === "budget") {
      selectBudgetCurrency(next.currency);
    } else {
      setPaymentKind(next.entry?.kind ?? "subscription");
    }
    setEditor({ ...next, month: selected });
  };

  async function write(body: object, options?: { newMonth?: string; successMsg?: string }) {
    setSaving(true);
    try {
      await create("/api/finance", body);
      setEditor(null);
      setLastWrite({ month: options?.newMonth ?? selected, previous: query.lastData });
      if (options?.successMsg) toast.success(options.successMsg);
      if (options?.newMonth && options.newMonth !== selected) setMonth(options.newMonth);
      else await query.refresh();
    } catch (cause) {
      const errorInfo = parseError(cause);
      toast.error(errorInfo.message);
    } finally {
      setSaving(false);
    }
  }

  function clearBudget(stop: boolean) {
    if (!bill || saving) return;
    const action = stop ? `从 ${bill.month} 起停止沿用 ${budgetCurrency} 预算，直到下次设置` : `仅清除 ${bill.month} 的 ${budgetCurrency} 预算，其他月份不变`;
    if (window.confirm(`${action}？`)) {
      void write({ action: "budget", month: bill.month, currency: budgetCurrency, limitMinor: null, clearInherited: stop }, { successMsg: action });
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !editor || !bill) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    try {
      if (editor.type === "budget") {
        const amount = budgetAmount.trim();
        const currency = budgetCurrency.trim().toUpperCase();
        void write(
          { action: "budget", month: bill.month, currency, limitMinor: parseMinor(amount) },
          { successMsg: `${bill.month} 月 ${currency} 预算已保存` },
        );
      } else {
        const amount = value("amount");
        const currency = value("currency").toUpperCase();
        const paidOn = value("date");
        const subscriptionId = Number(value("subscription")) || null;
        void write(
          { action: "cash", id: editor.entry?.id, paidOn, title: value("title"), kind: paymentKind, currency, amountMinor: parseMinor(amount), subscriptionId },
          { newMonth: paidOn.slice(0, 7), successMsg: "付款记录已保存" },
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "请检查金额");
    }
  }

  return <>
    <WorkspaceHeader area="finance"><div className="month-picker">
      <button className="icon-button" title="上个月" aria-label="上个月" disabled={!selected || selected <= "1000-01"} onClick={() => setMonth(stepUsagePeriod("month", `${selected}-01`, -1).slice(0, 7))}><ChevronLeft size={17} /></button>
      <div className="field"><input aria-label="账单月份" type="month" value={selected} min="1000-01" max={latest} onChange={(event) => { if (event.target.validity.valid) setMonth(event.target.value); }} /></div>
      <button className="icon-button" title="下个月" aria-label="下个月" disabled={!selected || selected === latest} onClick={() => setMonth(stepUsagePeriod("month", `${selected}-01`, 1).slice(0, 7))}><ChevronRight size={17} /></button>
    </div>{latest && selected !== latest && <button className="button small" onClick={() => setMonth("")}>回到本月</button>}</WorkspaceHeader>
    {query.error && <p className="notice page-error" role="alert">{lastWrite?.month === selected && lastWrite.previous === query.lastData && "上次操作已保存，列表未更新。请重新读取，不要重复提交。"}{query.error} <button className="button small" onClick={() => void query.refresh()}>重新读取</button></p>}
    {!bill && !query.error && <p className="empty" role="status">正在读取账单…</p>}
    {bill && (
      <FinanceSummary
        onRateSaved={query.refresh}
        bill={bill}
        subscriptions={query.lastData?.catalog.subscriptions}
        onBudget={(currency) => openEditor({ type: "budget", currency })}
      />
    )}
    <SubscriptionsPanel catalog={query.lastData?.catalog} today={query.lastData?.today} month={selected} bill={bill} loading={query.loading}
      onChange={query.refresh} paymentPending={saving}
      onRecordPayment={(subscription) => openEditor({ type: "cash", subscription })}
      onEditPayment={(entry) => openEditor({ type: "cash", entry })}
      onDeletePayment={(entry) => {
        if (window.confirm(`删除“${entry.title}”的付款记录？`)) void write({ action: "removeCash", id: entry.id }, { successMsg: "付款记录已删除" });
      }} />
    {bill && bill.month === latest && <SpendReviewSection key={bill.month} />}
    {editor && bill && <Modal title={editor.type === "budget" ? `设置 ${bill.month} 月预算` : editor.entry ? "编辑付款" : editor.subscription ? `登记付款 · ${editor.subscription.name}` : "记一笔付款"} onClose={() => { if (!saving) setEditor(null); }}>
      <form className="form" onSubmit={submit}>
        {editor.type === "budget" ? (
          <>
            <p className="secondary-text" style={{ margin: 0 }}>
              默认按人民币（¥）设置月度预算；跨入下个月若未重设，系统会自动沿用最近一次的月预算。
            </p>
            {currentBudget?.inheritedFrom && (
              <p className="notice" style={{ margin: 0 }}>
                正在沿用 <strong>{currentBudget.inheritedFrom}</strong> 的 {budgetCurrency} 预算，保存后将从 {bill.month} 起使用新预算。
              </p>
            )}
            <div className="form-row">
              <div className="field">
                <label htmlFor="budget-currency">预算币种</label>
                <select
                  id="budget-currency"
                  value={budgetCurrency}
                  onChange={(e) => selectBudgetCurrency(e.target.value)}
                >
                  {CURRENCY_OPTIONS.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                  {!CURRENCY_OPTIONS.some((c) => c.code === budgetCurrency) && <option value={budgetCurrency}>{budgetCurrency}</option>}
                </select>
              </div>
              <label className="field">
                月预算金额（{budgetCurrency === "CNY" ? "¥" : budgetCurrency}）
                <input
                  name="amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  placeholder={budgetCurrency === "CNY" ? "例如 300 或 500" : "例如 50"}
                  value={budgetAmount}
                  onChange={(e) => setBudgetAmount(e.target.value)}
                />
              </label>
            </div>
            {(BUDGET_PRESETS[budgetCurrency] ?? []).length > 0 && (
              <div className="budget-presets" role="group" aria-label="快捷预算金额">
                <span className="secondary-text" style={{ fontSize: 13 }}>快捷填入：</span>
                {(BUDGET_PRESETS[budgetCurrency] ?? []).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={discoverStyles.chipBtn}
                    aria-pressed={budgetAmount === String(preset)}
                    onClick={() => setBudgetAmount(String(preset))}
                  >
                    {budgetCurrency === "CNY" ? `¥${preset}` : `$${preset}`}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <label className="field">
              项目名称
              <input name="title" required maxLength={100} defaultValue={editor.entry?.title ?? editor.subscription?.name ?? ""} placeholder="例如：Gemini 共享合租 / 中转站充值" />
            </label>
            <div className="form-row">
              <label className="field">
                付款日
                <input
                  name="date"
                  type="date"
                  required
                  min="1000-01-01"
                  max={bill.today}
                  defaultValue={editor.entry?.paidOn ?? (bill.today <= bill.end ? bill.today : bill.end)}
                />
              </label>
              <div className="field">
                <label htmlFor="payment-kind">付款类型</label>
                <select id="payment-kind" value={paymentKind} onChange={(event) => setPaymentKind(event.target.value as CashKind)}>
                  {Object.entries(cashKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </div>
            </div>
            {canLinkPayment && <label className="field">
              关联订阅
              <select name="subscription" defaultValue={editor.entry?.subscriptionId ?? editor.subscription?.id ?? ""}>
                <option value="">未关联</option>
                {bill.catalog.subscriptions.map((item) => <option key={item.id} value={item.id}>{item.name}{item.archivedAt ? "（已归档）" : ""}</option>)}
              </select>
            </label>}
            <div className="form-row">
              <div className="field">
                <label htmlFor="payment-currency">支付币种</label>
                <select id="payment-currency" name="currency" defaultValue={paymentCurrency}>
                  {CURRENCY_OPTIONS.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                  {!CURRENCY_OPTIONS.some((c) => c.code === paymentCurrency) && <option value={paymentCurrency}>{paymentCurrency}</option>}
                </select>
              </div>
              <label className="field">
                实际付款金额
                <input
                  name="amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  placeholder="输入实际支付金额"
                  defaultValue={
                    editor.entry
                      ? editor.entry.amountMinor / 100
                      : editor.subscription?.priceMinor != null
                        ? editor.subscription.priceMinor / 100
                        : ""
                  }
                />
              </label>
            </div>
          </>
        )}
        {error && <p className="notice page-error" role="alert">{error}</p>}
        {editor.type === "budget" && currentBudget?.limitMinor != null && (
          <div className="form-actions" style={{ flexWrap: "wrap" }}>
            <button type="button" className="button small danger" disabled={saving} onClick={() => clearBudget(false)}>仅清除所选月</button>
            <button type="button" className="button small danger" disabled={saving} onClick={() => clearBudget(true)}>从所选月起停止沿用</button>
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="button" disabled={saving} onClick={() => setEditor(null)}>取消</button>
          <button className="button primary" disabled={saving}>{saving ? "保存中…" : "保存"}</button>
        </div>
      </form>
    </Modal>}
  </>;
}
