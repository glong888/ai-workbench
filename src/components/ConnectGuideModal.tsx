"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  KeyRound,
  Laptop,
  LoaderCircle,
  Server,
  ShieldCheck,
  Sparkles,
  User,
  Users,
} from "lucide-react";
import { apiRequest } from "@/components/ClientPage";
import { Modal } from "@/components/Modal";
import {
  ADAPTER_CONNECT_GUIDES,
  CURRENCY_OPTIONS,
  SUBSCRIPTION_PRESETS,
  capabilityDisplayLabel,
  type SubscriptionPreset,
} from "@/lib/connect-guides";
import { parseMinor } from "@/lib/finance";
import type { Account } from "@/lib/types";
import styles from "@/app/(workbench)/discover/discover.module.css";

type GuideTarget =
  | "sub2api"
  | "newapi"
  | "glmcoding"
  | "opencodego"
  | "subscription"
  | "local_shared"
  | "workbuddy";

interface ConnectGuideModalProps {
  initialTarget?: GuideTarget | null;
  onClose: () => void;
  onSuccess: (message: string) => Promise<void> | void;
}

const SCENARIO_CARDS: ReadonlyArray<{
  id: GuideTarget;
  title: string;
  badge: string;
  desc: string;
  icon: "server" | "key" | "card" | "laptop";
}> = [
  {
    id: "sub2api",
    title: "Sub2API 中转站",
    badge: "查余额 + 按模型",
    desc: "手头有 Sub2API 站点和 sk- 模型 Key，想自动统计余额、每日消耗与各模型成本。",
    icon: "server",
  },
  {
    id: "newapi",
    title: "New API / One API",
    badge: "自动查余额",
    desc: "最常见的开源中转站面板；用个人设置里的「系统访问令牌」自动同步余额。",
    icon: "server",
  },
  {
    id: "glmcoding",
    title: "智谱 GLM Coding",
    badge: "5h / 周 / MCP",
    desc: "国内直连编程包月，填智谱开放平台 API Key 即可实时监控额度剩余比例。",
    icon: "key",
  },
  {
    id: "opencodego",
    title: "OpenCode Go",
    badge: "5h / 周 / 月",
    desc: "填入 OpenCode Go API Key，自动同步各周期额度与重置倒计时。",
    icon: "key",
  },
  {
    id: "subscription",
    title: "常规包月会员订阅",
    badge: "一键模板 + 提醒",
    desc: "ChatGPT Plus / Claude Pro / Gemini / Cursor 等无余额 API 的订阅，一键登记月费与续费日。",
    icon: "card",
  },
  {
    id: "local_shared",
    title: "Gemini / Codex 同步",
    badge: "个人独享 / 合租",
    desc: "个人独享 Gemini（无需家庭共享）、熟人共享额度池，或本机 Codex 额度同步。",
    icon: "laptop",
  },
  {
    id: "workbuddy",
    title: "WorkBuddy 本机同步",
    badge: "按天 × 模型用量",
    desc: "本机读取 WorkBuddy 的 model-usage 事件，聚合 Token 与积分后上报，不上传对话内容。",
    icon: "laptop",
  },
];

function ScenarioIcon({ kind }: { kind: "server" | "key" | "card" | "laptop" }) {
  if (kind === "server") return <Server size={16} aria-hidden="true" style={{ color: "var(--cyan)" }} />;
  if (kind === "key") return <KeyRound size={16} aria-hidden="true" style={{ color: "var(--cyan)" }} />;
  if (kind === "card") return <CreditCard size={16} aria-hidden="true" style={{ color: "var(--cyan)" }} />;
  return <Laptop size={16} aria-hidden="true" style={{ color: "var(--cyan)" }} />;
}

export function ConnectGuideModal({ initialTarget = null, onClose, onSuccess }: ConnectGuideModalProps) {
  const [target, setTarget] = useState<GuideTarget | null>(initialTarget);
  const [relayVariant, setRelayVariant] = useState<"newapi" | "oneapi">("newapi");

  // Auto-sync account form state
  const [accountName, setAccountName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [credential, setCredential] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [alsoCreateSub, setAlsoCreateSub] = useState(false);
  const [subPrice, setSubPrice] = useState("");
  const [subCurrency, setSubCurrency] = useState("CNY");
  const [subCycle, setSubCycle] = useState<"monthly" | "yearly" | "custom">("monthly");
  const [subRenewDate, setSubRenewDate] = useState("");

  // Standalone subscription form state
  const [presetId, setPresetId] = useState<string>("chatgpt-plus");
  const [stdSubName, setStdSubName] = useState("ChatGPT Plus");
  const [stdSubPrice, setStdSubPrice] = useState("20");
  const [stdSubCurrency, setStdSubCurrency] = useState("USD");
  const [stdSubCycle, setStdSubCycle] = useState<"monthly" | "yearly" | "custom">("monthly");
  const [stdSubRenew, setStdSubRenew] = useState("");
  const [stdSubAutoRenew, setStdSubAutoRenew] = useState(true);
  const [stdSubNotes, setStdSubNotes] = useState("OpenAI 个人会员");
  const [createManualCard, setCreateManualCard] = useState(false);

  const [probing, setProbing] = useState(false);
  const [probeSuccess, setProbeSuccess] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const activeAdapter: Exclude<Account["adapter"], "codex" | "manual"> | null =
    target === "sub2api"
      ? "sub2api"
      : target === "newapi"
        ? relayVariant
        : target === "glmcoding"
          ? "glmcoding"
          : target === "opencodego"
            ? "opencodego"
            : null;
  const activeGuide = activeAdapter ? ADAPTER_CONNECT_GUIDES[activeAdapter] : null;

  function chooseTarget(next: GuideTarget) {
    setTarget(next);
    setError("");
    setProbeSuccess("");
    if (next === "sub2api" || next === "newapi" || next === "glmcoding" || next === "opencodego") {
      const adapterKey = next === "newapi" ? relayVariant : next;
      const g = ADAPTER_CONNECT_GUIDES[adapterKey];
      setCurrency(g.defaultCurrency);
      setSubCurrency(g.defaultCurrency);
      setBaseUrl("");
      setCredential("");
      setAccountName("");
      setAlsoCreateSub(next === "glmcoding" || next === "opencodego");
      setSubPrice(next === "glmcoding" ? "40" : "");
      setSubCycle(next === "glmcoding" || next === "opencodego" ? "monthly" : "custom");
    }
  }

  function applySubscriptionPreset(preset: SubscriptionPreset) {
    setPresetId(preset.id);
    setStdSubName(preset.name);
    setStdSubPrice(preset.price);
    setStdSubCurrency(preset.currency);
    setStdSubCycle(preset.billingCycle);
    setStdSubNotes(preset.noteHint);
    setError("");
  }

  async function runDraftProbe() {
    if (!activeAdapter || probing) return;
    setProbing(true);
    setError("");
    setProbeSuccess("");
    try {
      const res = await apiRequest<{ ok: boolean; capabilities: Record<string, boolean> }>("/api/accounts/probe-draft", {
        method: "POST",
        body: JSON.stringify({
          name: accountName.trim() || "连接测试",
          kind: "relay",
          adapter: activeAdapter,
          baseUrl: activeGuide?.needsBaseUrl ? baseUrl.trim() : null,
          currency,
          siteTimezone: "Asia/Shanghai",
          credential: credential.trim(),
          credentialKind: activeAdapter === "sub2api" ? "model_key" : "account_token",
        }),
      });
      const supported = Object.entries(res.capabilities)
        .filter(([, ok]) => ok)
        .map(([key]) => capabilityDisplayLabel(key, activeAdapter));
      setProbeSuccess(`连接验证通过！已支持：${supported.join("、") || "基础账户认证"}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "连接测试失败");
    } finally {
      setProbing(false);
    }
  }

  async function submitAccount(event: FormEvent) {
    event.preventDefault();
    if (!activeAdapter || saving) return;
    setSaving(true);
    setError("");
    try {
      const created = await apiRequest<{ account: Account }>("/api/accounts", {
        method: "POST",
        body: JSON.stringify({
          name: accountName.trim(),
          kind: "relay",
          adapter: activeAdapter,
          baseUrl: activeGuide?.needsBaseUrl ? baseUrl.trim() : null,
          currency,
          siteTimezone: "Asia/Shanghai",
          credential: credential.trim(),
          credentialKind: activeAdapter === "sub2api" ? "model_key" : "account_token",
        }),
      });

      let msg = `已接入「${created.account.name}」，系统正在后台同步首次额度。`;
      if (alsoCreateSub) {
        const priceMinor = subPrice.trim() ? parseMinor(subPrice.trim()) : null;
        await apiRequest("/api/subscriptions", {
          method: "POST",
          body: JSON.stringify({
            name: created.account.name,
            priceMinor,
            currency: subCurrency,
            billingCycle: subCycle,
            renewDate: subRenewDate || null,
            autoRenew: subCycle !== "custom",
            manualUsed: "",
            notes: `已关联额度账户（${activeGuide?.title ?? activeAdapter}）`,
            accountId: created.account.id,
          }),
        });
        msg = `已接入「${created.account.name}」并同步登记到「订阅与账单」。`;
      }
      await onSuccess(msg);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败，请检查填写内容");
    } finally {
      setSaving(false);
    }
  }

  async function submitStandaloneSubscription(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      let linkedAccountId: number | null = null;
      if (createManualCard) {
        const createdAcc = await apiRequest<{ account: Account }>("/api/accounts", {
          method: "POST",
          body: JSON.stringify({
            name: stdSubName.trim(),
            kind: "relay",
            adapter: "manual",
            baseUrl: null,
            currency: stdSubCurrency,
            siteTimezone: "Asia/Shanghai",
          }),
        });
        linkedAccountId = createdAcc.account.id;
      }

      const priceMinor = stdSubPrice.trim() ? parseMinor(stdSubPrice.trim()) : null;
      await apiRequest("/api/subscriptions", {
        method: "POST",
        body: JSON.stringify({
          name: stdSubName.trim(),
          priceMinor,
          currency: stdSubCurrency,
          billingCycle: stdSubCycle,
          renewDate: stdSubRenew || null,
          autoRenew: stdSubAutoRenew,
          manualUsed: "",
          notes: stdSubNotes.trim(),
          accountId: linkedAccountId,
        }),
      });

      await onSuccess(
        linkedAccountId
          ? `已登记订阅「${stdSubName.trim()}」，并在「账户与用量」创建了手动额度卡片。`
          : `已登记订阅「${stdSubName.trim()}」，到期前 14 天会在首页自动提醒。`,
      );
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存订阅失败，请检查金额与币种");
    } finally {
      setSaving(false);
    }
  }

  const modalTitle = !target
    ? "接入指引 · 30 秒接好你的订阅或中转站"
    : target === "subscription"
      ? "接入指引 · 登记常规包月订阅"
      : target === "workbuddy"
        ? "接入指引 · WorkBuddy 本机用量同步"
        : target === "local_shared"
          ? "接入指引 · Gemini（个人独享/共享）与 Codex 本机同步"
        : `接入指引 · ${activeGuide?.title ?? "接入账户"}`;

  return (
    <Modal title={modalTitle} size="wide" onClose={() => { if (!saving && !probing) onClose(); }}>
      {!target && (
        <div className={styles.wizardBody}>
          <p className="secondary-text" style={{ margin: 0, lineHeight: 1.6 }}>
            不确定该在「账户与用量」还是「订阅与账单」添加？直接按你手头在用的服务选一张卡片，系统会告诉你去哪找 Key、先帮你测通，再一步同步到账单：
          </p>
          <div className={styles.wizardChoiceList}>
            {SCENARIO_CARDS.map((card) => (
              <button
                key={card.id}
                type="button"
                className={styles.wizardOption}
                onClick={() => chooseTarget(card.id)}
              >
                <div className={styles.wizardOptionTop} style={{ flexWrap: "wrap" }}>
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 7, whiteSpace: "nowrap" }}>
                    <ScenarioIcon kind={card.icon} />
                    {card.title}
                  </strong>
                  <span className="tag cyan" style={{ whiteSpace: "nowrap" }}>{card.badge}</span>
                </div>
                <span>{card.desc}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {activeGuide && activeAdapter && (
        <form className="form" onSubmit={submitAccount}>
          <div
            style={{
              padding: "13px 15px",
              borderRadius: "var(--radius-md)",
              background: "var(--accent-soft)",
              border: "1px solid var(--accent-line)",
              display: "grid",
              gap: 8,
            }}
          >
            <div className={styles.cardHead} style={{ alignItems: "center" }}>
              <strong style={{ fontSize: 14.5, color: "var(--forest)" }}>怎么拿到地址和密钥？（3 步照做）</strong>
              <span className="tag cyan">{activeGuide.badge}</span>
            </div>
            <ol className={styles.stepList} style={{ fontSize: 13.5 }}>
              {activeGuide.steps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ol>
            <p className="secondary-text" style={{ margin: 0, fontSize: 13, color: "var(--amber)" }}>
              {activeGuide.pitfall}
            </p>
          </div>

          {target === "newapi" && (
            <div className={styles.chipRow} role="group" aria-label="中转面板类型">
              <span className="secondary-text" style={{ fontSize: 13.5 }}>面板类型：</span>
              {(
                [
                  ["newapi", "New API（推荐默认）"],
                  ["oneapi", "One API 经典版"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={styles.chipBtn}
                  aria-pressed={relayVariant === id}
                  onClick={() => {
                    setRelayVariant(id);
                    setProbeSuccess("");
                    setError("");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <div className="form-row">
            <label className="field">
              给这个账户起个名字
              <input
                required
                maxLength={100}
                value={accountName}
                onChange={(e) => setAccountName(e.target.value)}
                placeholder={activeGuide.defaultNamePlaceholder}
              />
            </label>
            <div className="field">
              <label htmlFor="guide-account-currency">显示币种</label>
              <select
                id="guide-account-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {CURRENCY_OPTIONS.map((c) => (
                  <option key={c.code} value={c.code}>{c.label}</option>
                ))}
              </select>
            </div>
          </div>

          {activeGuide.needsBaseUrl && (
            <label className="field">
              中转站地址
              <input
                type="url"
                required
                value={baseUrl}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setProbeSuccess("");
                }}
                placeholder={activeGuide.urlPlaceholder}
              />
            </label>
          )}

          <label className="field">
            {activeGuide.keyLabel}
            <input
              type="password"
              required
              autoComplete="new-password"
              value={credential}
              onChange={(e) => {
                setCredential(e.target.value);
                setProbeSuccess("");
              }}
              placeholder={activeGuide.keyPlaceholder}
            />
          </label>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
            <button
              type="button"
              className="button small"
              disabled={probing || saving || !credential.trim() || (activeGuide.needsBaseUrl && !baseUrl.trim())}
              onClick={() => void runDraftProbe()}
            >
              {probing ? <LoaderCircle size={14} className="sync-spinner" aria-hidden="true" /> : <ShieldCheck size={14} aria-hidden="true" />}
              {probing ? "正在验证连接…" : "先测试连接（推荐）"}
            </button>
            {probeSuccess && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 13.5, color: "var(--forest)", fontWeight: 600 }}>
                <CheckCircle2 size={15} aria-hidden="true" />
                {probeSuccess}
              </span>
            )}
          </div>

          <div
            style={{
              padding: "12px 14px",
              borderRadius: "var(--radius-md)",
              background: "var(--panel-soft)",
              border: "1px solid var(--line)",
              display: "grid",
              gap: 10,
            }}
          >
            <label className="check-label">
              <input
                type="checkbox"
                checked={alsoCreateSub}
                onChange={(e) => setAlsoCreateSub(e.target.checked)}
              />
              <span>同时登记到「订阅与账单」（自动关联此账户，统一统计月花费与续费提醒）</span>
            </label>
            {alsoCreateSub && (
              <div className="form-row">
                <label className="field">
                  套餐或月预算金额
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={subPrice}
                    onChange={(e) => setSubPrice(e.target.value)}
                    placeholder="如 40 或 100（可留空）"
                  />
                </label>
                <div className="field">
                  <label htmlFor="guide-sub-currency">账单币种</label>
                  <select
                    id="guide-sub-currency"
                    value={subCurrency}
                    onChange={(e) => setSubCurrency(e.target.value)}
                  >
                    {CURRENCY_OPTIONS.map((c) => (
                      <option key={c.code} value={c.code}>{c.code}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="guide-sub-cycle">账期</label>
                  <select
                    id="guide-sub-cycle"
                    value={subCycle}
                    onChange={(e) => setSubCycle(e.target.value as "monthly" | "yearly" | "custom")}
                  >
                    <option value="monthly">每月包月</option>
                    <option value="yearly">每年包年</option>
                    <option value="custom">按量 / 自定义</option>
                  </select>
                </div>
                <label className="field">
                  下次续费日（可选）
                  <input type="date" value={subRenewDate} onChange={(e) => setSubRenewDate(e.target.value)} />
                </label>
              </div>
            )}
          </div>

          {error && <p className="notice" role="alert">{error}</p>}

          <div className={styles.wizardFooter}>
            <button type="button" className="button" disabled={saving || probing} onClick={() => { setTarget(null); setError(""); setProbeSuccess(""); }}>
              <ArrowLeft size={14} aria-hidden="true" />
              重选类型
            </button>
            <button type="submit" className="button primary" disabled={saving || probing}>
              <Sparkles size={14} aria-hidden="true" />
              {saving ? "正在接入…" : alsoCreateSub ? "保存账户并登记订阅" : "保存并开始同步"}
            </button>
          </div>
        </form>
      )}

      {target === "subscription" && (
        <form className="form" onSubmit={submitStandaloneSubscription}>
          <div style={{ display: "grid", gap: 8 }}>
            <span className="secondary-text" style={{ fontSize: 13.5 }}>
              点常见套餐一键预填价格与币种（适合 ChatGPT / Claude / Gemini / Cursor 等无余额 API 的会员）：
            </span>
            <div className={styles.chipRow} role="group" aria-label="常见 AI 订阅预设">
              {SUBSCRIPTION_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={styles.chipBtn}
                  aria-pressed={presetId === preset.id}
                  onClick={() => applySubscriptionPreset(preset)}
                >
                  {preset.label} · {preset.currency === "CNY" ? `¥${preset.price}` : `$${preset.price}`}
                </button>
              ))}
            </div>
          </div>

          <div className="form-row">
            <label className="field">
              订阅服务名称
              <input
                required
                maxLength={100}
                value={stdSubName}
                onChange={(e) => setStdSubName(e.target.value)}
                placeholder="例如 ChatGPT Plus"
              />
            </label>
            <label className="field">
              金额
              <input
                type="number"
                min="0"
                step="0.01"
                value={stdSubPrice}
                onChange={(e) => setStdSubPrice(e.target.value)}
                placeholder="留空表示未知"
              />
            </label>
            <div className="field">
              <label htmlFor="guide-std-currency">币种</label>
              <select
                id="guide-std-currency"
                value={stdSubCurrency}
                onChange={(e) => setStdSubCurrency(e.target.value)}
              >
                {CURRENCY_OPTIONS.map((c) => (
                  <option key={c.code} value={c.code}>{c.label}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-row">
            <div className="field">
              <label htmlFor="guide-std-cycle">账期</label>
              <select
                id="guide-std-cycle"
                value={stdSubCycle}
                onChange={(e) => setStdSubCycle(e.target.value as "monthly" | "yearly" | "custom")}
              >
                <option value="monthly">每月</option>
                <option value="yearly">每年</option>
                <option value="custom">自定义 / 一次性</option>
              </select>
            </div>
            <label className="field">
              下次续费或到期日（可选）
              <input type="date" value={stdSubRenew} onChange={(e) => setStdSubRenew(e.target.value)} />
            </label>
          </div>

          <label className="check-label">
            <input type="checkbox" checked={stdSubAutoRenew} onChange={(e) => setStdSubAutoRenew(e.target.checked)} />
            <span>到期自动续费（提前 14 天会在工作台总览提醒）</span>
          </label>

          <label className="check-label">
            <input type="checkbox" checked={createManualCard} onChange={(e) => setCreateManualCard(e.target.checked)} />
            <span>顺便在「账户与用量」建一张手动额度卡片（方便手动记录剩余次数）</span>
          </label>

          <label className="field">
            备注（可选）
            <input
              maxLength={200}
              value={stdSubNotes}
              onChange={(e) => setStdSubNotes(e.target.value)}
              placeholder="例如：美区 Apple 礼品卡代扣 / 团队拼车"
            />
          </label>

          {error && <p className="notice" role="alert">{error}</p>}

          <div className={styles.wizardFooter}>
            <button type="button" className="button" disabled={saving} onClick={() => { setTarget(null); setError(""); }}>
              <ArrowLeft size={14} aria-hidden="true" />
              重选类型
            </button>
            <button type="submit" className="button primary" disabled={saving}>
              {saving ? "保存中…" : "保存订阅"}
            </button>
          </div>
        </form>
      )}


      {target === "workbuddy" && (
        <div className={styles.wizardBody}>
          <div className={styles.card} style={{ boxShadow: "none", background: "var(--accent-soft)", borderColor: "var(--accent-line)", gap: 10 }}>
            <div className={styles.cardHead}>
              <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Laptop size={16} style={{ color: "var(--cyan)" }} aria-hidden="true" />
                WorkBuddy 本机用量同步
              </strong>
              <span className="tag cyan">只上报聚合用量 · 不碰对话内容</span>
            </div>
            <ol className={styles.stepList} style={{ fontSize: 13.5 }}>
              <li>在运行 WorkBuddy 桌面端的电脑上检出本仓库并 <code>npm ci</code>。</li>
              <li>打开同步页生成一次性上传密钥，在终端运行 <code>setup</code> 命令并在隐藏提示中粘贴。</li>
              <li>运行 <code>sync</code> 验证上报；之后设为计划任务或交给 WorkBuddy 自动化定时执行。</li>
            </ol>
            <p className={styles.itemMuted}>
              读取 <code>~/.workbuddy/projects/*/*.jsonl</code> 里的 <code>model-usage</code>、<code>credit-usage</code>、<code>context-usage</code> 事件，聚合成「按天 × 按模型」的 Token 与积分；快照 24 小时后自动显示为未知，密钥 30 天有效、可随时撤销。
            </p>
            <div>
              <Link className="button small primary" href="/ai/workbuddy-connector" onClick={onClose}>
                前往 WorkBuddy 本机同步 <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
          </div>

          <div className={styles.wizardFooter}>
            <button type="button" className="button" onClick={() => setTarget(null)}>
              <ArrowLeft size={14} aria-hidden="true" />
              返回上一页
            </button>
            <button type="button" className="button" onClick={onClose}>关闭</button>
          </div>
        </div>
      )}

      {target === "local_shared" && (
        <div className={styles.wizardBody}>
          <div className={styles.wizardChoiceList}>
            <div className={styles.card} style={{ boxShadow: "none", background: "var(--accent-soft)", borderColor: "var(--accent-line)", gap: 10 }}>
              <div className={styles.cardHead}>
                <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <User size={16} style={{ color: "var(--cyan)" }} aria-hidden="true" />
                  个人独享 Gemini（Antigravity）
                </strong>
                <span className="tag cyan">无需家庭共享 · 仅自己可见</span>
              </div>
              <p className={styles.itemMuted}>
                单人使用 Antigravity CLI / 桌面端即可直接接入：只读同步本机 5 小时/周剩余额度与等效花费，数据严格私有，多台电脑复用同一上传密钥自动累加。
              </p>
              <div>
                <Link className="button small primary" href="/ai/quota?create=solo" onClick={onClose}>
                  新建个人 Gemini 额度 <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className={styles.card} style={{ boxShadow: "none", background: "var(--panel-soft)", gap: 10 }}>
              <div className={styles.cardHead}>
                <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Users size={16} style={{ color: "var(--cyan)" }} aria-hidden="true" />
                  熟人共享 Gemini 额度池
                </strong>
                <span className="tag">多人合租 · 自动分摊</span>
              </div>
              <p className={styles.itemMuted}>
                和几位熟人共用同一个 Antigravity / Gemini 套餐时，创建共享池并添加成员，每人用本机脚本同步后自动按真实用量换算占比。
              </p>
              <div>
                <Link className="button small" href="/ai/quota?create=shared" onClick={onClose}>
                  前往共享额度池 <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className={styles.card} style={{ boxShadow: "none", background: "var(--panel-soft)", gap: 10 }}>
              <div className={styles.cardHead}>
                <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Laptop size={16} style={{ color: "var(--cyan)" }} aria-hidden="true" />
                  个人 Codex 本机额度同步
                </strong>
                <span className="tag">Windows 一键脚本</span>
              </div>
              <p className={styles.itemMuted}>
                生成一次性上传密钥并下载 PowerShell 配置脚本，即可从本机 Codex 桌面端自动同步 5 小时/周额度窗口，无需把账号密码存到服务器。
              </p>
              <div>
                <Link className="button small" href="/ai/codex-connector" onClick={onClose}>
                  前往 Codex 本机同步 <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </div>
            </div>
          </div>

          <div className={styles.wizardFooter}>
            <button type="button" className="button" onClick={() => setTarget(null)}>
              <ArrowLeft size={14} aria-hidden="true" />
              返回上一页
            </button>
            <button type="button" className="button" onClick={onClose}>关闭</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
