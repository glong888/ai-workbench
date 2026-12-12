"use client";

import { Fragment, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ArrowUpRight, ArrowUpToLine, ListOrdered } from "lucide-react";
import { orderResources } from "@/lib/resource-order";
import { planAdapters, type Resources } from "@/lib/resources";
import type { Account } from "@/lib/types";
import { apiRequest } from "./ClientPage";
import { CodexQuota } from "./CodexQuota";
import { DshSnapshot } from "./DshSnapshot";
import { Modal } from "./Modal";
import { PiSnapshot } from "./PiSnapshot";
import { adapterLabels, ResourceCard } from "./ResourceCard";
import { SharedQuotaCard } from "./SharedQuotaCard";
import { WorkbuddySnapshot } from "./WorkbuddySnapshot";
import styles from "./ResourceBoard.module.css";

interface Card { id: string; title: string; source: string; content: ReactNode }

function OrderDialog({ cards, saved, close, refresh }: {
  cards: Card[]; saved: string[]; close: () => void; refresh: () => Promise<void>;
}) {
  const [order, setOrder] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const sorted = orderResources(cards, order);
  const move = (index: number, to: number) => {
    const ids = sorted.map(({ id }) => id);
    ids.splice(to, 0, ...ids.splice(index, 1));
    setOrder(ids);
  };
  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await apiRequest("/api/settings", { method: "PATCH", body: JSON.stringify({ resourceOrder: order }) });
      await refresh();
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存失败，请重试");
      setSaving(false);
    }
  }
  return <Modal title="账户排序" onClose={() => { if (!saving) close(); }}>
    <p className={styles.note}>首页和账户页共用此顺序。可将常用账户移到最前，新增账户会排在自定义列表末尾。</p>
    <ol className={styles.list} aria-label="账户显示顺序">
      {sorted.map(({ id, title, source }, i) => <li key={id}>
        <span className={styles.index}>{i + 1}</span>
        <div className={styles.title}><strong>{title}</strong><small>{source}</small></div>
        <button type="button" aria-label={`置顶 ${title}`} className="icon-button" disabled={!i || saving} onClick={() => move(i, 0)}><ArrowUpToLine size={17} /></button>
        <button type="button" aria-label={`上移 ${title}`} className="icon-button" disabled={!i || saving} onClick={() => move(i, i - 1)}><ArrowUp size={17} /></button>
        <button type="button" aria-label={`下移 ${title}`} className="icon-button" disabled={i === sorted.length - 1 || saving} onClick={() => move(i, i + 1)}><ArrowDown size={17} /></button>
      </li>)}
    </ol>
    <div className={styles.actions}>
      {error && <p className="notice page-error" role="alert">{error}</p>}
      <button type="button" disabled={saving} className="button ghost" onClick={() => setOrder([])}>恢复默认</button>
      <button type="button" disabled={saving} className="button" onClick={close}>取消</button>
      <button type="button" disabled={saving} className="button primary" onClick={() => void save()}>{saving ? "保存中…" : "保存顺序"}</button>
    </div>
  </Modal>;
}

export function ResourceBoard({ data, now, refresh, onRefresh, refreshing, details, children }: {
  data: Resources; now: number; refresh: () => Promise<void>;
  onRefresh: (account: Account) => void; refreshing: ReadonlySet<number>;
  details?: (account: Account) => ReactNode; children?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const cards: Card[] = [];
  const addAccount = (account: Account) => cards.push({
    id: `account:${account.id}`, title: account.name, source: adapterLabels[account.adapter],
    content: <ResourceCard account={account} balanceOnly={!details} onRefresh={onRefresh} refreshing={refreshing.has(account.id)} weeklyResetNow={now}>
      {details?.(account)}
    </ResourceCard>,
  });
  for (const adapter of planAdapters) data.accounts.filter((a) => a.adapter === adapter).forEach(addAccount);
  for (const pool of data.sharedQuotas) cards.push({
    id: `pool:${pool.poolId}`, title: pool.poolName, source: "Gemini 额度池",
    content: <SharedQuotaCard pool={pool} weeklyResetNow={now} />,
  });
  function addDevice(id: string, title: string, source: string, body: ReactNode, pending = false) {
    cards.push({ id: `local:${id}`, title, source,
      content: <article className="resource-card" aria-label={title} data-ag-spotlight="">
        <div className="resource-top">
          <div><h3 className="resource-name">{title}</h3><div className="resource-sub">{source} · 本机同步</div></div>
          <Link className="text-link" href={`/ai/${id}-connector`}>{pending ? "配置同步" : "同步设置"} <ArrowUpRight size={14} /></Link>
        </div>
        {body}
      </article>,
    });
  }
  const { personalCodex, personalWorkbuddy, personalDsh, personalPi } = data;
  if (personalCodex) addDevice("codex", "个人 Codex 额度", "ChatGPT", personalCodex.report
    ? <CodexQuota report={personalCodex.report} now={now} showWeeklyReset barStyle />
    : <p className="resource-sub">等待电脑首次上传额度</p>, !personalCodex.report);
  if (personalWorkbuddy) addDevice("workbuddy", "个人 WorkBuddy 用量", "WorkBuddy", <WorkbuddySnapshot report={personalWorkbuddy.report} now={now} compact />);
  if (personalDsh) addDevice("dsh", "个人 DeepSeek Harness 用量", "DeepSeek 官方", <DshSnapshot report={personalDsh.report} now={now} compact />);
  if (personalPi) addDevice("pi", "个人 Pi Agent 用量", "pi / PI-Desktop", <PiSnapshot report={personalPi.report} now={now} compact />);
  data.accounts.filter((a) => !planAdapters.includes(a.adapter)).forEach(addAccount);

  if (!cards.length) return children;
  return <section id="resources" aria-label={details ? "中转站与套餐账户" : "我的额度与余额"}>
    <div className={styles.heading}>
      <h2>{details ? "我的账户" : "我的额度与余额"}<span>{cards.length}</span></h2>
      {cards.length > 1 && <button type="button" className="button small" onClick={() => setEditing(true)}><ListOrdered size={16} aria-hidden="true" />账户排序</button>}
      {!details && <Link className="text-link" href="/ai">管理账户 <ArrowUpRight size={14} /></Link>}
    </div>
    <div className={`resource-grid ${styles.grid}`}>
      {orderResources(cards, data.resourceOrder).map(({ id, content }) => <Fragment key={id}>{content}</Fragment>)}
    </div>
    {editing && <OrderDialog cards={cards} saved={data.resourceOrder} close={() => setEditing(false)} refresh={refresh} />}
  </section>;
}
