import { BOARD_SOURCES, boardHealth, type BoardStatus } from "@/lib/ai-radar";
import { shanghaiDay, shanghaiTime } from "@/lib/model-timeline";
import styles from "@/app/(workbench)/discover/radar.module.css";

export function timestamp(iso: string | null) {
  return iso ? `${shanghaiDay(iso).slice(5).replace("-", "/")} ${shanghaiTime(iso)}` : "暂无记录";
}

export function contextSize(ctx?: number | null) {
  if (!ctx) return "";
  return ctx >= 1_000_000 ? `${Number((ctx / 1_000_000).toFixed(2))}M` : `${Math.round(ctx / 1000)}K`;
}

export function tokenPrice(row: { promptPricePerM?: number | null; completionPricePerM?: number | null }) {
  const { promptPricePerM: input, completionPricePerM: output } = row;
  if (input == null && output == null) return "";
  if (input === 0 && output === 0) return "免费 API";
  const amount = (n?: number | null) => n == null ? "待定" : `$${n}`;
  return `输入 ${amount(input)} · 输出 ${amount(output)}`;
}

export function BoardDetails({ board, now }: { board: BoardStatus; now: number }) {
  const source = BOARD_SOURCES[board.provider];
  const health = boardHealth(board, now);
  return (
    <div className={styles.facts}>
      <span className={`tag ${health === "已检查" ? "cyan" : "warn"}`}>{health}</span>
      {source.href ? <a className="text-link" target="_blank" rel="noopener noreferrer" href={source.href}>{source.label} ↗</a> : source.label}
      <span>来源日期 {board.sourceAt ? shanghaiDay(board.sourceAt) : "未提供"}</span>
      <span>最近检查 {timestamp(board.attemptedAt)}</span>
      <span>本站记录变化 {timestamp(board.changedAt)}</span>
      {board.error && <span className={styles.warning}>{board.error}{board.checkedAt && `，保留 ${timestamp(board.checkedAt)} 的数据`}</span>}
    </div>
  );
}
