import { quotaIsStale, type QuotaReport } from "@/lib/codex-connector";
import { WeeklyQuotaReset } from "@/components/WeeklyQuotaReset";
import { useAmountsHidden } from "@/components/HomePrivacy";

const beijingTime = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short" });
const shortResetTime = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const formatQuotaTime = (value: string) => beijingTime.format(new Date(value));

function formatWindowLabel(duration: number | null, index: number, compact: boolean) {
  if (duration === 10_080) return compact ? "周额度" : "7 天窗口";
  if (duration && duration % 60 === 0) return compact ? `${duration / 60} 小时额度` : `${duration / 60} 小时窗口`;
  if (duration) return compact ? `${duration} 分钟额度` : `${duration} 分钟窗口`;
  return `窗口 ${index + 1}`;
}

export function CodexQuota({
  report,
  now,
  showWeeklyReset = false,
  barStyle = false,
}: {
  report: QuotaReport;
  now: number;
  showWeeklyReset?: boolean;
  barStyle?: boolean;
}) {
  const { quota, sampledAt } = report;
  const hidden = useAmountsHidden();
  const stale = quotaIsStale(sampledAt, now);
  const credits = quota.credits?.unlimited ? "无限额" : quota.credits?.balance ?? "未知";

  const creditsNumber = Number(quota.credits?.balance);
  const hasMeaningfulCredits = Boolean(quota.credits?.unlimited) || (Number.isFinite(creditsNumber) && creditsNumber > 0);
  const creditsLabel = quota.credits?.unlimited ? "无限额" : hasMeaningfulCredits ? `${quota.credits?.balance} 积分` : null;

  if (barStyle) {
    return <>
      {!quota.limits.length ? (
        <p className="resource-sub">当前额度未知</p>
      ) : (
        <div className="resource-windows">
          {quota.limits.map(({ id, primary, secondary }) => (
            <div className="codex-quota-group" key={id}>
              {id !== "codex" && <div className="resource-sub">{id}</div>}
              {[primary, secondary].map((window, index) => {
                if (!window) return null;
                const used = quotaIsStale(sampledAt, now, window.resetAt) ? null : window.usedPercent;
                const remaining = used === null ? null : Math.max(0, Number((100 - used).toFixed(2)));
                const tone = remaining === null ? "" : remaining <= 10 ? " critical" : remaining <= 30 ? " warning" : "";
                const label = formatWindowLabel(window.durationMinutes, index, true);
                const resetLabel = window.resetAt
                  ? `${shortResetTime.format(new Date(window.resetAt))} ${Date.parse(window.resetAt) <= now ? "已过重置时间" : "重置"}`
                  : "重置时间未知";
                return (
                  <div className="plan-row" key={index}>
                    <div className="plan-row-head">
                      <span className="plan-label">{label}</span>
                      <strong className={`plan-percent${tone}`}>
                        {remaining === null ? "未知" : `剩 ${remaining.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}%`}
                      </strong>
                    </div>
                    {remaining !== null && (
                      <div className="plan-bar" aria-hidden="true">
                        <div className={`plan-bar-fill${tone}`} style={{ width: `${Math.min(100, remaining)}%` }} />
                      </div>
                    )}
                    {showWeeklyReset && window.durationMinutes === 10_080 ? (
                      <WeeklyQuotaReset resetAt={window.resetAt} remaining={remaining} sampledAt={sampledAt} now={now} />
                    ) : (
                      <span className="plan-row-foot">{resetLabel}</span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      <div className="resource-footer">
        <span className={`resource-status${stale ? " stale" : ""}`}>
          {stale ? "快照已过期 · " : "采样于 "}
          <time dateTime={sampledAt}>{formatQuotaTime(sampledAt)}</time>
        </span>
        <span>{quota.plan === "plus" ? "Plus" : "Codex"}{!hidden && !stale && creditsLabel ? ` · ${creditsLabel}` : ""}</span>
      </div>
    </>;
  }

  return <>
    <p className="resource-sub">{stale && "快照已过期 · "}上次采样 <time dateTime={sampledAt}>{formatQuotaTime(sampledAt)}</time>（北京时间）</p>
    <p className="resource-sub">套餐 {quota.plan === "plus" ? "Plus" : "未知"} · 用量积分 {stale ? "未知" : credits}</p>
    {!quota.limits.length && <p className="resource-sub">当前额度未知</p>}
    {quota.limits.map(({ id, primary, secondary }) => <div className="codex-quota-group" key={id}>
      {id !== "codex" && <p className="resource-sub">{id}</p>}
      <dl className="resource-metrics">
        {[primary, secondary].map((window, index) => {
          if (!window) return null;
          const used = quotaIsStale(sampledAt, now, window.resetAt) ? null : window.usedPercent;
          const duration = window.durationMinutes;
          const label = formatWindowLabel(duration, index, false);
          return <div key={index}><dt>{label}</dt><dd>{used === null ? "未知" : `剩余 ${Number((100 - used).toFixed(2))}%`}
             {showWeeklyReset && duration === 10_080
               ? <WeeklyQuotaReset resetAt={window.resetAt} remaining={used === null ? null : 100 - used} sampledAt={sampledAt} now={now} />
               : <div className="resource-sub">{window.resetAt ? `${formatQuotaTime(window.resetAt)} ${Date.parse(window.resetAt) <= now ? "已过重置时间" : "重置"}` : "重置时间未知"}</div>}
          </dd></div>;
        })}
      </dl>
    </div>)}
  </>;
}
