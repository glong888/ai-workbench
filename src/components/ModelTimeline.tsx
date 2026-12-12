"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, CalendarDays, ChevronDown, Search } from "lucide-react";
import { contextSize, timestamp, tokenPrice } from "@/components/RadarDetails";
import {
  BOARD_SOURCES, LEADERBOARD_CATEGORIES, LEADERBOARD_CATEGORY_META, isChineseModel,
  type BoardProvider, type LeaderboardCategory, type ModelReleaseGroup, type RadarSyncStatus,
} from "@/lib/ai-radar";
import { dayDifference, freeTokens, relativeDay, releaseStartDay, shanghaiDay, shanghaiTime, shiftDay } from "@/lib/model-timeline";
import s from "@/app/(workbench)/discover/radar.module.css";

export interface ReleaseRank {
  category: LeaderboardCategory;
  provider: BoardProvider;
  modelId: string;
  modelKey: string;
  rank: number;
  selected: boolean;
}

const ranges = [[7, "近 7 天"], [30, "近 30 天"], [0, "近两个月"]] as const;
const weekday = new Intl.DateTimeFormat("zh-CN", { weekday: "short", timeZone: "Asia/Shanghai" });

function Release({ model, ranks, freeOnly }: { model: ModelReleaseGroup; ranks: ReleaseRank[]; freeOnly: boolean }) {
  const preferred = freeOnly ? model.variants.find(freeTokens) ?? model : model;
  const links = LEADERBOARD_CATEGORIES.map(cat => {
    const matches = ranks.filter(row => row.category === cat && row.modelId === model.modelId);
    return matches.find(row => row.selected) ?? matches[0];
  });
  return (
    <article className={s.release}>
      <div className={s.releaseInfo}>
        <div className={s.titleLine}>
          <h4><a href={preferred.sourceUrl} target="_blank" rel="noopener noreferrer">{model.name} <ArrowUpRight size={14} /></a></h4>
          {model.variants.some(freeTokens) && <span className="tag cyan">{freeTokens(preferred) ? "免费 API" : "有免费版"}</span>}
        </div>
        <div className={s.metadata}>
          <time dateTime={model.releasedAt}>{shanghaiTime(model.releasedAt)}</time>
          {model.vendor && <span>{model.vendor}</span>}
          {preferred.contextLength && <span>{contextSize(preferred.contextLength)} 上下文</span>}
          <span>{preferred.modalities}</span>
        </div>
      </div>
      <div className={s.price}>
        {!freeTokens(preferred) && tokenPrice(preferred) && <span>{tokenPrice(preferred)}</span>}
        <div className={s.rankLinks}>
          {links.map(row => row && <Link key={row.category} title={BOARD_SOURCES[row.provider].label}
            href={{ pathname: "/discover/rankings", query: { category: row.category, source: row.provider, model: row.modelKey } }}>
            {LEADERBOARD_CATEGORY_META[row.category].label.slice(0, 2)} #{row.rank}
          </Link>)}
        </div>
      </div>
      <details className={s.details}>
        <summary>{model.variants.length > 1 ? `${model.variants.length} 个版本` : "详情"} <ChevronDown size={14} /></summary>
        <div className={s.expanded}>
          {model.description && <p>{model.description}</p>}
          {model.variants.map(item => <div key={item.modelId} className={s.variant}>
            <a className="text-link" href={item.sourceUrl} target="_blank" rel="noopener noreferrer">{item.modelId} ↗</a>
            <span>{timestamp(item.releasedAt)} 收录</span><span>{tokenPrice(item) || "价格未提供"}</span>
          </div>)}
        </div>
      </details>
    </article>
  );
}

function ActivityStrip({ days, first, today }: { days: Map<string, ModelReleaseGroup[]>; first: string; today: string }) {
  const [open, setOpen] = useState(false);
  const dates = Array.from({ length: dayDifference(today, first) + 1 }, (_, i) => shiftDay(first, i));
  const max = Math.max(1, ...Array.from(days.values(), list => list.length));
  return (
    <div className={s.activity}>
      <button className={s.activityToggle} aria-expanded={open} aria-controls="activity-chart" onClick={() => setOpen(!open)}>
        每日收录 · {days.size} 天有上新 <ChevronDown size={15}/>
      </button>
      <div id="activity-chart" className={s.chart}>
        <div className={s.activityHead}><span>每日收录</span><span>{days.size} 天有上新</span></div>
        <div className={s.bars}>
          {dates.map(date => {
            const count = days.get(date)?.length ?? 0;
            const tip = `${date} · ${count} 款`;
            return count ? <a key={date} href={`#date-${date}`} title={tip} aria-label={tip}>
              <span style={{ height: `${Math.max(12, count / max * 100)}%` }} />
            </a> : <span key={date} title={tip} />;
          })}
        </div>
        <div className={s.activityHead}><span>{first.replaceAll("-", "/")}</span><span>{today.replaceAll("-", "/")}</span></div>
      </div>
    </div>
  );
}

export function ModelTimeline({ releases, ranks, nowIso, initialSearch, status }: {
  releases: ModelReleaseGroup[]; ranks: ReleaseRank[]; nowIso: string; initialSearch: string; status?: RadarSyncStatus;
}) {
  const [range, setRange] = useState<number>(0);
  const [search, setSearch] = useState(initialSearch);
  const [vendor, setVendor] = useState("");
  const [cn, setCn] = useState(false);
  const [free, setFree] = useState(false);
  const today = shanghaiDay(nowIso);
  const first = range ? shiftDay(today, 1 - range) : releaseStartDay(today);
  const vendors = [...new Set(releases.map(model => model.vendor).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const q = search.toLowerCase().trim();
  const matches = releases.filter(model => (!vendor || model.vendor === vendor) && (!cn || isChineseModel(model.vendor, model.name))
    && (!free || model.variants.some(freeTokens)) && (!q || model.variants.some(v => `${v.modelId} ${v.name} ${v.vendor} ${v.description}`.toLowerCase().includes(q))));
  const days = new Map<string, ModelReleaseGroup[]>();
  const months = new Map<string, { count: number; dates: string[] }>();
  for (const model of matches) {
    const date = shanghaiDay(model.releasedAt);
    if (date < first) continue;
    const month = date.slice(0, 7);
    const group = months.get(month) ?? { count: 0, dates: [] };
    if (!days.has(date)) group.dates.push(date);
    group.count++;
    months.set(month, group);
    const batch = days.get(date) ?? [];
    batch.push(model);
    days.set(date, batch);
  }
  const filtered = !!(vendor || cn || free || q);
  const stale = !status?.lastOkAt || !!status.lastError || Date.parse(nowIso) - Date.parse(status.lastOkAt) > 3 * 3600_000;
  const currentMonth = today.slice(0, 7);
  const lastSync = status?.lastOkAt;
  const showToday = !stale && lastSync && shanghaiDay(lastSync) === today && !filtered && !days.has(today) && days.size > 0;
  const groups = [...months];
  if (showToday && !months.has(currentMonth)) groups.unshift([currentMonth, { count: 0, dates: [] }]);
  return (
    <section aria-label="新模型上线时间轴" className={s.stack}>
      <div className={s.overview}>
        <div className={s.overviewBody}>
          <div className={s.heading}><CalendarDays size={21}/><h2>新模型上线</h2><small>OpenRouter 收录时间 · 北京时间</small></div>
          <div className={s.ranges} role="group" aria-label="选择时间范围">
            {ranges.map(([duration, label]) => <button key={duration} aria-pressed={range === duration} onClick={() => setRange(duration)}>
              <span>{label}</span>
              <strong>{matches.filter(m => !duration || dayDifference(today, shanghaiDay(m.releasedAt)) < duration).length}</strong> 款
            </button>)}
          </div>
        </div>
        <ActivityStrip days={days} first={first} today={today} />
      </div>
      <div className={s.filters}>
        <label className="library-search"><Search size={16}/><input type="search" placeholder="搜索模型或厂商" value={search} onChange={e => setSearch(e.target.value)}/></label>
        <select value={vendor} onChange={e => setVendor(e.target.value)} aria-label="厂商">
          <option value="">全部厂商</option>{vendors.map(name => <option key={name}>{name}</option>)}
        </select>
        <label className="check-label"><input type="checkbox" checked={cn} onChange={e => setCn(e.target.checked)}/>国产模型</label>
        <label className="check-label"><input type="checkbox" checked={free} onChange={e => setFree(e.target.checked)}/>免费 API</label>
        {filtered && <button className="button small" onClick={() => { setVendor(""); setCn(false); setFree(false); setSearch(""); }}>清除筛选</button>}
        <small>价格按每百万 tokens 计 · {status?.lastOkAt ? `上次同步 ${timestamp(status.lastOkAt)}` : "等待首次同步"}</small>
      </div>
      {stale && <p className={s.warning}>{status?.lastError || (status?.lastOkAt ? "模型目录检查延迟" : "尚未读取到模型目录")}。{status?.lastOkAt && "当前显示上次同步的结果。"}</p>}
      {!days.size && <p className="empty">{filtered ? "没有匹配的模型，请调整筛选条件。" : stale ? "暂无可展示的记录。" : "这段时间没有新模型收录。"}</p>}
      {groups.map(([month, group]) => (
        <section className={s.month} key={month}>
          <div className={s.monthHead}>
            <h3>{month.slice(0, 4)} 年 {Number(month.slice(5))} 月</h3><span>{group.count} 款</span>
            {groups.length > 1 && <nav aria-label={`${month} 切换月份`}>{groups.map(([key]) => (
              <a key={key} href={`#month-${key}`} aria-current={month === key ? "location" : undefined}>{Number(key.slice(5))} 月</a>
            ))}</nav>}
          </div>
          <div id={`month-${month}`} className={s.dateList}>
            {(month === currentMonth && showToday ? [today, ...group.dates] : group.dates).map(date => {
              const age = dayDifference(today, date);
              return (
                <div className={s.day} key={date} id={`date-${date}`} data-recency={age === 0 ? "today" : age < 7 ? "week" : age >= 30 ? "past" : "month"}>
                  <time dateTime={date} className={s.dayLabel}>
                    <strong>{date.slice(5).replace("-", "/")}</strong>
                    <span>{relativeDay(today, date)} · {weekday.format(new Date(date))}</span>
                  </time>
                  <div className={s.events}>
                    {days.get(date)?.map(model => <Release key={model.modelId} model={model} ranks={ranks} freeOnly={free} />)
                      ?? <span className={s.quiet}>截至 {lastSync && shanghaiTime(lastSync)}，今天暂无新模型</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {days.size > 0 && <small className={s.end}>已展示{ranges.find(([n]) => n === range)?.[1]}{filtered && "符合条件的"}全部模型</small>}
    </section>
  );
}
