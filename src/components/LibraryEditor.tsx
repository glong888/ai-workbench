"use client";

import { useRef, useState, type FormEvent } from "react";
import { Sparkles } from "lucide-react";
import { apiRequest, useApi } from "@/components/ClientPage";
import { Modal } from "@/components/Modal";
import {
  bodyLabel,
  DEMO_RENDER_MODES,
  effectiveSkillDistribution,
  inferSkillCategory,
  informationKinds,
  isKnowledgeKind,
  resourceKinds,
  SKILL_CATEGORIES,
  SKILL_DEMO_MAX_CHARS,
  type DemoRenderMode,
  type LibraryEntry,
  type LibraryFields,
  type LibraryKind,
  type SkillCategory,
  type SkillDistribution,
} from "@/lib/library";
import styles from "@/app/(workbench)/discover/discover.module.css";

interface EditorProps {
  entry: LibraryEntry | null;
  initialKind: LibraryKind;
  initialChannel?: string;
  initialDraft?: Partial<LibraryFields>;
  lockKind?: LibraryKind;
  channels: string[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (fields: LibraryFields) => void;
}

interface SiteAiMiniStatus {
  enabled: boolean;
  isAdmin?: boolean;
  remainingToday: number;
}

const extractableKinds = new Set<LibraryKind>(["skill", "channel", "case", "guide", "release"]);

export function LibraryEditor({
  entry,
  initialKind,
  initialChannel,
  initialDraft,
  lockKind,
  channels,
  busy,
  error,
  onClose,
  onSave,
}: EditorProps) {
  const [kind, setKind] = useState<LibraryKind>(lockKind ?? entry?.kind ?? initialDraft?.kind ?? initialKind);
  const [draft, setDraft] = useState<Partial<LibraryFields>>(() => ({
    title: entry?.title ?? initialDraft?.title ?? "",
    body: entry?.body ?? initialDraft?.body ?? "",
    url: entry?.url ?? initialDraft?.url ?? "",
    tags: entry?.tags ?? initialDraft?.tags ?? "",
    tool: entry?.tool ?? initialDraft?.tool ?? "",
    version: entry?.version ?? initialDraft?.version ?? "",
    license: entry?.license ?? initialDraft?.license ?? "",
    task: entry?.task ?? initialDraft?.task ?? "",
    model: entry?.model ?? initialDraft?.model ?? "",
    channel: entry?.channel ?? initialDraft?.channel ?? initialChannel ?? "",
    outcome: entry?.outcome ?? initialDraft?.outcome ?? "",
    promptExample: entry?.promptExample ?? initialDraft?.promptExample ?? "",
    pricing: entry?.pricing ?? initialDraft?.pricing ?? "",
    region: entry?.region ?? initialDraft?.region ?? "",
    category: entry?.category ?? initialDraft?.category ?? (entry ? inferSkillCategory(entry) : ""),
    distribution: entry?.distribution ?? initialDraft?.distribution ?? (entry ? effectiveSkillDistribution(entry) : "inline"),
    installCmd: entry?.installCmd ?? initialDraft?.installCmd ?? "",
    prerequisites: entry?.prerequisites ?? initialDraft?.prerequisites ?? "",
    demoBaseline: entry?.demoBaseline ?? initialDraft?.demoBaseline ?? "",
    demoOutcome: entry?.demoOutcome || entry?.outcome || initialDraft?.demoOutcome || initialDraft?.outcome || "",
    demoRenderMode: entry?.demoRenderMode ?? initialDraft?.demoRenderMode ?? "text",
    demoLive: entry?.demoLive ?? initialDraft?.demoLive ?? false,
  }));
  const [skillDist, setSkillDist] = useState<SkillDistribution>(
    entry?.distribution ?? initialDraft?.distribution ?? (entry ? effectiveSkillDistribution(entry) : "inline"),
  );
  const [demoRenderMode, setDemoRenderMode] = useState<DemoRenderMode>(
    entry?.demoRenderMode ?? initialDraft?.demoRenderMode ?? "text",
  );
  const [demoBaselineValue, setDemoBaselineValue] = useState<string>(
    entry?.demoBaseline ?? initialDraft?.demoBaseline ?? "",
  );
  const [demoOutcomeValue, setDemoOutcomeValue] = useState<string>(
    entry?.demoOutcome || entry?.outcome || initialDraft?.demoOutcome || initialDraft?.outcome || "",
  );
  const [demoLive, setDemoLive] = useState<boolean>(Boolean(entry?.demoLive ?? initialDraft?.demoLive ?? false));
  const [formKey, setFormKey] = useState(0);
  const formRef = useRef<HTMLFormElement | null>(null);
  const [rawSource, setRawSource] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [extractNotice, setExtractNotice] = useState("");
  const [extractError, setExtractError] = useState("");
  const [generatingDemo, setGeneratingDemo] = useState(false);
  const [demoGenNotice, setDemoGenNotice] = useState("");
  const [demoGenError, setDemoGenError] = useState("");

  const aiStatus = useApi<SiteAiMiniStatus>("/api/site-ai/config", { enabled: false, isAdmin: false, remainingToday: 0 });
  const isAdmin = Boolean(aiStatus.data.isAdmin);
  const skillPermPending = kind === "skill" && (aiStatus.loading || Boolean(aiStatus.error));
  const canExtract = aiStatus.data.enabled && extractableKinds.has(kind);

  const channel = kind === "channel";
  const optionalBody = kind === "link" || kind === "skill";

  async function generateDemoComparison(formEl: HTMLFormElement | null) {
    if (generatingDemo || !formEl) return;
    const form = new FormData(formEl);
    const title = String(form.get("title") ?? "").trim();
    const body = String(form.get("body") ?? "").trim();
    const prompt = String(form.get("promptExample") ?? "").trim();
    const requestedRenderMode = (String(form.get("demoRenderMode") ?? "text") === "html" ? "html" : "text") as DemoRenderMode;
    const initialBaseline = String(form.get("demoBaseline") ?? "");
    const initialOutcome = String(form.get("demoOutcome") ?? "");
    if (!title || body.length < 20 || prompt.length < 5) {
      setDemoGenError("请先填写标题、Skill 正文（至少 20 字）以及触发指令示例（至少 5 字），再点击生成。");
      return;
    }
    setGeneratingDemo(true);
    setDemoGenError("");
    setDemoGenNotice("");
    try {
      const res = await apiRequest<{
        baseline: string;
        outcome: string;
        model: string;
        remainingToday: number;
      }>("/api/ai/skill-compare", {
        method: "POST",
        body: JSON.stringify({
          mode: "admin_generate",
          title,
          body,
          prompt,
          renderMode: requestedRenderMode,
        }),
      });
      // Verify neither source fields nor manual demo textareas changed while awaiting AI.
      const currentForm = formRef.current ? new FormData(formRef.current) : null;
      const changed =
        !currentForm
        || String(currentForm.get("title") ?? "").trim() !== title
        || String(currentForm.get("body") ?? "").trim() !== body
        || String(currentForm.get("promptExample") ?? "").trim() !== prompt
        || String(currentForm.get("demoRenderMode") ?? "text") !== requestedRenderMode
        || String(currentForm.get("demoBaseline") ?? "") !== initialBaseline
        || String(currentForm.get("demoOutcome") ?? "") !== initialOutcome;
      if (changed) {
        setDemoGenError("生成期间你修改了标题、正文、渲染模式或演示内容，已保留手工编辑未覆盖，请确认后重新生成。");
        return;
      }
      setDemoBaselineValue(res.baseline);
      setDemoOutcomeValue(res.outcome);
      setDemoGenNotice(`已由站点 AI（${res.model}）生成无/有对比样例并填入下方，请核对后保存（今日对比剩余 ${res.remainingToday} 次）。`);
    } catch (cause) {
      setDemoGenError(cause instanceof Error ? cause.message : "AI 生成对比失败");
    } finally {
      setGeneratingDemo(false);
    }
  }

  async function runAiExtract() {
    if (extracting || !rawSource.trim()) return;
    setExtracting(true);
    setExtractError("");
    setExtractNotice("");
    try {
      const result = await apiRequest<{ fields: Partial<LibraryFields>; remainingToday: number }>("/api/ai/extract", {
        method: "POST",
        body: JSON.stringify({ targetKind: kind, rawText: rawSource.trim() }),
      });
      setDraft((prev) => ({
        ...prev,
        ...Object.fromEntries(
          Object.entries(result.fields).filter(([, value]) => typeof value === "string" && value.trim().length > 0),
        ),
      }));
      if (typeof result.fields.outcome === "string" && result.fields.outcome.trim()) {
        setDemoOutcomeValue(result.fields.outcome.trim());
      }
      setFormKey((k) => k + 1);
      setExtractNotice(`已由站点 AI 自动提取并填入表单（今日剩余 ${result.remainingToday} 次），请核对后再保存。`);
    } catch (cause) {
      setExtractError(cause instanceof Error ? cause.message : "AI 提取失败");
    } finally {
      setExtracting(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || skillPermPending) return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const nextDemoOutcome = kind === "skill" ? demoOutcomeValue.trim() : "";
    const nextDemoBaseline = kind === "skill" ? demoBaselineValue.trim() : "";
    onSave({
      kind,
      title: text("title"),
      body: text("body"),
      url: text("url"),
      tags: text("tags"),
      tool: text("tool"),
      version: text("version"),
      license: text("license"),
      task: text("task"),
      model: text("model"),
      channel: text("channel"),
      outcome: kind === "skill" ? (text("outcome") || nextDemoOutcome.slice(0, 4000)) : text("outcome"),
      promptExample: text("promptExample"),
      pricing: text("pricing"),
      region: text("region"),
      ...(kind === "skill"
        ? {
            category: text("category") as SkillCategory | "",
            distribution: isAdmin ? skillDist : (skillDist === "cli" ? "link" : skillDist),
            installCmd: isAdmin && skillDist === "cli" ? text("installCmd") : "",
            prerequisites: text("prerequisites"),
            demoBaseline: nextDemoBaseline,
            demoOutcome: nextDemoOutcome,
            demoRenderMode,
            demoLive: isAdmin && skillDist === "inline" && demoLive,
          }
        : {}),
    });
  }

  return (
    <Modal title={entry ? "编辑条目" : lockKind === "skill" ? "新建 Skill" : lockKind === "channel" ? "新建便宜渠道" : "新建条目"} onClose={onClose}>
      {canExtract && (
        <details className={styles.aiExtractBox} style={{ marginBottom: 14 }}>
          <summary>
            <Sparkles size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 6 }} aria-hidden="true" />
            AI 一键整理入库（粘贴原文自动填表 · 今日剩余 {aiStatus.data.remainingToday} 次）
          </summary>
          <textarea
            rows={4}
            maxLength={8000}
            value={rawSource}
            onChange={(e) => setRawSource(e.target.value)}
            placeholder={
              kind === "channel"
                ? "粘贴官方套餐页说明、中转站介绍或群聊推荐文本，AI 将自动提取渠道名称、费用说明、地区条件和开通步骤…"
                : kind === "skill"
                  ? "粘贴一段工作流说明、README 或原始提示词，AI 将帮你整理成标准 Skill 标题、适用场景、工具和 SKILL.md 草案…"
                  : "粘贴原始内容或公告说明，AI 将自动提炼标题、摘要与结构化字段…"
            }
          />
          {extractError && <p className="notice" role="alert">{extractError}</p>}
          {extractNotice && <p className="secondary-text" role="status">{extractNotice}</p>}
          <div className="form-actions">
            <button type="button" className="button small primary" disabled={extracting || !rawSource.trim()} onClick={() => void runAiExtract()}>
              <Sparkles size={14} aria-hidden="true" />
              {extracting ? "AI 整理中…" : "提取并回填表单"}
            </button>
          </div>
        </details>
      )}

      <form ref={formRef} key={formKey} className="form" onSubmit={submit}>
        <div className="form-row">
          {!lockKind && (
            <div className="field">
              <label htmlFor="entry-kind">类型</label>
              <select id="entry-kind" value={kind} onChange={(event) => setKind(event.target.value as LibraryKind)}>
                <optgroup label="资料与经验">
                  {Object.entries(resourceKinds).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
                </optgroup>
                <optgroup label="团队动态">
                  {Object.entries(informationKinds).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
                </optgroup>
              </select>
            </div>
          )}
          <label className="field">
            {channel ? "渠道名称" : "标题"}
            <input name="title" defaultValue={draft.title} maxLength={120} required />
          </label>
        </div>

        {Object.hasOwn(resourceKinds, kind) && (
          <>
            <label className="field">
              适用任务
              <input name="task" defaultValue={draft.task} required={isKnowledgeKind(kind)} maxLength={300} placeholder="例如把会议记录整理成行动清单" />
            </label>
            <div className="form-row">
              <label className="field">
                适用工具
                <input name="tool" defaultValue={draft.tool} maxLength={100} placeholder="例如 Antigravity、Claude Code、Codex" />
              </label>
              <label className="field">
                模型
                <input name="model" defaultValue={draft.model} maxLength={100} placeholder="可留空" />
              </label>
            </div>
            {!channel && (
              <label className="field">
                使用渠道
                <input name="channel" list="known-channels" defaultValue={draft.channel} maxLength={160} placeholder="输入或选择已有渠道名称" />
              </label>
            )}
            <datalist id="known-channels">{channels.map((name) => <option key={name} value={name} />)}</datalist>
          </>
        )}

        {kind === "skill" && (
          <>
            <div className="form-row">
              <label className="field">
                业务场景分类
                <select name="category" defaultValue={draft.category ?? ""}>
                  <option value="">自动按标签识别</option>
                  {Object.entries(SKILL_CATEGORIES).map(([key, label]) => (
                    <option key={key} value={key}>{label}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                分发方式
                <select
                  value={skillDist}
                  onChange={(e) => {
                    const next = e.target.value as SkillDistribution;
                    setSkillDist(next);
                    if (next !== "inline") setDemoLive(false);
                  }}
                >
                  <option value="inline">ZIP 即用（单文件 SKILL.md）</option>
                  {isAdmin && <option value="cli">CLI 套件（一键安装命令，仅站长）</option>}
                  <option value="link">官方源码（仅外链指引）</option>
                </select>
              </label>
            </div>
            {isAdmin && skillDist === "cli" && (
              <label className="field">
                官方 CLI / Git 安装命令（仅站长可配置）
                <input
                  name="installCmd"
                  defaultValue={draft.installCmd}
                  maxLength={400}
                  required
                  placeholder="例如 npx impeccable install 或 npx skills add remotion-dev/skills"
                />
              </label>
            )}
            <label className="field">
              前置依赖说明（可选）
              <input
                name="prerequisites"
                defaultValue={draft.prerequisites}
                maxLength={240}
                placeholder="例如 零依赖 / 需 FFmpeg 6.1+ 与 Python 3.10+ / 需 Node.js"
              />
            </label>
          </>
        )}

        <label className="field">
          {channel ? "服务入口网址" : kind === "skill" ? "官方源码地址" : "来源链接"}
          <input name="url" type="url" defaultValue={draft.url} maxLength={1000} required={channel || kind === "link" || (kind === "skill" && skillDist === "link")} placeholder="https://" />
        </label>

        <label className="field">
          {bodyLabel(kind)}
          {optionalBody && kind !== "skill" && "（可选）"}
          {kind === "skill" && skillDist !== "inline" && "（CLI/外链模式可留空或写摘要）"}
          <textarea name="body" rows={kind === "skill" ? 8 : 5} defaultValue={draft.body} maxLength={60_000} required={!optionalBody || (kind === "skill" && skillDist === "inline")} />
        </label>

        {(kind === "case" || kind === "guide" || kind === "skill") && (
          <>
            <label className="field">
              {kind === "skill" ? "效果对比 · 触发指令 / 用户输入示例（可选）" : "示例提示词（可选）"}
              <textarea
                name="promptExample"
                rows={3}
                defaultValue={draft.promptExample}
                maxLength={4000}
                placeholder={
                  kind === "skill"
                    ? "例如：收工，帮我把今天的改动和下一步写进 HANDOFF.md，方便明天换工具继续"
                    : "用占位符代替客户名称、原始记录等私人信息"
                }
              />
            </label>
            {kind === "skill" ? (
              <>
                <div className="form-row">
                  <label className="field">
                    对比渲染模式
                    <select name="demoRenderMode" value={demoRenderMode} onChange={(e) => setDemoRenderMode(e.target.value as DemoRenderMode)}>
                      {Object.entries(DEMO_RENDER_MODES).map(([key, label]) => (
                        <option key={key} value={key}>{label}</option>
                      ))}
                    </select>
                  </label>
                  {isAdmin && skillDist === "inline" && (
                    <label className="field" style={{ justifyContent: "flex-end" }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", paddingTop: 18 }}>
                        <input
                          type="checkbox"
                          checked={demoLive}
                          onChange={(e) => setDemoLive(e.target.checked)}
                        />
                        <span>允许成员「换题调用本站 AI 现场对比」</span>
                      </span>
                    </label>
                  )}
                </div>

                {isAdmin && aiStatus.data.enabled && (
                  <div className={styles.aiExtractBox} style={{ padding: "10px 12px" }}>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <span className="secondary-text" style={{ fontSize: 13 }}>
                        站长快捷工具：基于上方 Skill 正文与触发指令，自动跑一组「未装 vs 已装」基准对比填入下方
                      </span>
                      <button
                        type="button"
                        className="button small"
                        disabled={generatingDemo}
                        onClick={(e) => void generateDemoComparison(e.currentTarget.form)}
                      >
                        <Sparkles size={13} aria-hidden="true" />
                        {generatingDemo ? "正在生成无/有对比…" : "AI 生成基准对比"}
                      </button>
                    </div>
                    {demoGenError && <p className="notice" role="alert" style={{ margin: "6px 0 0" }}>{demoGenError}</p>}
                    {demoGenNotice && <p className="secondary-text" role="status" style={{ margin: "6px 0 0" }}>{demoGenNotice}</p>}
                  </div>
                )}

                <label className="field">
                  未装 Skill · 基准对照输出（可选，上限 {SKILL_DEMO_MAX_CHARS.toLocaleString()} 字）
                  <textarea
                    name="demoBaseline"
                    rows={5}
                    value={demoBaselineValue}
                    onChange={(e) => setDemoBaselineValue(e.target.value)}
                    maxLength={SKILL_DEMO_MAX_CHARS}
                    placeholder={demoRenderMode === "html" ? "粘贴未启用 Skill 时模型生成的普通 HTML 代码（内联样式，无外部资源）" : "粘贴未启用 Skill 时原生大模型的常规输出，用于左右对比"}
                  />
                </label>
                <label className="field">
                  启用 Skill · 升级产出预览（可选，上限 {SKILL_DEMO_MAX_CHARS.toLocaleString()} 字）
                  <textarea
                    name="demoOutcome"
                    rows={6}
                    value={demoOutcomeValue}
                    onChange={(e) => setDemoOutcomeValue(e.target.value)}
                    maxLength={SKILL_DEMO_MAX_CHARS}
                    placeholder={demoRenderMode === "html" ? "粘贴启用该 Skill 后的精致 HTML 代码（内联样式，无外部资源）" : "粘贴启用该 Skill 后的真实产出样例，成员在仓库点「效果对比」即可秒看"}
                  />
                </label>
              </>
            ) : (
              <label className="field">
                {kind === "guide" ? "结果检查方法（可选）" : "实际效果与经验"}
                <textarea
                  name="outcome"
                  rows={3}
                  defaultValue={draft.outcome}
                  maxLength={4000}
                  required={kind === "case"}
                />
              </label>
            )}
          </>
        )}

        {channel && (
          <div className="form-row">
            <label className="field">
              费用说明
              <input name="pricing" defaultValue={draft.pricing} maxLength={500} placeholder="金额、币种和账期，如 ¥29/月 或 0.8 折中转" />
            </label>
            <label className="field">
              地区与使用条件
              <input name="region" defaultValue={draft.region} maxLength={500} placeholder="国内直连/需代理、微信支付宝/外币卡" />
            </label>
          </div>
        )}

        {kind === "skill" && (
          <div className="form-row">
            <label className="field">
              版本
              <input name="version" defaultValue={draft.version} maxLength={60} placeholder="例如 1.0.0" />
            </label>
            <label className="field">
              许可证
              <input name="license" defaultValue={draft.license} maxLength={100} placeholder="例如 MIT" />
            </label>
          </div>
        )}

        <label className="field">
          标签
          <input name="tags" defaultValue={draft.tags} maxLength={160} placeholder="例如 编程，代码审查，省钱" />
        </label>

        <p className="secondary-text">
          {entry?.publishedAt ? "保存后，已登录的团队成员会看到本次修改。" : "保存后仅自己可见，可在「我的条目」中发布给团队。"}
        </p>
        {kind === "skill" && aiStatus.error && (
          <div className="notice" role="alert" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span>无法确认站长编辑权限（{aiStatus.error}），为防覆盖受限字段已暂停保存。</span>
            <button type="button" className="button small" onClick={() => void aiStatus.refresh()}>重试</button>
          </div>
        )}
        {error && <p className="notice page-error" role="alert">{error}</p>}
        <div className="form-actions">
          <button className="button primary" disabled={busy || skillPermPending}>
            {busy ? "保存中…" : skillPermPending ? "校验权限中…" : entry?.publishedAt ? "保存到团队" : "保存私有"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
