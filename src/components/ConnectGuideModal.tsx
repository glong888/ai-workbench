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
  | "deepseek"
  | "glmcoding"
  | "opencodego"
  | "subscription"
  | "local_shared"
  | "workbuddy"
  | "dsh"
  | "pi";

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
    id: "deepseek",
    title: "DeepSeek 官方余额",
    badge: "实时总余额（充值+赠金）",
    desc: "填任意一个 DeepSeek 官方 sk- Key 即可查看整户余额，可与本机同步搭配零重算。",
    icon: "key",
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
    badge: "单文件脚本 · 自动定时",
    desc: "下载单文件 Windows 同步脚本，免装 Git/Node 自动定时汇总 WorkBuddy Token 与积分。",
    icon: "laptop",
  },
  {
    id: "dsh",
    title: "DeepSeek Harness 本机同步",
    badge: "仅官号防重算 · 峰谷估算",
    desc: "Windows 零依赖脚本扫描本机 DSH 会话缓存，默认仅统计 deepseek-official 避免与中转站重算。",
    icon: "laptop",
  },
  {
    id: "pi",
    title: "Pi Agent 本机同步",
    badge: "单文件脚本 · Tokens 全采集",
    desc: "Windows 零依赖脚本扫描本机 pi 会话日志，自动汇总 Pi Agent / PI-Desktop 的 Tokens 与请求数。",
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
        : target === "deepseek"
          ? "deepseek"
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
    if (next === "sub2api" || next === "newapi" || next === "deepseek" || next === "glmcoding" || next === "opencodego") {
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
          credentialKind: activeAdapter === "sub2api" || activeAdapter === "deepseek" ? "model_key" : "account_token",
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
          credentialKind: activeAdapter === "sub2api" || activeAdapter === "deepseek" ? "model_key" : "account_token",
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
        : target === "dsh"
          ? "接入指引 · DeepSeek Harness 本机用量同步"
        : target === "pi"
          ? "接入指引 · Pi Agent 本机用量同步"
          : target === "local_shared"
          ? "接入指引 · Gemini（个人独享/共享）与 Codex 额度"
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
                WorkBuddy 本机用量同步（Windows 一键脚本）
              </strong>
              <span className="tag cyan">零依赖 · 对话内容不出本机</span>
            </div>
            <ol className={styles.stepList} style={{ fontSize: 13.5 }}>
              <li>前往同步页点击「下载 Windows 同步程序」保存脚本。</li>
              <li>打开 PowerShell，复制粘贴网页上的一键配置命令回车；首次配对时待窗口提示后再点「生成上传密钥」粘贴（已配对电脑会自动免密钥原地升级）。</li>
              <li>脚本自动完成首次上报并注册每 5 分钟后台静默增量任务（无黑框、免管理员权限），数据同步汇入总览、用量分析与全站模型榜。</li>
            </ol>
            <p className={styles.itemMuted}>
              只读扫描 <code>~/.workbuddy/projects/*/*.jsonl</code> 中的用量计数事件，不上传对话正文、代码或凭据；密钥 30 天有效，可随时撤销。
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

      {target === "dsh" && (
        <div className={styles.wizardBody}>
          <div className={styles.card} style={{ boxShadow: "none", background: "var(--accent-soft)", borderColor: "var(--accent-line)", gap: 10 }}>
            <div className={styles.cardHead}>
              <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Laptop size={16} style={{ color: "var(--cyan)" }} aria-hidden="true" />
                DeepSeek Harness（dsh）Windows 本机同步
              </strong>
              <span className="tag cyan">防重算白名单 · 峰谷单价估算</span>
            </div>
            <p className={styles.itemMuted}>
              下载单文件 PowerShell 脚本后，在 Windows PowerShell 粘贴一键配置命令即可自动识别 <code>DSH_HOME</code> / <code>~/.dsh</code> 并注册每 5 分钟后台静默增量任务（无黑框）；默认<strong>仅采集 <code>deepseek-official</code> 官方渠道</strong>，自动跳过其他中转站避免重复统计，并结合官方峰谷定价估算 CNY 花费。
            </p>
            <p className={styles.itemMuted}>
              只读扫描 <code>storages/session_projcache/sessions/*.json</code> 中的计数与模型信息，绝不上传对话正文、代码或 API Key；如需查看账户剩余余额，可在上一页同时添加「DeepSeek 官方余额」。
            </p>
            <div>
              <Link className="button small primary" href="/ai/dsh-connector" onClick={onClose}>
                前往 DeepSeek 本机同步 <ArrowRight size={14} aria-hidden="true" />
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

      {target === "pi" && (
        <div className={styles.wizardBody}>
          <div className={styles.card} style={{ boxShadow: "none", background: "var(--accent-soft)", borderColor: "var(--accent-line)", gap: 10 }}>
            <div className={styles.cardHead}>
              <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Laptop size={16} style={{ color: "var(--cyan)" }} aria-hidden="true" />
                Pi Agent（pi / PI-Desktop）Windows 本机同步
              </strong>
              <span className="tag cyan">Tokens · 本地定价 USD 估算</span>
            </div>
            <p className={styles.itemMuted}>
              下载单文件 PowerShell 脚本后，在 Windows PowerShell 粘贴一键配置命令即可自动识别 <code>PI_CODING_AGENT_DIR</code> / <code>~/.pi/agent</code> 并注册每 5 分钟后台静默增量任务（无黑框）；默认<strong>采集全部 provider</strong>，按消息时间戳归入北京时间日期，全窗口幂等覆盖不重算。
            </p>
            <p className={styles.itemMuted}>
              只读扫描 <code>sessions/*/*.jsonl</code> 中 assistant 消息的 <code>usage</code> 计数（input / output / cacheRead / cacheWrite / cost），绝不上传对话正文、代码或 API Key；pi 走的渠道若已作为中转站账户接入，可用白名单排除防止重复统计。
            </p>
            <div>
              <Link className="button small primary" href="/ai/pi-connector" onClick={onClose}>
                前往 Pi Agent 本机同步 <ArrowRight size={14} aria-hidden="true" />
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
                  个人独享 Gemini（Antigravity · 推荐 agy-cost 插件）
                </strong>
                <span className="tag cyan">剩余额度仅本人可见</span>
              </div>
              <p className={styles.itemMuted}>
                在 Antigravity「费用对账」中配对 <code>agy-cost</code>，即可自动同步本机用量和等效花费。只用桌面端的个人独享用户，推荐同时安装 <code>agy</code> CLI 1.5.22+ 并登录同一账号（平时照常只用桌面端），即可免 PowerTools 自动同步官方剩余百分比；也可使用 PowerTools 或网页手动校准。
                请求数与 Tokens 计入团队排行，等效花费可在个人设置中隐藏。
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
                  熟人共享 Gemini 额度池（推荐 agy-cost 插件）
                </strong>
                <span className="tag">多人合租 · 自动分摊</span>
              </div>
              <p className={styles.itemMuted}>
                和几位熟人共用套餐时，每人用自己的密钥同步用量。有本轮总池额度快照后，爱之家按成员用量分摊已用额度。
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
                  个人 Codex 额度
                </strong>
                <span className="tag">Linux / Windows</span>
              </div>
              <p className={styles.itemMuted}>
                Linux 使用 codex-cost 插件，Windows 使用 PowerShell 配置程序。同步官方额度和本机用量，随时查看周额度与重置时间。
              </p>
              <div>
                <Link className="button small" href="/ai/codex-connector" onClick={onClose}>
                  前往 Codex 额度 <ArrowRight size={14} aria-hidden="true" />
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
