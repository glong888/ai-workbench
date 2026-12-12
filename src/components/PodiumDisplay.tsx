"use client";

import { AvatarDisplay } from "./AvatarDisplay";
import { formatUsageCount } from "@/lib/usage-format";
import styles from "./PodiumDisplay.module.css";

interface PodiumMember {
  member: {
    userId: number;
    label: string;
    avatarUrl?: string;
    currentQuote?: string;
  };
  value: number;
}

interface PodiumDisplayProps {
  members: PodiumMember[];
  metricLabel: string;
}

export function PodiumDisplay({ members, metricLabel }: PodiumDisplayProps) {
  if (members.length === 0) {
    return null;
  }

  const [top1, top2, top3] = members;

  return (
    <div className={styles.podium}>
      <div className={styles.podiumStage}>
        {/* TOP-2 左侧 */}
        {top2 && (
          <div className={`${styles.podiumItem} ${styles.second}`} data-ag-tilt="" data-ag-tilt-max="4" data-ag-label="TOP 2">
            <div className={styles.rank}>2</div>
            <AvatarDisplay avatarUrl={top2.member.avatarUrl} userId={top2.member.userId} size="medium" />
            <div className={styles.name}>{top2.member.label}</div>
            <div className={styles.tokens}>{formatUsageCount(top2.value)}</div>
            <div className={styles.tokensLabel}>{metricLabel}</div>
          </div>
        )}

        {/* TOP-1 居中 */}
        <div className={`${styles.podiumItem} ${styles.first}`} data-ag-tilt="" data-ag-tilt-max="4" data-ag-label="TOP 1">
          <div className={styles.crown}>👑</div>
          <div className={styles.rank}>1</div>
          <AvatarDisplay avatarUrl={top1.member.avatarUrl} userId={top1.member.userId} size="large" />
          <div className={styles.name}>{top1.member.label}</div>
          <div className={styles.tokens}>{formatUsageCount(top1.value)}</div>
          <div className={styles.tokensLabel}>{metricLabel}</div>
          {top1.member.currentQuote && (
            <div className={styles.quote}>
              <span className={styles.quoteIcon}>&ldquo;</span>
              {top1.member.currentQuote}
              <span className={styles.quoteIcon}>&rdquo;</span>
            </div>
          )}
        </div>

        {/* TOP-3 右侧 */}
        {top3 && (
          <div className={`${styles.podiumItem} ${styles.third}`} data-ag-tilt="" data-ag-tilt-max="4" data-ag-label="TOP 3">
            <div className={styles.rank}>3</div>
            <AvatarDisplay avatarUrl={top3.member.avatarUrl} userId={top3.member.userId} size="medium" />
            <div className={styles.name}>{top3.member.label}</div>
            <div className={styles.tokens}>{formatUsageCount(top3.value)}</div>
            <div className={styles.tokensLabel}>{metricLabel}</div>
          </div>
        )}
      </div>
    </div>
  );
}
