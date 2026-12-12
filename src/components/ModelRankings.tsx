"use client";

import Link from "next/link";
import { useState } from "react";
import { Award, Crown, Search, Trophy } from "lucide-react";
import { BoardDetails, contextSize, tokenPrice } from "@/components/RadarDetails";
import {
  BOARD_SOURCES, LEADERBOARD_CATEGORIES, LEADERBOARD_CATEGORY_META, boardMetric, isChineseModel,
  type BoardSnapshot, type BoardStatus, type LeaderboardCategory, type LeaderboardEntry,
} from "@/lib/ai-radar";
import s from "@/app/(workbench)/discover/radar.module.css";

function Movement({ row }: { row: LeaderboardEntry }) {
  const delta = row.prevRank == null ? 0 : row.prevRank - row.rank;
  if (row.isNew) return <span className={s.up}>新上榜</span>;
  return <span className={delta > 0 ? s.up : delta < 0 ? s.down : undefined}>
    {delta > 0 ? `↑ ${delta}` : delta < 0 ? `↓ ${-delta}` : "—"}
  </span>;
}

const filters = [["all", "全部"], ["cn", "国产模型"], ["open", "开放权重"], ["proprietary", "闭源模型"]] as const;

export function ModelRankings({ boards, category, primary, source, nowIso, model }: {
  boards: BoardSnapshot[]; category: LeaderboardCategory; primary: BoardStatus;
  source: string | null; nowIso: string; model: string | null;
}) {
  const candidates = boards.filter(board => board.category === category);
  const [provider, setProvider] = useState(source);
  const board = candidates.find(b => b.provider === provider) ?? candidates.find(b => b.provider === primary.provider)!;
  const [filter, setFilter] = useState<string>("all");
  const [search, setSearch] = useState(board.rows.find(row => row.modelKey === model)?.modelName ?? "");
  const q = search.trim().toLowerCase();
  const filtered = board.rows.filter(row => {
    if (filter === "cn" && !isChineseModel(row.vendor, row.modelName)) return false;
    if ((filter === "open" || filter === "proprietary") && row.license !== filter) return false;
    return !q || `${row.modelName} ${row.vendor} ${row.modelId ?? ""}`.toLowerCase().includes(q);
  });
  const metric = boardMetric(board.provider, category);
  const reset = () => { setFilter("all"); setSearch(""); };
  const max = Math.max(1, ...board.rows.map(row => row.score ?? 0));
  const showPodium = !q && filter === "all" && filtered.length >= 3;
  const noLicense = !board.rows.some(row => !!row.license);
  return (
    <section className={s.stack} aria-label="AI 排行榜">
      <div className={s.boardHeading}>
        <div className={s.heading}><Trophy size={21} /><h2>AI 排行榜</h2></div>
        <nav aria-label="选择榜单" className={s.categories}>
          {LEADERBOARD_CATEGORIES.map(cat => <Link key={cat} href={`/discover/rankings?category=${cat}`}
            aria-current={cat === category ? "page" : undefined} scroll={false}>{LEADERBOARD_CATEGORY_META[cat].label}</Link>)}
        </nav>
        <select aria-label="榜单来源" value={board.provider} onChange={e => { setProvider(e.target.value); reset(); }}>
          {candidates.map(b => <option key={b.provider} value={b.provider}>
            {BOARD_SOURCES[b.provider].label}{b.error ? " · 异常" : !b.rows.length ? " · 待同步" : ""}
          </option>)}
        </select>
      </div>
      <div className={s.boardInfo}>
        <BoardDetails board={board} now={Date.parse(nowIso)} />
        <p>{board.provider === "router" ? "按 Artificial Analysis 智能指数排序，仅含 OpenRouter 目录中有该项评测的模型。"
          : board.provider === "openlm" ? "OpenLM Arena + 采用模型评审，以 Elo 计分。"
          : board.provider === "aa" ? `${metric} · 同一模型展示该项得分最高的配置。` : "历史数据仅供参考。"}
          {candidates.some(b => b !== board && b.error) && " 部分来源暂不可用，可切换查看各来源状态。"}</p>
      </div>
      {showPodium && <div className={s.podium} aria-label="前三名">
        {filtered.slice(0, 3).map(row => (
          <article key={row.modelKey}>
            <div className={s.place}>{row.rank === 1 ? <Crown size={19} /> : <Award size={19} />} 第{["一", "二", "三"][row.rank - 1]}名 <Movement row={row}/></div>
            <h3>{row.modelName}</h3>
            <div className={s.podiumScore}><span>{row.vendor}</span><strong>{row.score ?? "—"}</strong></div>
          </article>
        ))}
      </div>}
      <div className={s.rankPanel}>
        <div className={s.filters}>
          <div className="ledger-controls" role="group" aria-label="筛选榜单">
            {filters.map(([key, label]) => <button key={key} aria-pressed={filter === key}
              disabled={noLicense && (key === "open" || key === "proprietary")} onClick={() => setFilter(key)}>{label}</button>)}
          </div>
          <label className="library-search"><Search size={16}/><input aria-label="搜索榜单" type="search" placeholder="搜索模型或厂商" value={search} onChange={e => setSearch(e.target.value)}/></label>
          {(q || filter !== "all") && <button className="button small" onClick={reset}>清除筛选</button>}
        </div>
        {noLicense && board.rows.length > 0 && <small>此来源未提供授权类型，开放权重和闭源筛选暂不可用。</small>}
        <div className={`${s.rankRow} ${s.columnNames}`}><span>排名</span><span>模型 · {filtered.length} 款</span><span>{metric}</span><span>变化</span></div>
        {filtered.map(row => <article className={s.rankRow} key={row.modelKey}>
          <strong className={row.rank <= 3 ? s.up : undefined}>{String(row.rank).padStart(2, "0")}</strong>
          <div>
            <div className={s.titleLine}>
              {row.modelId ? <a href={`https://openrouter.ai/${row.modelId}`} target="_blank" rel="noopener noreferrer"><strong>{row.modelName} ↗</strong></a> : <strong>{row.modelName}</strong>}
              {row.license === "open" && <small className={s.up}>开放权重</small>}
            </div>
            <div className={s.metadata}>{row.vendor && <span>{row.vendor}</span>}
              {row.contextLength && <span>{contextSize(row.contextLength)} 上下文</span>}
              {tokenPrice(row) && <span>{tokenPrice(row)}</span>}
            </div>
          </div>
          <div className={s.score}><strong>{row.score ?? "—"}</strong>
            {row.score != null && <div aria-hidden="true"><span style={{ width: `${100 * row.score / max}%` }} /></div>}
          </div>
          <Movement row={row}/>
        </article>)}
        {!filtered.length && <p className="empty">{!board.rows.length ? "该来源暂无可用数据。" : "没有匹配的模型。"}</p>}
        <small>保留原榜名次，变化对比同一来源上一版榜单。价格按每百万 tokens 计。</small>
      </div>
    </section>
  );
}
