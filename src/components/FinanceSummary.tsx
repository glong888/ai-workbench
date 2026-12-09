"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import {
  DEFAULT_USD_TO_CNY,
  budgetMetrics,
  estimateMonthlySubscriptionsCny,
  formatMoneyDisplay,
  minorToCost,
  toCnyRate,
  type MonthBill,
} from "@/lib/finance";
import type { Subscription } from "@/lib/types";

const budgetStatus = { unset: "未设预算", unknown: "待同步", ok: "预算内", near: "接近预算", limit: "已达预算", over: "已超预算" };
const percentage = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const CNY_TOTAL_VIEW = "__CNY_TOTAL__";

function resolveBudgetFor(bill: MonthBill, currency: string): { limitMinor: number | null; inheritedFrom: string | null } {
  const explicit = bill.currencies.find((row) => row.currency === currency && row.budgetMinor !== null);
  if (explicit && explicit.budgetMinor !== null) return { limitMinor: explicit.budgetMinor, inheritedFrom: null };
  const inherited = bill.inheritedBudgets?.find((b) => b.currency === currency);
  if (inherited) return { limitMinor: inherited.limitMinor, inheritedFrom: inherited.fromMonth };
  return { limitMinor: null, inheritedFrom: null };
}

function buildUnifiedCnySummary(bill: MonthBill, usdRate: number) {
  let api: number | null = null;
  let subscriptions: number | null = null;
  let cash: number | null = null;
  let partial = bill.rows.some((row) => !row.untracked && row.gap !== "");
  let hasConvertedForeign = false;

  for (const row of bill.currencies) {
    const rate = toCnyRate(row.currency, usdRate);
    if (rate === null) {
      partial = true;
      continue;
    }
    if (row.currency !== "CNY") hasConvertedForeign = true;
    if (row.api !== null) api = (api ?? 0) + Math.round(row.api * rate);
    if (row.subscriptions !== null) subscriptions = (subscriptions ?? 0) + Math.round(row.subscriptions * rate);
    if (row.cash !== null) cash = (cash ?? 0) + Math.round(row.cash * rate);
    if (row.partial) partial = true;
  }

  const cost = api === null && subscriptions === null ? null : (api ?? 0) + (subscriptions ?? 0);
  const directBudget = resolveBudgetFor(bill, "CNY");
  let budgetMinor = directBudget.limitMinor;
  let inheritedFrom = directBudget.inheritedFrom;
  let budgetConvertedFrom: string | null = null;

  if (budgetMinor === null) {
    // If only a foreign currency budget exists, fold it into CNY view so progress still displays.
    const explicitForeign = bill.currencies.find((r) => r.currency !== "CNY" && r.budgetMinor !== null);
    const inheritedForeign = bill.inheritedBudgets?.find((b) => b.currency !== "CNY");
    const foreignCode = explicitForeign?.currency ?? inheritedForeign?.currency ?? null;
    const foreignMinor = explicitForeign?.budgetMinor ?? inheritedForeign?.limitMinor ?? null;
    if (foreignCode && foreignMinor !== null) {
      const rate = toCnyRate(foreignCode, usdRate);
      if (rate !== null) {
        budgetMinor = Math.round(foreignMinor * rate);
        budgetConvertedFrom = foreignCode;
        inheritedFrom = explicitForeign ? null : (inheritedForeign?.fromMonth ?? null);
      }
    }
  }

  return {
    currency: "CNY",
    api,
    subscriptions,
    cost,
    cash,
    budgetMinor,
    inheritedFrom,
    budgetConvertedFrom,
    partial,
    hasConvertedForeign,
  };
}

export function FinanceSummary({ bill, subscriptions, home = false, onBudget, children }: {
  bill: MonthBill;
  subscriptions?: Subscription[];
  home?: boolean;
  onBudget?: (currency: string, limit: number | null, inheritedFrom?: string | null) => void;
  children?: ReactNode;
}) {
  const [view, setView] = useState("");
  const [usdRate, setUsdRate] = useState(DEFAULT_USD_TO_CNY);
  const [editingRate, setEditingRate] = useState(false);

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
  const budgetText = displayBudgetMinor !== null ? formatMoneyDisplay(minorToCost(displayBudgetMinor), displayCurrency) : "未设置";
  const editTargetCurrency = isUnifiedCny ? "CNY" : activeView;
  const editTargetBudget = resolveBudgetFor(bill, editTargetCurrency);

  const monthlySubSummary = subscriptions && subscriptions.length > 0
    ? estimateMonthlySubscriptionsCny(subscriptions, bill.today, usdRate)
    : null;
  const hasAnyActivity = isPartial || displayCost !== null || displayCash !== null || displayBudgetMinor !== null || (monthlySubSummary?.counted ?? 0) > 0;

  return <section className="panel ledger-panel" aria-label="花费和预算">
    <div className="panel-header">
      <div>
        <h2>{home ? "本月账单与续费" : "本月花费与预算"}</h2>
        <p>{bill.start} 至 {bill.end} · 人民币优先口径</p>
      </div>
      <div className="finance-toolbar">
        {home && <Link className="text-link" href="/finance">查看月账单 →</Link>}
        {onBudget && (
          <button
            type="button"
            className={`button small${displayBudgetMinor === null ? " primary" : ""}`}
            onClick={() => onBudget(editTargetCurrency, editTargetBudget.limitMinor, editTargetBudget.inheritedFrom)}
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
            <h3>{home && hasForeign ? `折合人民币（参考汇率 1 USD ≈ ¥${usdRate}）` : "人民币（CNY ¥）"}</h3>
          )}
          {!home && hasForeign && isUnifiedCny && (
            editingRate ? (
              <label className="finance-fx-edit">
                <span>1 USD =</span>
                <input
                  type="number"
                  step="0.05"
                  min="4"
                  max="12"
                  value={usdRate}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    if (Number.isFinite(next) && next >= 4 && next <= 12) setUsdRate(next);
                  }}
                  onBlur={() => setEditingRate(false)}
                />
                <span>CNY</span>
              </label>
            ) : (
              <button type="button" className="fx-pill" onClick={() => setEditingRate(true)} title="点击调整折算参考汇率">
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
            {budgetStatus[state]}
          </span>
        </div>
      </div>

      {hasAnyActivity ? (
        <>
          <dl className="finance-amounts">
            <div>
              <dt>{isPartial ? "已记录花费" : "本月花费"}</dt>
              <dd>{formatMoneyDisplay(displayCost, displayCurrency)}</dd>
            </div>
            {!home && (
              <div>
                <dt>已登记实付</dt>
                <dd>{displayCash === null ? "未记账" : formatMoneyDisplay(displayCash, displayCurrency)}</dd>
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
                    onClick={() => onBudget(editTargetCurrency, editTargetBudget.limitMinor, editTargetBudget.inheritedFrom)}
                  >
                    {budgetText}
                  </button>
                ) : budgetText}
              </dd>
            </div>
            <div>
              <dt>{remaining !== null && remaining < 0 ? "已超出预算" : "预计剩余"}</dt>
              <dd style={remaining !== null && remaining < 0 ? { color: "var(--red)" } : undefined}>
                {remaining === null ? "—" : formatMoneyDisplay(Math.abs(remaining), displayCurrency)}
              </dd>
            </div>
          </dl>

          {ratio !== null && (
            <div className="budget-usage">
              <div className="finance-card-head">
                <span>预算使用率 {percentage.format(ratio)}{isPartial ? "（基于已记录花费）" : ""}</span>
                <span className="secondary-text">
                  {formatMoneyDisplay(displayCost, displayCurrency)} / {budgetText}
                </span>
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
              API 实扣 {formatMoneyDisplay(displayApi, displayCurrency)}
              {" · "}
              本月已分摊订阅 {formatMoneyDisplay(displaySubs, displayCurrency)}
              {monthlySubSummary && monthlySubSummary.counted > 0 && (
                <>
                  {" · "}
                  在用订阅折合 <strong>{formatMoneyDisplay(minorToCost(monthlySubSummary.totalCnyMinor), "CNY")}/月</strong>
                </>
              )}
            </p>
          )}
        </>
      ) : (
        <p className="empty" style={{ paddingBlock: 18 }}>
          本月还没有订阅或花费记录。先点右上角「设置月预算」定一个人民币月度目标，或在下方登记常用 AI 订阅即可自动追踪。
        </p>
      )}
    </div>

    {!home && isPartial && <p className="finance-note">部分费用存在缺口（已按当前记录估算进度），可在下方「使用成本明细」查看缺失日期。</p>}
    {!home && bill.rows.some((row) => row.untracked) && <p className="finance-note">汇总不含未同步实际扣款的账户，详情见「使用成本明细」。</p>}
    {children}
  </section>;
}
