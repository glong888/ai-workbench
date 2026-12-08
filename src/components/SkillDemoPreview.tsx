"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Code2, Columns2, Download, Eye, RotateCcw, Rows2, Sparkles, Terminal } from "lucide-react";
import { apiRequest } from "@/components/ClientPage";
import { CopyLibraryText } from "@/components/CopyLibraryText";
import type { DemoRenderMode, SkillCategory, SkillDistribution } from "@/lib/library";
import { buildSandboxedDemoSrcDoc, isFixedSlideHtml } from "@/lib/skill-demo-html";
import styles from "@/app/(workbench)/discover/discover.module.css";

export interface SkillDemoDetail {
  id: string;
  title: string;
  task: string;
  tool: string;
  model?: string;
  channel?: string;
  tags: string;
  url: string;
  version: string;
  license: string;
  author: string;
  category: SkillCategory;
  rawCategory?: SkillCategory | "";
  body?: string;
  distribution: SkillDistribution;
  installCmd: string;
  prerequisites: string;
  promptExample: string;
  demoBaseline: string;
  demoOutcome: string;
  outcome: string;
  demoRenderMode: DemoRenderMode;
  demoLive: boolean;
  canDownloadZip: boolean;
  updatedAt: string;
}

export interface SkillCompareQuotaStatus {
  enabled: boolean;
  configured: boolean;
  isAdmin: boolean;
  dailyLimit: number;
  usedToday: number;
  remainingToday: number;
}

interface LiveCompareResult {
  prompt: string;
  baseline: string;
  outcome: string;
  renderMode: DemoRenderMode;
  cached: boolean;
  model: string;
  createdAt: string;
}

function SandboxedHtmlFrame({ html, title }: { html: string; title: string }) {
  const isSlide = useMemo(() => isFixedSlideHtml(html), [html]);
  const srcDoc = useMemo(() => buildSandboxedDemoSrcDoc(html, { isSlide16x9: isSlide }), [html, isSlide]);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0.28);

  useEffect(() => {
    if (!isSlide) return;
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const width = el.clientWidth;
      if (width > 0) setScale(Math.min(1, width / 1920));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isSlide]);

  if (isSlide) {
    const scaledHeight = Math.max(180, Math.round(1080 * scale));
    return (
      <div ref={wrapRef} className={styles.skillSlideStageWrap} style={{ height: scaledHeight }}>
        <iframe
          title={title}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          className={styles.skillSlideIframe}
          style={{ transform: `scale(${scale})` }}
        />
      </div>
    );
  }

  return (
    <iframe
      title={title}
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      className={styles.skillHtmlIframe}
    />
  );
}

export function SkillDemoPreview({
  demo,
  quota,
  onQuotaChange,
  onClose,
}: {
  demo: SkillDemoDetail;
  quota: SkillCompareQuotaStatus;
  onQuotaChange?: (remainingToday: number, dailyLimit: number) => void;
  onClose: () => void;
}) {
  const [viewMode, setViewMode] = useState<"render" | "source">("render");
  const [layoutMode, setLayoutMode] = useState<"side" | "stack">("side");
  const [customPrompt, setCustomPrompt] = useState((demo.promptExample || "").slice(0, 1000));
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState("");
  const [liveResult, setLiveResult] = useState<LiveCompareResult | null>(null);

  const activeRenderMode = liveResult?.renderMode ?? demo.demoRenderMode;
  const activeBaseline = liveResult ? liveResult.baseline : demo.demoBaseline;
  const activeOutcome = liveResult ? liveResult.outcome : demo.demoOutcome;
  const activePrompt = liveResult ? liveResult.prompt : demo.promptExample;
  const hasBothSides = Boolean(activeBaseline.trim() && activeOutcome.trim());
  const isHtml = activeRenderMode === "html";
  const promptTooLong = customPrompt.trim().length > 1000;

  async function runLiveCompare() {
    const prompt = customPrompt.trim();
    if (liveLoading || prompt.length < 5 || prompt.length > 1000) return;
    setLiveLoading(true);
    setLiveError("");
    try {
      const res = await apiRequest<{
        baseline: string;
        outcome: string;
        renderMode: DemoRenderMode;
        cached: boolean;
        model: string;
        createdAt: string;
        remainingToday: number;
        dailyLimit: number;
      }>("/api/ai/skill-compare", {
        method: "POST",
        body: JSON.stringify({
          mode: "live_entry",
          skillId: demo.id,
          prompt,
        }),
      });
      setLiveResult({
        prompt,
        baseline: res.baseline,
        outcome: res.outcome,
        renderMode: res.renderMode,
        cached: res.cached,
        model: res.model,
        createdAt: res.createdAt,
      });
      onQuotaChange?.(res.remainingToday, res.dailyLimit);
    } catch (cause) {
      setLiveError(cause instanceof Error ? cause.message : "现场对比调用失败，请稍后重试");
    } finally {
      setLiveLoading(false);
    }
  }

  return (
    <div className={styles.skillDemoStage}>
      {demo.task && (
        <p className={styles.itemSummary} style={{ margin: 0 }}>
          <strong>适用场景：</strong>{demo.task}
        </p>
      )}

      {demo.prerequisites && (
        <div className={styles.metaRow}>
          <span className="tag">前置依赖：{demo.prerequisites}</span>
          {demo.tool && <span className="tag cyan">{demo.tool}</span>}
        </div>
      )}

      {activePrompt && (
        <div className={styles.skillDemoBlock}>
          <div className={styles.cardHead} style={{ alignItems: "center" }}>
            <strong style={{ fontSize: 14 }}>
              {liveResult ? "本次现场实测题目" : "1. 怎么触发（直接这样对 AI 说）"}
            </strong>
            <div className={styles.actionRow}>
              {liveResult && (
                <button type="button" className="button small" onClick={() => setLiveResult(null)}>
                  <RotateCcw size={13} aria-hidden="true" />
                  切回预置示例
                </button>
              )}
              <CopyLibraryText text={activePrompt} label="复制触发词" />
            </div>
          </div>
          <div className={styles.skillDemoPrompt}>{activePrompt}</div>
        </div>
      )}

      {(activeBaseline || activeOutcome) && (
        <div className={styles.skillDemoBlock}>
          <div className={styles.cardHead} style={{ alignItems: "center" }}>
            <strong style={{ fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Columns2 size={15} style={{ color: "var(--cyan)" }} aria-hidden="true" />
              {hasBothSides ? "2. 无 Skill vs 有 Skill 效果对比" : "2. 启用 Skill 后的产出效果"}
              {liveResult && (
                <span className="tag cyan">
                  现场实测 · {liveResult.model}{liveResult.cached ? " · 命中缓存" : ""}
                </span>
              )}
            </strong>
            {(isHtml || hasBothSides) && (
              <div className={styles.actionRow}>
                {hasBothSides && (
                  <div className={`ledger-controls ${styles.skillLayoutToggle}`} role="group" aria-label="对比排版">
                    <button type="button" aria-pressed={layoutMode === "side"} onClick={() => setLayoutMode("side")}>
                      <Columns2 size={13} aria-hidden="true" /> 左右并排
                    </button>
                    <button type="button" aria-pressed={layoutMode === "stack"} onClick={() => setLayoutMode("stack")}>
                      <Rows2 size={13} aria-hidden="true" /> 上下大图
                    </button>
                  </div>
                )}
                {isHtml && (
                  <div className="ledger-controls" role="group" aria-label="预览模式">
                    <button type="button" aria-pressed={viewMode === "render"} onClick={() => setViewMode("render")}>
                      <Eye size={13} aria-hidden="true" /> 视觉预览
                    </button>
                    <button type="button" aria-pressed={viewMode === "source"} onClick={() => setViewMode("source")}>
                      <Code2 size={13} aria-hidden="true" /> HTML 源码
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {hasBothSides ? (
            <div className={`${styles.skillCompareGrid} ${layoutMode === "stack" ? styles.skillCompareStack : ""}`}>
              <section className={styles.skillCompareCol} aria-label="未装 Skill 对比">
                <div className={styles.skillCompareColHead}>
                  <span className="tag">未装 Skill · 默认输出</span>
                  <span className="secondary-text" style={{ fontSize: 12 }}>原生大模型直接回答</span>
                </div>
                {isHtml && viewMode === "render" ? (
                  <SandboxedHtmlFrame html={activeBaseline} title={`${demo.title} - 未装 Skill`} />
                ) : (
                  <pre className={styles.skillDemoOutputMuted}>{activeBaseline}</pre>
                )}
              </section>

              <section className={`${styles.skillCompareCol} ${styles.skillCompareColAfter}`} aria-label="启用 Skill 对比">
                <div className={styles.skillCompareColHead}>
                  <span className="tag cyan">启用 Skill · 升级产出</span>
                  <span className="secondary-text" style={{ fontSize: 12 }}>按 Skill 规范执行</span>
                </div>
                {isHtml && viewMode === "render" ? (
                  <SandboxedHtmlFrame html={activeOutcome} title={`${demo.title} - 启用 Skill`} />
                ) : (
                  <pre className={styles.skillDemoOutput}>{activeOutcome}</pre>
                )}
              </section>
            </div>
          ) : (
            <div>
              {isHtml && viewMode === "render" ? (
                <SandboxedHtmlFrame html={activeOutcome || activeBaseline} title={demo.title} />
              ) : (
                <pre className={styles.skillDemoOutput}>{activeOutcome || activeBaseline}</pre>
              )}
            </div>
          )}
        </div>
      )}

      {demo.demoLive ? (
        <section className={styles.skillLiveBox} aria-label="现场调用本站 AI 实测对比">
          <div className={styles.cardHead} style={{ alignItems: "center" }}>
            <strong style={{ fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Sparkles size={15} style={{ color: "var(--cyan)" }} aria-hidden="true" />
              换我的题目，调用本站 AI 现场对比
            </strong>
            <span className="tag">
              今日剩余 {quota.remainingToday} / {quota.dailyLimit} 次
            </span>
          </div>
          {quota.enabled ? (
            <>
              <p className="secondary-text" style={{ margin: 0, fontSize: 13 }}>
                点击后将并行调用本站配置的外部 AI 模型（一次不带 Skill、一次注入该 Skill 规范），约需 10~20 秒。请勿输入密钥或涉密内容。
              </p>
              <textarea
                rows={3}
                maxLength={1000}
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                placeholder="输入你自己的真实需求（5~1000 字），看看装不装这个 Skill 的真实差距…"
                className={styles.skillLiveTextarea}
              />
              {promptTooLong && (
                <p className="notice" role="alert" style={{ margin: 0 }}>实测题目最多 1000 字（当前 {customPrompt.trim().length} 字），请先精简后再运行。</p>
              )}
              {liveError && <p className="notice" role="alert" style={{ margin: 0 }}>{liveError}</p>}
              <div className={styles.actionRow}>
                <button
                  type="button"
                  className="button small primary"
                  disabled={liveLoading || customPrompt.trim().length < 5 || promptTooLong || quota.remainingToday <= 0}
                  onClick={() => void runLiveCompare()}
                >
                  <Sparkles size={14} aria-hidden="true" />
                  {liveLoading ? "正在并行调用本站 AI（约 15 秒）…" : "现场运行无/有对比"}
                </button>
                {quota.remainingToday <= 0 && (
                  <span className="secondary-text" style={{ fontSize: 12.5 }}>今日现场对比额度已用完，明天 00:00 自动恢复。</span>
                )}
              </div>
            </>
          ) : (
            <p className="secondary-text" style={{ margin: 0, fontSize: 13 }}>
              站长尚未启用站点 AI 引擎，当前展示预置对比样例。
            </p>
          )}
        </section>
      ) : (
        <p className="secondary-text" style={{ margin: 0, fontSize: 12.5 }}>
          <Terminal size={13} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
          该插件依赖本地工具链或官方套件脚本，网页端提供预置真实对比样例；安装到本地 Agent 后可发挥 100% 完整能力。
        </p>
      )}

      <div className={styles.wizardFooter}>
        <div className="secondary-text" style={{ fontSize: 13, minWidth: 0, flex: "1 1 260px" }}>
          {demo.distribution === "cli" && demo.installCmd ? (
            <span>终端执行安装命令：<code>{demo.installCmd}</code></span>
          ) : demo.canDownloadZip ? (
            <span>下载 ZIP 解压到 <code>~/.agents/skills/</code>、<code>~/.claude/skills/</code> 或 <code>~/.codex/skills/</code> 即可生效</span>
          ) : (
            <span>请前往官方仓库按 README 指引安装使用</span>
          )}
        </div>
        <div className={styles.actionRow}>
          {demo.distribution === "cli" && demo.installCmd && (
            <CopyLibraryText text={demo.installCmd} label="复制安装命令" />
          )}
          {demo.canDownloadZip && (
            <a className="button small primary" href={`/api/library/${demo.id}/download`}>
              <Download size={14} aria-hidden="true" />
              下载 ZIP 安装
            </a>
          )}
          {demo.url && (
            <a className="button small" href={demo.url} target="_blank" rel="noopener noreferrer">
              官方仓库
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          )}
          <button type="button" className="button small" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
