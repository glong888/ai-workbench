import { useMemo } from "react";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import type { AnalyticsDay, UsageMetric } from "@/lib/usage-analytics";
import { summarizeModelEfficiency, tokenFields } from "@/lib/usage-efficiency";
import { formatUsageCost, formatUsageCount } from "@/lib/usage-format";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import styles from "./ModelEfficiency.module.css";

const counts = new Intl.NumberFormat("zh-CN");
const ratios = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const preciseCost = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 8 });
const metricLabels = { tokens: "总 Tokens", requests: "请求数", actualCost: "实扣" };

type Model = ReturnType<typeof summarizeModelEfficiency>["models"][number];

function ratioLabel(value: number) {
  if (value > 0 && value < 0.01) return "< 0.01";
  return value >= 10_000 ? formatUsageCount(value) : ratios.format(value);
}

function sampleLabel(sample: Model["perRequest"], verifiedDays: number, zeroReason: string) {
  const { pairedDays, missingDays, zeroDenominatorDays } = sample;
  const labels = [`配对 ${pairedDays} / ${verifiedDays} 天`];
  if (missingDays > 0) labels.push(`缺字段 ${missingDays} 天`);
  if (zeroDenominatorDays > 0) labels.push(`${zeroReason} ${zeroDenominatorDays} 天`);
  return labels.join(" · ");
}

function ModelRow({ model, verifiedDays, showBreakdown, costMetricLabel }: { model: Model; verifiedDays: number; showBreakdown: boolean; costMetricLabel: string }) {
  const hidden = useAmountsHidden();
  const { perRequest, perMillion, unpairedCurrencyDays } = model;
  return <li className={styles.row}>
    <div className={styles.modelHeading}>
      <h3>{model.model}</h3><span>已核对日期中有该模型记录 {model.reportedDays} 天</span>
    </div>
    <dl className={styles.metrics}>
      <div><dt>请求数</dt><dd title={model.requests === null ? undefined : counts.format(model.requests)}>{model.requests === null ? "无完整数据" : formatUsageCount(model.requests)}</dd></div>
      <div><dt>总 Tokens</dt><dd title={model.tokens === null ? undefined : counts.format(model.tokens)}>{model.tokens === null ? "无完整数据" : formatUsageCount(model.tokens)}</dd></div>
      <div><dt>模型{costMetricLabel}</dt><dd>{model.costs.length ? model.costs.map(([currency, amount]) =>
        <span key={currency} title={hidden ? undefined : `${currency} ${preciseCost.format(amount / SUB2API_MONEY_SCALE)}`}>{hidden ? amountMask : `${model.costIncomplete ? "至少 " : ""}${currency} ${formatUsageCost(amount)}`}</span>) : "无数据"}</dd></div>
      <div className={styles.ratio}>
        <dt>每请求 Tokens</dt>
        <dd>{perRequest.value === null ? "无有效配对" : ratioLabel(perRequest.value)}
          <small>{sampleLabel(perRequest, verifiedDays, "零请求排除")}</small>
        </dd>
      </div>
      <div className={styles.ratio}>
        <dt>每百万 Tokens 观测{costMetricLabel}</dt>
        <dd>{perMillion.length ? perMillion.map((sample) =>
          <div className={styles.costSample} key={sample.currency}>
            <span>{hidden && sample.value !== null ? amountMask : <>{sample.currency} {sample.value === null
              ? (sample.pairedDays ? `净${costMetricLabel}不大于零` : "无有效配对")
              : ratioLabel(sample.value)}</>}</span>
            <small>{sampleLabel(sample, verifiedDays, "零 Tokens 排除")} · {sample.currency} 记录 {sample.reportedDays} 天
              {sample.negativeDays > 0 && ` · 含负${costMetricLabel} ${sample.negativeDays} 天`}</small>
          </div>) : "无有效币种"}
          {unpairedCurrencyDays > 0 && <small>币种缺失或不一致，排除 {unpairedCurrencyDays} 天</small>}
        </dd>
      </div>
    </dl>
    <details className={styles.breakdown} open={showBreakdown}>
      <summary>查看 Tokens 分项<span className={styles.screenReader}> · {model.model}</span></summary>
      <dl className={styles.fields}>
        {model.tokenBreakdown.map(({ field, value, reported }) => <div key={field}>
          <dt>{tokenFields[field]}</dt>
          <dd title={value === null ? undefined : counts.format(value)}>{value === null ? "无数据" : formatUsageCount(value)}<small>字段已报告 {reported} / {model.reportedDays} 天</small></dd>
        </div>)}
      </dl>
    </details>
  </li>;
}

export function ModelEfficiency({ days, selected, metric, currency, costMetricLabel = "实扣", isEstimatedCost = false, clear }: {
  days: AnalyticsDay[];
  selected: string | null;
  metric: UsageMetric;
  currency: string;
  costMetricLabel?: string;
  isEstimatedCost?: boolean;
  clear: () => void;
}) {
  const { models, verifiedDays, attemptedDays, uncheckedDays } = useMemo(() =>
    summarizeModelEfficiency(selected ? days.filter(({ date }) => date === selected) : days), [days, selected]);
  const dayCount = verifiedDays + attemptedDays + uncheckedDays;
  const sortValue = (model: Model) => metric === "actualCost"
    ? model.costs.find(([unit]) => unit === currency)?.[1] ?? -Infinity
    : model[metric] ?? -Infinity;
  const rows = [...models].sort((a, b) => sortValue(b) - sortValue(a) || a.model.localeCompare(b.model));
  const orderLabel = metric === "actualCost" && currency ? `${currency} ${costMetricLabel}` : metric === "actualCost" ? costMetricLabel : metricLabels[metric];
  const emptyText = !dayCount ? "该时段没有同步到日用量记录"
    : !verifiedDays ? "该时段没有已核对的模型明细"
    : "已核对的日期未报告模型用量";

  return <section className="analytics-section" aria-labelledby="models-heading">
    <div className="analytics-heading">
      <div>
        <h2 id="models-heading">{selected ? `${selected} 模型用量与效率` : "周期模型用量与效率"}</h2>
        <p>模型明细已核对 {verifiedDays} / {dayCount} 个有记录日期
          {attemptedDays > 0 && ` · 已尝试但未取得有效明细 ${attemptedDays} 天`}
          {uncheckedDays > 0 && ` · 尚未核对 ${uncheckedDays} 天`}
          {rows.length > 0 && ` · 按${orderLabel}排序`}</p>
      </div>
      {selected && <button className="button small" onClick={clear}>返回周期</button>}
    </div>
    {rows.length ? <>
      <p className={styles.help}>
        {isEstimatedCost
          ? `配对天数以账户已核对的日期为参照。模型未出现在已核对日时，该日不计入该模型的样本。模型${costMetricLabel}仅供参考，不计入中转站 API 实扣。`
          : "配对天数以账户已核对的日期为参照。模型未出现在已核对日时，该日不计入该模型的样本。模型实扣由站点报告，可能与账户汇总存在差额。"}
      </p>
      <ol className={styles.list} role="list">{rows.map((model) =>
        <ModelRow key={model.model} model={model} verifiedDays={verifiedDays} showBreakdown={selected !== null} costMetricLabel={costMetricLabel} />)}</ol>
    </> : <p className="empty">{emptyText}</p>}
  </section>;
}
