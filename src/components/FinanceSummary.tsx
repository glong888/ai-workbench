"use client";

import { apiRequest } from "@/components/ClientPage";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { WalletCards, SlidersHorizontal } from "lucide-react";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import {
  DEFAULT_USD_TO_CNY,
  budgetMetrics,
  estimateMonthlySubscriptionsCny,
  formatMoneyDisplay,
  minorToCost,
  resolveBudgetFor,
  buildUnifiedCnySummary,
  type MonthBill,
} from "@/lib/finance";
import type { Subscription } from "@/lib/types";

const budgetStatus = { unset: "未设预算", unknown: "待同步", ok: "预算内", near: "接近预算", limit: "已达预算", over: "已超预算" };
const percentage = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const CNY_TOTAL_VIEW = "__CNY_TOTAL__";

export function FinanceSummary({ bill, subscriptions, home = false, onBudget, onRateSaved, children }: {
  bill: MonthBill;
  onRateSaved?: () => Promise<void>;
  subscriptions?: Subscription[];
  home?: boolean;
  onBudget?: (currency: string) => void;
  children?: ReactNode;
}) {
  const [view, setView] = useState("");
  const hidden = useAmountsHidden();
  const usdRate = bill.usdRate ?? DEFAULT_USD_TO_CNY;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rateError, setRateError] = useState("");

  async function saveRate(rate: number) {
    if (saving || !onRateSaved) return;
    if (!Number.isFinite(rate) || rate < 4 || rate > 12) {
      setRateError("汇率范围为 4 到 12");
      return;
    }
    setSaving(true);
    setRateError("");
    try {
      await apiRequest("/api/settings", { method: "PATCH", body: JSON.stringify({ usdRate: rate }) });
      await onRateSaved();
      setDraft(null);
    } catch {
      setRateError("汇率保存失败，请重试");
    } finally { setSaving(false); }
  }

  const allCurrencyCodes = [...new Set([
    ...bill.currencies.map((row) => row.currency),
    ...(bill.inheritedBudgets ?? []).map((b) => b.currency),
  ])].sort((a, b) => (a === "CNY" ? -1 : b === "CNY" ? 1 : a.localeCompare(b)));

  const hasForeign = allCurrencyCodes.some((code) => code !== "CNY");
  const activeView =
    view && (view === CNY_TOTAL_VIEW ? hasForeign : allCurrencyCodes.includes(view))
      ? view
      : hasForeign
        ? CNY_TOTAL_VIEW
        : "CNY";

  const isUnifiedCny = activeView === CNY_TOTAL_VIEW;
  const unified = buildUnifiedCnySummary(bill, usdRate);
  const rawRow = !isUnifiedCny ? bill.currencies.find((row) => row.currency === activeView) : null;
  const rawBudget = !isUnifiedCny ? resolveBudgetFor(bill, activeView) : { limitMinor: null, inheritedFrom: null };

  const displayCurrency = isUnifiedCny ? "CNY" : activeView;
  const displayApi = isUnifiedCny ? unified.api : (rawRow?.api ?? null);
  const displaySubs = isUnifiedCny ? unified.subscriptions : (rawRow?.subscriptions ?? null);
  const displayCost = isUnifiedCny ? unified.cost : (rawRow?.cost ?? null);
  const displayCash = isUnifiedCny ? unified.cash : (rawRow?.cash ?? null);
  const displayBudgetMinor = isUnifiedCny ? unified.budgetMinor : rawBudget.limitMinor;
  const inheritedFrom = isUnifiedCny ? unified.inheritedFrom : rawBudget.inheritedFrom;
  const isPartial = isUnifiedCny ? unified.partial : (rawRow?.partial ?? bill.rows.some((row) => !row.untracked && row.currency === null && row.gap !== ""));

  const { ratio, remaining, state } = budgetMetrics(displayCost, displayBudgetMinor, isPartial);
  const displayMoney = (value: number | null) => hidden && value !== null ? amountMask : formatMoneyDisplay(value, displayCurrency);
  const budgetText = displayBudgetMinor !== null ? displayMoney(minorToCost(displayBudgetMinor)) : "未设置";
  const editTargetCurrency = isUnifiedCny ? unified.budgetConvertedFrom ?? "CNY" : activeView;

  const monthlySubSummary = subscriptions && subscriptions.length > 0
    ? estimateMonthlySubscriptionsCny(subscriptions, bill.today, usdRate)
    : null;
  const hasAnyActivity = isPartial || displayCost !== null || displayCash !== null || displayBudgetMinor !== null || (monthlySubSummary?.counted ?? 0) > 0;

  return <section className="panel ledger-panel" aria-label="花费和预算">
    <div className="panel-header">
      <div>
        <h2><WalletCards size={19} aria-hidden="true" />{home ? "本月账单与续费" : `${bill.month} 花费与预算`}</h2>
        <p>{bill.start} 至 {bill.end} · 人民币优先口径</p>
      </div>
      <div className="finance-toolbar">
        {home && <Link className="text-link" href="/finance">查看月账单 →</Link>}
        {onBudget && (
          <button
            type="button"
            className={`button small${displayBudgetMinor === null ? " primary" : ""}`}
            onClick={() => onBudget(editTargetCurrency)}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            {displayBudgetMinor === null ? "设置月预算" : "调整预算"}
          </button>
        )}
      </div>
    </div>

    <div className="finance-card" data-ag-spotlight="">
      <div className="finance-card-head">
        <div className="finance-toolbar">
          {!home && hasForeign ? (
            <div className="ledger-controls" role="group" aria-label="汇总币种视角">
              <button type="button" aria-pressed={isUnifiedCny} onClick={() => setView(CNY_TOTAL_VIEW)}>
                折合人民币（¥）
              </button>
              {allCurrencyCodes.map((code) => (
                <button type="button" key={code} aria-pressed={activeView === code} onClick={() => setView(code)}>
                  {code === "CNY" ? "仅人民币" : `仅 ${code}`}
                </button>
              ))}
            </div>
          ) : (
            <h3>{hidden ? "人民币口径" : home && hasForeign ? `折合人民币（参考汇率 1 USD ≈ ¥${usdRate}）` : "人民币（CNY ¥）"}</h3>
          )}
          {!home && hasForeign && isUnifiedCny && (
            draft !== null ? (
              <div className="finance-fx-edit">
                <label>1 USD = <input type="number" min="4" max="12" step="any" aria-label="个人参考汇率"
                  value={draft} disabled={saving} onChange={e => setDraft(e.target.value)} /> CNY</label>
                <button type="button" className="button small" disabled={saving} onClick={() => void saveRate(Number(draft))}>保存</button>
                <button type="button" className="button small" disabled={saving} onClick={() => void saveRate(DEFAULT_USD_TO_CNY)}>恢复默认</button>
                <button type="button" className="button small" disabled={saving} onClick={() => setDraft(null)}>取消</button>
                {rateError && <span role="alert">{rateError}</span>}
              </div>
            ) : (
              <button type="button" className="fx-pill" onClick={() => { setDraft(String(usdRate)); setRateError(""); }} title="修改个人账单和首页预算参考汇率">
                参考汇率 1 USD ≈ ¥{usdRate}
              </button>
            )
          )}
        </div>
        <div className="finance-toolbar">
          {inheritedFrom && (
            <span className="tag" title={`当前月未单独设预算，自动沿用 ${inheritedFrom} 月设置`}>
              沿用 {inheritedFrom} 预算
            </span>
          )}
          {isPartial && displayBudgetMinor !== null && (
            <span className="tag warn" title="部分账户或订阅缺少某天数据，已按当前记录估算进度">
              按已记录估算
            </span>
          )}
          <span className={`tag ${state === "over" ? "danger" : state === "near" || state === "limit" ? "warn" : state === "ok" ? "cyan" : ""}`}>
            {isPartial && state === "limit" ? "至少已达预算" : budgetStatus[state]}
          </span>
        </div>
      </div>

      {hasAnyActivity ? (
        <>
          <dl className="finance-amounts">
            <div>
              <dt>{isPartial ? "已记录花费" : "本月花费"}</dt>
              <dd>{displayMoney(displayCost)}</dd>
            </div>
            {!home && (
              <div>
                <dt>已登记实付</dt>
                <dd>{displayCash === null ? "未记账" : displayMoney(displayCash)}</dd>
              </div>
            )}
            <div>
              <dt>本月预算</dt>
              <dd>
                {onBudget ? (
                  <button
                    type="button"
                    className="inline-value"
                    aria-label={`编辑 ${editTargetCurrency} 预算`}
                    onClick={() => onBudget(editTargetCurrency)}
                  >
                    {budgetText}
                  </button>
                ) : budgetText}
              </dd>
            </div>
            <div>
              <dt>{remaining !== null && remaining < 0 ? "已超出预算" : "预计剩余"}</dt>
              <dd style={remaining !== null && remaining < 0 ? { color: "var(--red)" } : undefined}>
                {remaining === null ? "—" : displayMoney(Math.abs(remaining))}
              </dd>
            </div>
          </dl>

          {!hidden && ratio !== null && (
            <div className="budget-usage">
              <div className="finance-card-head">
                <span>预算使用率 {percentage.format(ratio)}{isPartial ? "（基于已记录花费）" : ""}</span>
                {!hidden && <span className="secondary-text">
                  {displayMoney(displayCost)} / {budgetText}
                </span>}
              </div>
              <div className="plan-bar" aria-hidden="true">
                <div
                  className={`plan-bar-fill${ratio > 1 ? " critical" : ratio >= 0.8 ? " warning" : ""}`}
                  style={{ width: `${Math.min(100, Math.max(0, ratio * 100))}%` }}
                />
              </div>
            </div>
          )}

          {!home && (
            <p className="secondary">
              API 实扣 {displayMoney(displayApi)}
              {" · "}
              本月已分摊订阅 {displayMoney(displaySubs)}
              {monthlySubSummary && monthlySubSummary.counted > 0 && (
                <>
                  {" · "}
                  当前在用订阅折合 <strong>{hidden ? amountMask : formatMoneyDisplay(minorToCost(monthlySubSummary.totalCnyMinor), "CNY")}/月</strong>
                </>
              )}
            </p>
          )}
        </>
      ) : (
        <p className="empty" style={{ paddingBlock: 18 }}>
          {home ? "本月还没有花费记录，可在月账单中设置预算或登记订阅。" : "本月暂无花费记录。你可以设置月预算，或在下方添加订阅来追踪每月支出。"}
        </p>
      )}
    </div>

    {!home && isPartial && <p className="finance-note">部分费用存在缺口（已按当前记录估算进度），可在下方「使用成本明细」查看缺失日期。</p>}
    {!home && bill.rows.some((row) => row.untracked) && <p className="finance-note">汇总不含未同步实际扣款的账户，详情见「使用成本明细」。</p>}
    {children}
  </section>;
}
