import { getDb } from "@/db/client";
import { readRelayBillingDays } from "@/db/usage-analytics";
import { currencyCode, minorToCost, relayBillingCurrency, summarizeBill, type CashEntry, type CostRow, type MonthBill } from "@/lib/finance";
import { dailyCharge, subscriptionCycleStart } from "@/lib/team-spend";
import { usageDates, usageRange } from "@/lib/usage-analytics";

type Terms = { effective_on: string; price_minor: number | null; currency: string; billing_cycle: string; auto_renew: number; renew_date: string | null; included_account_id: number | null };
type RankedRow = Omit<CostRow, "gap"> & { reasons: Set<string> };
const finishRows = (rows: Map<string, RankedRow>): CostRow[] => [...rows.values()].map(({ reasons, ...row }) => ({ ...row, gap: [...reasons].join("、") }));

function addDay(rows: Map<string, RankedRow>, source: Omit<CostRow, "amount" | "dates" | "gap">, date: string, amount: number | null, reason = "") {
  const key = `${source.kind}:${source.key}:${source.currency ?? "unknown"}`;
  const row = rows.get(key) ?? { ...source, key, amount: null, dates: [], reasons: new Set<string>() };
  if (amount !== null) row.amount = (row.amount ?? 0) + amount;
  if (reason) {
    row.dates.push(date);
    row.reasons.add(reason);
  }
  rows.set(key, row);
}

export function readSubscriptionCosts(start: string, end: string) {
  const db = getDb();
  const dates = usageDates(start, end);
  const rows = new Map<string, RankedRow>();
  const included = new Map<number, Set<string>>();
  const subscriptions = db.prepare(`SELECT id, name, billing_start, date(created_at, '+8 hours') AS created_on, date(archived_at, '+8 hours') AS archived_on
    FROM subscriptions WHERE archived_at IS NULL OR date(archived_at, '+8 hours') > ? ORDER BY id`).all(start);
  const initialTerms = db.prepare("SELECT * FROM subscription_initial_terms WHERE subscription_id = ?");
  const readPauses = db.prepare(`SELECT paused_on, resumed_on FROM subscription_pauses
    WHERE subscription_id = ? AND paused_on <= ? AND resumed_on > ?`);
  const readTerms = db.prepare(`SELECT * FROM subscription_terms WHERE subscription_id = ? AND effective_on <= ?
    ORDER BY effective_on DESC`);
  for (const sub of subscriptions) {
    const createdOn = String(sub.created_on);
    const terms = readTerms.all(sub.id, end) as unknown as Terms[];
    const pauses = readPauses.all(sub.id, end, start);
    const recordedAtCreation = initialTerms.get(sub.id) as unknown as Omit<Terms, "effective_on"> | undefined;
    const activeSince = sub.billing_start ? String(sub.billing_start) : recordedAtCreation
      ? subscriptionCycleStart(createdOn, recordedAtCreation.billing_cycle, Boolean(recordedAtCreation.auto_renew), recordedAtCreation.renew_date)
      : createdOn;
    const source = { key: String(sub.id), title: String(sub.name), kind: "subscription" as const, subscriptionId: Number(sub.id) };
    for (const day of dates) {
      if (day < activeSince || (sub.archived_on && day >= String(sub.archived_on))) continue;
      if (pauses.some((p) => day >= String(p.paused_on) && day < String(p.resumed_on))) continue;
      const term = day < createdOn ? recordedAtCreation : terms.find((entry) => entry.effective_on <= day);
      if (!term) {
        addDay(rows, { ...source, currency: null }, day, null, "历史价格或账期未记录");
        continue;
      }
      if (!term.auto_renew && term.renew_date && day > term.renew_date) continue;
      if (term.included_account_id !== null) {
        const covered = included.get(term.included_account_id) ?? new Set<string>();
        covered.add(day);
        included.set(term.included_account_id, covered);
      }
      const currency = currencyCode(term.currency);
      const price = term.price_minor === null ? null : minorToCost(term.price_minor);
      const cycle = term.billing_cycle;
      if (currency && price !== null && Number.isSafeInteger(price) && price >= 0
        && (cycle === "monthly" || cycle === "yearly")) {
        addDay(rows, { ...source, currency }, day, dailyCharge(cycle, price, day));
      } else addDay(rows, { ...source, currency }, day, null, "缺少金额、币种或可核实的账期");
    }
  }
  return { rows: finishRows(rows), included };
}

function readCosts(start: string, end: string): CostRow[] {
  const db = getDb();
  const dates = usageDates(start, end);
  const rows = new Map<string, RankedRow>();
  const { rows: subscriptions, included } = readSubscriptionCosts(start, end);
  const accounts = db.prepare(`SELECT id, name, adapter,
      date(created_at, '+8 hours') AS created_on,
      date(archived_at, '+8 hours') AS archived_on,
      (SELECT MIN(usage_date) FROM usage_daily_sub2api WHERE account_id = accounts.id) AS first_date
    FROM accounts WHERE adapter IN ('sub2api', 'newapi', 'oneapi', 'manual') OR EXISTS (
      SELECT 1 FROM usage_daily_sub2api WHERE account_id = accounts.id AND usage_date BETWEEN ? AND ?
    ) ORDER BY id`).all(start, end);
  const records = new Map<number, Map<string, ReturnType<typeof readRelayBillingDays>[number]>>();
  for (const row of readRelayBillingDays(start, end)) {
    const id = Number(row.account_id);
    const daysByDate = records.get(id) ?? new Map();
    daysByDate.set(String(row.usage_date), row);
    records.set(id, daysByDate);
  }
  for (const account of accounts) {
    const source = { key: String(account.id), title: String(account.name), kind: "api" as const };
    const actual = records.get(Number(account.id));
    const covered = included.get(Number(account.id));
    const createdOn = String(account.created_on);
    const firstDate = account.first_date == null ? null : String(account.first_date);
    const trackedFrom = firstDate && firstDate < createdOn ? firstDate : createdOn;
    const isTrackedSource = account.adapter === "sub2api" || actual !== undefined;
    for (const day of dates) {
      if (covered?.has(day)) continue;
      const record = actual?.get(day);
      if (!record && account.archived_on && day > String(account.archived_on)) continue;
      if (!record && trackedFrom > end) continue;
      if (!record && !isTrackedSource && day < createdOn) continue;
      const currency = relayBillingCurrency(record?.currency as string | null | undefined);
      const amount = record && currency ? record.actual_cost as number | null : null;
      const reason = amount !== null ? "" : !record && day < trackedFrom ? "未接入且无历史记录" :
        record ? "缺少实扣或币种" : isTrackedSource ? "缺少账户日记录" : "该来源未同步实际扣款";
      addDay(rows, { ...source, currency, ...(!isTrackedSource ? { untracked: true } : {}) }, day, amount, reason);
    }
  }

  return [...subscriptions, ...finishRows(rows)];
}

export function readMonthBill(month: string, today: string): MonthBill {
  const { start, end } = usageRange("month", `${month}-01`, today);
  const db = getDb();
  const cash = db.prepare(`SELECT id, paid_on AS paidOn, title, kind, currency, amount_minor AS amountMinor, subscription_id AS subscriptionId FROM cash_entries
    WHERE paid_on BETWEEN ? AND ? ORDER BY paid_on DESC, id DESC`).all(start, end) as unknown as CashEntry[];
  const budgets = db.prepare(`SELECT currency, limit_minor AS limitMinor FROM monthly_budgets b WHERE month = ?
    AND NOT EXISTS (SELECT 1 FROM budget_exclusions x WHERE x.month = b.month AND x.currency = b.currency)`).all(month)
    .map(({ currency, limitMinor }) => ({ currency: String(currency), limitMinor: Number(limitMinor) }));
  const explicitCurrencies = new Set(budgets.map((b) => b.currency));
  const priorRows = db.prepare(`
    SELECT b.currency, b.limit_minor AS limitMinor, b.month AS fromMonth
    FROM monthly_budgets b
    INNER JOIN (
      SELECT currency, MAX(month) AS max_month
      FROM monthly_budgets
      WHERE month < ?
      GROUP BY currency
    ) latest ON latest.currency = b.currency AND latest.max_month = b.month
    WHERE NOT EXISTS (
      SELECT 1 FROM budget_exclusions x WHERE x.currency = b.currency
        AND x.month BETWEEN b.month AND ? AND (x.stop_inheritance = 1 OR x.month = ?)
    )
    ORDER BY b.currency
  `).all(month, month, month);
  const inheritedBudgets = priorRows
    .map((row) => ({ currency: String(row.currency), limitMinor: Number(row.limitMinor), fromMonth: String(row.fromMonth) }))
    .filter((row) => !explicitCurrencies.has(row.currency));
  const rows = readCosts(start, end);
  const rate = Number(db.prepare("SELECT value FROM settings WHERE key = 'usdRate'").get()?.value);
  return {
    ...(rate >= 4 && rate <= 12 ? { usdRate: rate } : {}),
    month, today, start, end, rows,
    currencies: summarizeBill(rows, cash, budgets),
    cash,
    ...(inheritedBudgets.length > 0 ? { inheritedBudgets } : {}),
  };
}

export function setMonthlyBudget(month: string, currency: string, limit: number | null, clearInherited = false) {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    if (limit === null) {
      // A skipped explicit budget still supplies the following month's default.
      db.prepare(`INSERT INTO budget_exclusions(month, currency, stop_inheritance) VALUES (?, ?, ?)
        ON CONFLICT(currency, month) DO UPDATE SET stop_inheritance = excluded.stop_inheritance`)
        .run(month, currency, Number(clearInherited));
    } else {
      db.prepare("DELETE FROM budget_exclusions WHERE month = ? AND currency = ?").run(month, currency);
      db.prepare(`INSERT INTO monthly_budgets VALUES (?, ?, ?)
        ON CONFLICT(month, currency) DO UPDATE SET limit_minor = excluded.limit_minor`).run(month, currency, limit);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function saveCashEntry(entry: Omit<CashEntry, "id">, id?: number, requestId?: string): boolean {
  const db = getDb();
  const canLink = entry.kind === "subscription" || entry.kind === "refund";
  if (entry.subscriptionId != null && !canLink) throw new Error("仅订阅扣款或退款可关联订阅");
  const values = [entry.paidOn, entry.kind, entry.title, entry.currency, entry.amountMinor] as const;
  const linked = entry.subscriptionId ?? null;
  try {
    if (id === undefined) {
      db.prepare(`INSERT INTO cash_entries(paid_on, kind, title, currency, amount_minor, subscription_id, creation_request)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(creation_request) DO NOTHING`).run(...values, linked, requestId ?? null);
      return true;
    }
    return Boolean(db.prepare(`UPDATE cash_entries SET paid_on = ?, kind = ?, title = ?, currency = ?, amount_minor = ?,
      subscription_id = CASE WHEN ? THEN subscription_id ELSE ? END WHERE id = ?`)
      .run(...values, Number(canLink && entry.subscriptionId === undefined), linked, id).changes);
  } catch (error) {
    if (error instanceof Error && error.message === "FOREIGN KEY constraint failed") throw new Error("关联的订阅不存在");
    throw error;
  }
}

export function removeCashEntry(id: number): boolean {
  return Boolean(getDb().prepare("DELETE FROM cash_entries WHERE id = ?").run(id).changes);
}
