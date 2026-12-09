"use client";

import styles from "./YesterdayChampion.module.css";

export function YesterdayChampion({ name, quote }: { name: string; quote: string }) {
  return (
    <div className={styles.container} data-ag-tilt="" data-ag-tilt-max="4" data-ag-label="冠军">
      <div className={styles.header}>
        <span className={styles.icon}>🏆</span>
        <h3 className={styles.title}>昨日冠军</h3>
      </div>
      <div className={styles.content}>
        <div className={styles.name}>{name}</div>
        <div className={styles.quote}>
          <span className={styles.quoteIcon}>&ldquo;</span>
          {quote}
          <span className={styles.quoteIcon}>&rdquo;</span>
        </div>
      </div>
    </div>
  );
}
