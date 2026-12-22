import type { Sub2ApiUsage as Usage } from "@/lib/types";
import { formatUsageCost, formatUsageCount } from "@/lib/usage-format";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";

function money(value: number | null | undefined, currency: string | null | undefined): string {
  if (value == null || !currency) return "未知";
  return `${currency} ${formatUsageCost(value)}`;
}

function count(value: number | null | undefined): string {
  return value == null ? "未知" : formatUsageCount(value);
}

export function Sub2ApiUsage({ usage, balanceOnly = false }: { usage: Usage | null; balanceOnly?: boolean }) {
  const snapshot = usage?.snapshot;
  const hidden = useAmountsHidden();
  const display = (value?: number | null) => hidden && value != null ? amountMask : money(value, snapshot?.currency);
  return <dl className="resource-metrics">
    <div><dt>钱包余额</dt><dd>{display(snapshot?.walletBalance)}</dd></div>
    {!balanceOnly && <div><dt>{usage?.status === "error" ? "上次同步时的当日实扣" : "今日实扣（站点）"}</dt><dd>{display(snapshot?.today?.actualCost)}</dd></div>}
  </dl>;
}

export function Sub2ApiDetails({ usage }: { usage: Usage | null }) {
  const hidden = useAmountsHidden();
  const display = (value?: number | null) => hidden && value != null ? amountMask : money(value, usage?.snapshot?.currency);
  const snapshot = usage?.snapshot;
  if (!snapshot) return <p className="secondary-text">暂无用量明细</p>;
  const today = snapshot?.today;
  const total = snapshot?.total;
  return <>
    <dl className="usage-details">
      {today && <div><dt>Key 当日</dt><dd>{count(today.requests)} 次 · {count(today.tokens)} Tokens</dd></div>}
      {total && <div><dt>Key 累计</dt><dd>{count(total.requests)} 次 · {count(total.tokens)} Tokens · {display(total.actualCost)}</dd></div>}
    </dl>
    {snapshot.days.length > 0 && <div className="sub2api-history">
      <div className="table-wrap"><table>
        <thead><tr><th>站点日期</th><th>请求数</th><th>Tokens</th><th>实扣</th></tr></thead>
        <tbody>{snapshot.days.map((day) => <tr key={day.date}>
          <td>{day.date}</td><td>{count(day.requests)}</td><td>{count(day.tokens)}</td><td>{display(day.actualCost)}</td>
        </tr>)}</tbody>
      </table></div>
    </div>}
  </>;
}
