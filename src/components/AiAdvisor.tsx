"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  ExternalLink,
  LoaderCircle,
  Newspaper,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trophy,
  X,
} from "lucide-react";
import { useIsAdmin } from "@/components/AdminContext";
import { apiRequest, useApi } from "@/components/ClientPage";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import {
  ADVISOR_BUDGETS,
  ADVISOR_CONCERNS,
  ADVISOR_ENVIRONMENTS,
  PRIMARY_GOALS,
  QUICK_PROMPTS,
  labelOfBudget,
  labelOfEnv,
  type AdvisorBudget,
  type AdvisorConcern,
  type AdvisorEnvironment,
  type AdvisorInput,
  type DeterministicRecommendation,
  type HydratedAiPlan,
  type PrimaryGoal,
  type QuickPromptPreset,
  type ResolvedChannelItem,
} from "@/lib/ai-advisor";
import { AI_CATALOG_CATEGORIES, type AiCatalogCategory, type AiToolAccess } from "@/lib/ai-catalog";
import type { OwnedStackSummary } from "@/lib/discover-context";
import { boardHealth, BOARD_SOURCES, LEADERBOARD_CATEGORIES, LEADERBOARD_CATEGORY_META, type BoardStatus, type LeaderboardCategory } from "@/lib/ai-radar";
import { relativeDay, shanghaiDay } from "@/lib/model-timeline";
import radarStyles from "@/app/(workbench)/discover/radar.module.css";
import styles from "@/app/(workbench)/discover/discover.module.css";

interface HubCatalogItem {
  id: string;
  name: string;
  category: AiCatalogCategory;
  tagline: string;
  access: AiToolAccess;
  accessLabel: string;
  payment: "free" | "cn_pay" | "global_card";
  priceHint: string;
  url: string;
  primaryLabel: string;
  secondaryUrl: string | null;
  secondaryLabel: string | null;
  workbenchHref: string | null;
  workbenchLabel: string | null;
  featured: boolean;
  owned: boolean;
  hotBadge: string | null;
}

interface HubChannelItem {
  id: string;
  title: string;
  task: string;
  pricing: string;
  region: string;
  model: string;
  tags: string;
  author: string;
  url: string | null;
  shareHref: string;
  updatedAt: string;
}

interface HubResponse {
  userId: number;
  aiConfig: { enabled: boolean; dailyUserLimit: number; remainingToday: number };
  ownedStack: OwnedStackSummary;
  catalog: HubCatalogItem[];
  skillSearch: Array<{ id: string; title: string; tool: string; task: string }>;
  channels: HubChannelItem[];
  skillsSummary: {
    total: number;
    publishedIds: string[];
    publishedMeta?: Record<string, {
      distribution: "inline" | "cli" | "link";
      installCmd: string;
      sourceUrl: string | null;
      downloadHref: string | null;
    }>;
    featured: Array<{
      id: string;
      title: string;
      task: string;
      tool: string;
      author: string;
      distribution?: "inline" | "cli" | "link";
      installCmd?: string;
      sourceUrl?: string | null;
      downloadHref: string | null;
      shareHref: string;
    }>;
  };
  radarPulse: {
    nowIso: string;
    today: string;
    recentModels: Array<{ name: string; vendor: string; releasedAt: string; modelId: string }>;
    modelsCheckedAt?: string | null;
    modelsError?: string;
    boardStatus?: Record<LeaderboardCategory, BoardStatus>;
    topVision: { modelName: string; vendor: string; score: number | null } | null;
    topText: { modelName: string; vendor: string; score: number | null } | null;
    topCode: { modelName: string; vendor: string; score: number | null } | null;
    latestRelease: { name: string; vendor: string; releasedAt: string } | null;
    teamHotModels: Array<{ model: string; userCount: number; requests: number }>;
  };
  latestDigest: {
    issueTitle: string;
    publishedAt: string;
    entryCount: number;
    highlights: string[];
    sourceUrl: string | null;
  } | null;
}

type AiPlanWithMeta = HydratedAiPlan & { cached: boolean; model: string; createdAt: string };

interface RecommendResponse {
  userId?: number;
  baseline: DeterministicRecommendation;
  aiPlan: AiPlanWithMeta | null;
  aiError?: string | null;
  aiSkippedReason?: "strict_local" | null;
  ownedStack?: OwnedStackSummary;
  aiMeta: { enabled: boolean; dailyLimit: number; remainingToday: number };
}

interface SavedReport {
  userId: number;
  input: AdvisorInput;
  baseline: DeterministicRecommendation;
  aiPlan: AiPlanWithMeta | null;
  aiSkippedReason?: "strict_local" | null;
  sourceLabel: string;
  presetId?: string;
  savedAt: string;
}

interface SavedPrefs {
  budget: AdvisorBudget;
  environment: AdvisorEnvironment;
}

const emptyHub: HubResponse = {
  userId: 0,
  aiConfig: { enabled: false, dailyUserLimit: 20, remainingToday: 0 },
  ownedStack: { ownedToolIds: [], ownedLabels: [], hasRelayAccount: false },
  catalog: [],
  skillSearch: [],
  channels: [],
  skillsSummary: { total: 0, publishedIds: [], featured: [] },
  radarPulse: { nowIso: "", today: "", recentModels: [], topVision: null, topText: null, topCode: null, latestRelease: null, teamHotModels: [] },
  latestDigest: null,
};

const reportListeners = new Set<() => void>();
const prefsListeners = new Set<() => void>();
let reportCache: { key: string; raw: string | null; parsed: SavedReport | null } = {
  key: "",
  raw: null,
  parsed: null,
};
let prefsCache: { key: string; raw: string | null; parsed: SavedPrefs | null } = {
  key: "",
  raw: null,
  parsed: null,
};

function reportKeyForUser(userId: number): string {
  return `aiw_advisor_report_v6_u${userId}`;
}

function prefsKeyForUser(userId: number): string {
  return `aiw_advisor_prefs_v1_u${userId}`;
}

function subscribeReports(listener: () => void) {
  reportListeners.add(listener);
  return () => {
    reportListeners.delete(listener);
  };
}

function subscribePrefs(listener: () => void) {
  prefsListeners.add(listener);
  return () => {
    prefsListeners.delete(listener);
  };
}

function readUserReport(userId: number): SavedReport | null {
  if (!userId || typeof window === "undefined") return null;
  const key = reportKeyForUser(userId);
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    reportCache = { key, raw: null, parsed: null };
    return null;
  }
  if (reportCache.key === key && reportCache.raw === raw) {
    return reportCache.parsed;
  }
  let parsed: SavedReport | null = null;
  if (raw) {
    try {
      const candidate = JSON.parse(raw) as SavedReport;
      const b = candidate?.baseline;
      const ai = candidate?.aiPlan;
      const baselineValid =
        Boolean(b?.primary?.id) &&
        Array.isArray(b?.primary?.models) &&
        Array.isArray(b?.fitReasons) &&
        Array.isArray(b?.pitfalls) &&
        Array.isArray(b?.buyingMatrix) &&
        Array.isArray(b?.resolvedLaunchTools) &&
        Array.isArray(b?.resolvedSteps) &&
        Array.isArray(b?.resolvedAlternatives) &&
        Array.isArray(b?.resolvedChannels) &&
        Array.isArray(b?.resolvedSkills);
      const aiValid =
        ai === null ||
        (Boolean(ai) &&
          typeof ai.headline === "string" &&
          Array.isArray(ai.primaryModels) &&
          Array.isArray(ai.pitfalls) &&
          Array.isArray(ai.resolvedLaunchTools) &&
          Array.isArray(ai.resolvedSteps) &&
          Array.isArray(ai.resolvedAlternatives) &&
          Array.isArray(ai.resolvedChannels) &&
          Array.isArray(ai.resolvedSkills));
      if (candidate && candidate.userId === userId && baselineValid && aiValid) {
        parsed = candidate;
      }
    } catch {
      parsed = null;
    }
  }
  reportCache = { key, raw, parsed };
  return parsed;
}

function writeUserReport(userId: number, next: SavedReport | null) {
  if (!userId || typeof window === "undefined") return;
  const key = reportKeyForUser(userId);
  try {
    if (next === null) {
      window.localStorage.removeItem(key);
      reportCache = { key, raw: null, parsed: null };
    } else {
      const raw = JSON.stringify(next);
      window.localStorage.setItem(key, raw);
      reportCache = { key, raw, parsed: next };
    }
  } catch {
    // Storage disabled or quota exceeded; callers also hold in-memory sessionReport state.
  }
  for (const listener of reportListeners) listener();
}

function readUserPrefs(userId: number): SavedPrefs | null {
  if (!userId || typeof window === "undefined") return null;
  const key = prefsKeyForUser(userId);
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    prefsCache = { key, raw: null, parsed: null };
    return null;
  }
  if (prefsCache.key === key && prefsCache.raw === raw) {
    return prefsCache.parsed;
  }
  let parsed: SavedPrefs | null = null;
  if (raw) {
    try {
      const candidate = JSON.parse(raw) as Partial<SavedPrefs>;
      const validBudgets = new Set<string>(ADVISOR_BUDGETS.map((b) => b.id));
      const validEnvs = new Set<string>(ADVISOR_ENVIRONMENTS.map((e) => e.id));
      if (
        candidate.budget &&
        validBudgets.has(candidate.budget) &&
        candidate.environment &&
        validEnvs.has(candidate.environment)
      ) {
        parsed = { budget: candidate.budget, environment: candidate.environment };
      }
    } catch {
      parsed = null;
    }
  }
  prefsCache = { key, raw, parsed };
  return parsed;
}

function writeUserPrefs(userId: number, next: SavedPrefs) {
  if (!userId || typeof window === "undefined") return;
  const key = prefsKeyForUser(userId);
  try {
    const raw = JSON.stringify(next);
    window.localStorage.setItem(key, raw);
    prefsCache = { key, raw, parsed: next };
  } catch {}
  for (const listener of prefsListeners) listener();
}

function accessBadgeTone(access: AiToolAccess): string {
  if (access === "cn_direct") return "cyan";
  if (access === "proxy") return "warn";
  return "";
}

type PortalTab = "featured" | AiCatalogCategory | "channels";

function DiscoverHighlights({ data, loading, onScenario }: { data: HubResponse; loading: boolean; onScenario: (query: string) => void }) {
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  const pulse = data.radarPulse;
  const tops = { text: pulse.topText, code: pulse.topCode, vision: pulse.topVision };
  const linkFor = (id: string) => ({ pathname: "/discover/rankings", query: { tab: "releases", q: id } });
  const matches = (text: string) => text.toLowerCase().includes(q);
  return (
    <div className={radarStyles.stack}>
      <div className={radarStyles.finder}>
        <label><Search size={18} /><input type="search" placeholder="搜索新模型、工具、Skill 或使用场景" value={search} onChange={e => setSearch(e.target.value)} /></label>
        {q && <div className={radarStyles.quickLinks} aria-label="发现搜索结果">
          {pulse.recentModels.filter(m => matches(`${m.name} ${m.vendor} ${m.modelId}`)).slice(0, 5).map(m => (
            <Link key={m.modelId} href={linkFor(m.modelId)}>模型 · {m.name}</Link>
          ))}
          {data.catalog.filter(t => matches(`${t.name} ${t.tagline}`)).slice(0, 5).map(t => (
            <a key={t.id} href={t.url} target="_blank" rel="noopener noreferrer">工具 · {t.name} ↗</a>
          ))}
          {data.skillSearch.filter(sk => matches(`${sk.title} ${sk.tool} ${sk.task}`)).slice(0, 5).map(sk => (
            <Link key={sk.id} href={`/share/${sk.id}`}>Skill · {sk.title}</Link>
          ))}
          {QUICK_PROMPTS.filter(p => matches(`${p.label} ${p.query}`)).slice(0, 3).map(p => (
            <button type="button" key={p.id} onClick={() => onScenario(p.query)}>场景 · {p.label}</button>
          ))}
          <button type="button" onClick={() => onScenario(search.trim())}>用这句话选工具 →</button>
        </div>}
      </div>
      <div className={radarStyles.panels}>
        <section className={radarStyles.panel}>
          <div className={radarStyles.panelTitle}><CalendarDays size={17}/><h2>最近上线</h2>
            <Link href="/discover/rankings?tab=releases">查看时间轴 →</Link>
          </div>
          {pulse.recentModels.slice(0, 3).map(m => {
            const day = shanghaiDay(m.releasedAt);
            return <Link key={m.modelId} className={radarStyles.preview} href={linkFor(m.modelId)}>
              <span>{relativeDay(pulse.today, day)} · {day.slice(5).replace("-", "/")}</span>
              <strong>{m.name}</strong><small>{m.vendor}</small>
            </Link>;
          })}
          {!pulse.recentModels.length && <p className="secondary-text">{loading ? "正在读取…" : pulse.modelsCheckedAt ? "近两个月暂无收录" : "等待首次同步"}</p>}
          {pulse.modelsError && <p className={radarStyles.warning}>模型同步异常</p>}
        </section>
        <section className={radarStyles.panel}>
          <div className={radarStyles.panelTitle}><Trophy size={17}/><h2>各榜第一名</h2><Link href="/discover/rankings">完整榜单 →</Link></div>
          {LEADERBOARD_CATEGORIES.map(cat => {
            const board = pulse.boardStatus?.[cat];
            const health = board && boardHealth(board, Date.parse(pulse.nowIso));
            return <Link key={cat} className={radarStyles.preview} href={`/discover/rankings?category=${cat}`}>
              <span>{LEADERBOARD_CATEGORY_META[cat].label}</span>
              <strong>{tops[cat]?.modelName ?? (loading ? "正在读取…" : "暂无数据")}</strong>
              {board && <small>{health === "已检查" ? BOARD_SOURCES[board.provider].label : health}</small>}
            </Link>;
          })}
        </section>
      </div>
    </div>
  );
}

export function AiAdvisor() {
  const isAdmin = useIsAdmin();
  const params = useSearchParams();
  const autoFocusInput = params.get("wizard") === "1";
  const hub = useApi<HubResponse>("/api/discover/hub", emptyHub);

  // Remove legacy global (non-user-scoped) v4 storage key once so switching accounts never leaves residue.
  useEffect(() => {
    try {
      window.localStorage.removeItem("aiw_advisor_report_v4");
    } catch {}
  }, []);

  // Keying the workspace by userId guarantees complete reset of form state, overrides,
  // in-memory report, and in-flight requests whenever the authenticated account switches.
  return (
    <AiAdvisorWorkspace
      key={hub.data.userId}
      hub={hub}
      isAdmin={isAdmin}
      autoFocusInput={autoFocusInput}
    />
  );
}

function AiAdvisorWorkspace({
  hub,
  isAdmin,
  autoFocusInput,
}: {
  hub: { data: HubResponse; loading: boolean; error: string; refresh: () => Promise<void> };
  isAdmin: boolean;
  autoFocusInput: boolean;
}) {
  const userId = hub.data.userId;
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const storedReport = useSyncExternalStore(
    subscribeReports,
    () => readUserReport(userId),
    () => null,
  );
  const savedPrefs = useSyncExternalStore(
    subscribePrefs,
    () => readUserPrefs(userId),
    () => null,
  );

  // In-memory state carries freshly generated results even if localStorage is disabled/full.
  const [sessionReport, setSessionReport] = useState<SavedReport | null>(null);
  const [clearedStored, setClearedStored] = useState(false);

  // Command bar inputs
  const [queryText, setQueryText] = useState("");
  const [budgetOverride, setBudgetOverride] = useState<AdvisorBudget | null>(null);
  const [envOverride, setEnvOverride] = useState<AdvisorEnvironment | null>(null);
  const [selectedGoals, setSelectedGoals] = useState<PrimaryGoal[]>([]);
  const [selectedConcerns, setSelectedConcerns] = useState<AdvisorConcern[]>([]);
  const [includeMyStack, setIncludeMyStack] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Report & async request state
  const [reportExpanded, setReportExpanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [enhancingAi, setEnhancingAi] = useState(false);
  const [pageError, setPageError] = useState("");
  const [aiError, setAiError] = useState("");

  // Portal (One-Stop AI Launchpad) state
  const [portalTab, setPortalTab] = useState<PortalTab>("featured");
  const [portalSearch, setPortalSearch] = useState("");
  const [portalCnOnly, setPortalCnOnly] = useState(false);
  const [portalFreeOnly, setPortalFreeOnly] = useState(false);

  // Concurrency & cross-account cancellation guards
  const reqSeqRef = useRef(0);
  const activeUserIdRef = useRef(userId);
  const abortRef = useRef<AbortController | null>(null);

  const effectiveBudget: AdvisorBudget = budgetOverride ?? savedPrefs?.budget ?? "any";
  const effectiveEnv: AdvisorEnvironment = envOverride ?? savedPrefs?.environment ?? "any";
  const currentReport: SavedReport | null = clearedStored
    ? null
    : (sessionReport ?? (storedReport && storedReport.userId === userId ? storedReport : null));

  useEffect(() => {
    activeUserIdRef.current = userId;
    return () => {
      abortRef.current?.abort();
    };
  }, [userId]);

  useEffect(() => {
    if (autoFocusInput) {
      inputRef.current?.focus();
    }
  }, [autoFocusInput]);

  function handleSelectBudget(next: AdvisorBudget) {
    setBudgetOverride(next);
    if (userId > 0) writeUserPrefs(userId, { budget: next, environment: effectiveEnv });
  }

  function handleSelectEnv(next: AdvisorEnvironment) {
    setEnvOverride(next);
    if (userId > 0) writeUserPrefs(userId, { budget: effectiveBudget, environment: next });
  }

  function toggleGoal(goal: PrimaryGoal) {
    setSelectedGoals((prev) => (prev.includes(goal) ? prev.filter((g) => g !== goal) : [...prev, goal]));
  }

  function toggleConcern(concern: AdvisorConcern) {
    setSelectedConcerns((prev) => (prev.includes(concern) ? prev.filter((c) => c !== concern) : [...prev, concern]));
  }

  async function fetchAiDeepReview(
    targetReport: SavedReport,
    seq: number,
    signal: AbortSignal,
    bypassCache: boolean,
  ) {
    setEnhancingAi(true);
    setAiError("");
    try {
      const payload: AdvisorInput = {
        ...targetReport.input,
        schemaVersion: 2,
        expectedUserId: targetReport.userId,
        enhanceWithAi: true,
        bypassCache,
      };
      const data = await apiRequest<RecommendResponse>("/api/ai/recommend", {
        method: "POST",
        body: JSON.stringify(payload),
        signal,
      });
      if (
        signal.aborted ||
        reqSeqRef.current !== seq ||
        activeUserIdRef.current !== targetReport.userId ||
        (data.userId !== undefined && data.userId !== targetReport.userId)
      ) {
        return;
      }
      const nextSkipped = data.aiSkippedReason ?? null;
      const updatedReport: SavedReport = {
        ...targetReport,
        input: payload,
        baseline: data.baseline,
        // Never keep a stale cloud aiPlan if the server short-circuited to strict_local!
        aiPlan: nextSkipped === "strict_local" ? null : (data.aiPlan ?? targetReport.aiPlan),
        aiSkippedReason: nextSkipped,
        savedAt: new Date().toISOString(),
      };
      setClearedStored(false);
      setSessionReport(updatedReport);
      writeUserReport(targetReport.userId, updatedReport);
      if (data.aiError) {
        setAiError(data.aiError);
      }
      await hub.refresh();
    } catch (cause) {
      if (signal.aborted || reqSeqRef.current !== seq || activeUserIdRef.current !== targetReport.userId) return;
      const msg = cause instanceof Error ? cause.message : "站点 AI 深度点评暂时不可用，已保留规则直达方案";
      if (msg.includes("登录账号已切换")) {
        setSessionReport(null);
        setClearedStored(true);
        setReportExpanded(false);
        void hub.refresh();
      }
      setAiError(msg);
    } finally {
      if (reqSeqRef.current === seq) {
        setEnhancingAi(false);
      }
    }
  }

  async function runRecommendation(
    rawInput: AdvisorInput,
    sourceLabel: string,
    presetId?: string,
    bypassCache = false,
  ) {
    const cleanQuery = (rawInput.query ?? "").trim();
    if (cleanQuery.length < 2 && (rawInput.goals?.length ?? 0) === 0) {
      setPageError("请先输入一句你想用 AI 做什么（至少 2 个字），或直接点击下方常用场景胶囊");
      inputRef.current?.focus();
      return;
    }

    const targetUserId = activeUserIdRef.current;
    if (targetUserId <= 0) {
      setPageError("正在初始化账号信息，请稍后再试");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    setSubmitting(true);
    setEnhancingAi(false);
    setPageError("");
    setAiError("");

    const basePayload: AdvisorInput = {
      schemaVersion: 2,
      expectedUserId: targetUserId,
      query: cleanQuery.slice(0, 500),
      goals: [...(rawInput.goals ?? [])],
      subScenarios: [...(rawInput.subScenarios ?? [])],
      budget: rawInput.budget ?? effectiveBudget,
      environment: rawInput.environment ?? effectiveEnv,
      concerns: [...(rawInput.concerns ?? [])],
      customNote: "",
      includeMyStack: rawInput.includeMyStack !== false,
      enhanceWithAi: false,
      bypassCache: false,
    };

    try {
      const data = await apiRequest<RecommendResponse>("/api/ai/recommend", {
        method: "POST",
        body: JSON.stringify(basePayload),
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        reqSeqRef.current !== seq ||
        activeUserIdRef.current !== targetUserId ||
        (data.userId !== undefined && data.userId !== targetUserId)
      ) {
        return;
      }

      const nextReport: SavedReport = {
        userId: targetUserId,
        input: basePayload,
        baseline: data.baseline,
        aiPlan: null,
        aiSkippedReason: data.aiSkippedReason ?? null,
        sourceLabel,
        presetId,
        savedAt: new Date().toISOString(),
      };
      setClearedStored(false);
      setSessionReport(nextReport);
      writeUserReport(targetUserId, nextReport);
      setReportExpanded(true);
      setSubmitting(false);

      // Phase 2: trigger Site AI deep review unless strict_local short-circuited or Site AI disabled
      const canEnhance =
        data.aiSkippedReason !== "strict_local" &&
        basePayload.environment !== "strict_local" &&
        data.aiMeta.enabled;
      if (canEnhance) {
        void fetchAiDeepReview(nextReport, seq, controller.signal, bypassCache);
      }
    } catch (cause) {
      if (controller.signal.aborted || reqSeqRef.current !== seq) return;
      const msg = cause instanceof Error ? cause.message : "生成选型方案失败，请稍后重试";
      if (msg.includes("登录账号已切换")) {
        setSessionReport(null);
        setClearedStored(true);
        setReportExpanded(false);
        void hub.refresh();
      }
      setPageError(msg);
      setSubmitting(false);
    }
  }

  function handleFormSubmit() {
    void runRecommendation(
      {
        schemaVersion: 2,
        query: queryText,
        goals: selectedGoals,
        subScenarios: [],
        budget: effectiveBudget,
        environment: effectiveEnv,
        concerns: selectedConcerns,
        customNote: "",
        includeMyStack,
        enhanceWithAi: true,
        bypassCache: false,
      },
      "我的专属选型",
    );
  }

  function handleQuickPrompt(preset: QuickPromptPreset) {
    setQueryText(preset.query);
    setBudgetOverride(preset.budget);
    setEnvOverride(preset.environment);
    setSelectedGoals(preset.goals);
    setSelectedConcerns(preset.concerns);
    if (userId > 0) {
      writeUserPrefs(userId, { budget: preset.budget, environment: preset.environment });
    }
    void runRecommendation(
      {
        schemaVersion: 2,
        query: preset.query,
        goals: preset.goals,
        subScenarios: preset.subScenarios,
        budget: preset.budget,
        environment: preset.environment,
        concerns: preset.concerns,
        customNote: "",
        includeMyStack,
        enhanceWithAi: true,
        bypassCache: false,
      },
      `快捷场景 · ${preset.label}`,
      preset.id,
      false,
    );
  }

  function handleRegenerateAi() {
    if (!currentReport || submitting || enhancingAi || currentReport.aiSkippedReason === "strict_local") return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;
    setReportExpanded(true);
    void fetchAiDeepReview(currentReport, seq, controller.signal, true);
  }

  function handleClearReport() {
    abortRef.current?.abort();
    reqSeqRef.current += 1;
    setSubmitting(false);
    setEnhancingAi(false);
    setAiError("");
    setPageError("");
    setSessionReport(null);
    setClearedStored(true);
    setReportExpanded(false);
    if (userId > 0) writeUserReport(userId, null);
  }

  // Live published maps so historical localStorage reports never expose withdrawn/changed channel URLs or skills.
  const liveChannelById = useMemo(
    () => new Map(hub.data.channels.map((ch) => [ch.id, ch])),
    [hub.data.channels],
  );
  const liveSkillIds = useMemo(
    () => new Set(hub.data.skillsSummary.publishedIds),
    [hub.data.skillsSummary.publishedIds],
  );
  const hubReady = !hub.loading && userId > 0;

  // Unified view model merging AI plan (when ready) over Phase 1 baseline (no duplicate double reports!)
  const activeView = useMemo(() => {
    if (!currentReport) return null;
    const ai = currentReport.aiPlan;
    const base = currentReport.baseline;

    const rawChannels = ai
      ? (ai.resolvedChannels.length > 0 ? ai.resolvedChannels : base.resolvedChannels)
      : base.resolvedChannels;
    const rawSkills = ai
      ? (ai.resolvedSkills.length > 0 ? ai.resolvedSkills : base.resolvedSkills)
      : base.resolvedSkills;

    // Cross-check saved channels against currently published hub channels (never render stale/withdrawn URLs)
    const verifiedChannels: ResolvedChannelItem[] = hubReady
      ? rawChannels
          .map((ch): ResolvedChannelItem | null => {
            const live = liveChannelById.get(ch.id);
            if (!live) return null;
            return {
              id: live.id,
              title: live.title,
              subtitle: live.task || live.region || "团队分享渠道",
              pricing: live.pricing || undefined,
              region: live.region || undefined,
              author: live.author,
              url: live.url,
              shareHref: live.shareHref,
            };
          })
          .filter((item): item is ResolvedChannelItem => Boolean(item))
      : [];

    const verifiedSkills = hubReady
      ? rawSkills
          .filter((sk) => liveSkillIds.has(sk.id))
          .map((sk) => {
            const liveMeta = hub.data.skillsSummary.publishedMeta?.[sk.id];
            if (!liveMeta) return sk;
            return {
              ...sk,
              distribution: liveMeta.distribution,
              installCmd: liveMeta.installCmd || undefined,
              downloadHref: liveMeta.downloadHref,
              sourceUrl: liveMeta.sourceUrl,
            };
          })
      : [];

    if (ai) {
      return {
        isAi: true,
        headline: ai.headline,
        verdictSummary: ai.verdictSummary,
        ownedStackNote: ai.ownedStackNote,
        estimatedCost: ai.estimatedCost,
        primaryModels: ai.primaryModels,
        launchTools: ai.resolvedLaunchTools,
        steps: ai.resolvedSteps,
        alternatives: ai.resolvedAlternatives,
        pitfalls: ai.pitfalls,
        channels: verifiedChannels,
        skills: verifiedSkills,
        buyingMatrix: base.buyingMatrix,
        model: ai.model,
        cached: ai.cached,
      };
    }
    return {
      isAi: false,
      headline: base.primary.title,
      verdictSummary: base.fitReasons.join(" "),
      ownedStackNote: "",
      estimatedCost: base.primary.estimatedCost,
      primaryModels: base.primary.models,
      launchTools: base.resolvedLaunchTools,
      steps: base.resolvedSteps,
      alternatives: base.resolvedAlternatives,
      pitfalls: base.pitfalls,
      channels: verifiedChannels,
      skills: verifiedSkills,
      buyingMatrix: base.buyingMatrix,
      model: "",
      cached: false,
    };
  }, [currentReport, hubReady, hub.data.skillsSummary.publishedMeta, liveChannelById, liveSkillIds]);

  const portalNeedle = portalSearch.trim().toLowerCase();
  const filteredPortalTools = useMemo(() => {
    if (portalTab === "channels") return [];
    return hub.data.catalog.filter((tool) => {
      if (portalTab === "featured") {
        if (!portalNeedle && !portalCnOnly && !portalFreeOnly && !tool.featured) return false;
      } else if (tool.category !== portalTab) {
        return false;
      }
      if (portalCnOnly && tool.access === "proxy") return false;
      if (portalFreeOnly && tool.payment !== "free" && !/免费|¥0/.test(tool.priceHint)) return false;
      if (portalNeedle) {
        const hay = `${tool.name} ${tool.tagline} ${tool.priceHint} ${tool.accessLabel}`.toLowerCase();
        if (!hay.includes(portalNeedle)) return false;
      }
      return true;
    });
  }, [hub.data.catalog, portalTab, portalNeedle, portalCnOnly, portalFreeOnly]);

  const filteredPortalChannels = useMemo(() => {
    if (portalTab !== "channels") return [];
    return hub.data.channels.filter((ch) => {
      const hay = `${ch.title} ${ch.task} ${ch.pricing} ${ch.region} ${ch.model} ${ch.tags} ${ch.author}`.toLowerCase();
      if (portalCnOnly && !/(国内|直连|微信|支付宝|智谱|deepseek|通义|kimi|豆包)/.test(hay)) return false;
      if (portalFreeOnly && !/(免费|¥0|\$0|零成本)/.test(hay)) return false;
      if (portalNeedle && !hay.includes(portalNeedle)) return false;
      return true;
    });
  }, [hub.data.channels, portalTab, portalNeedle, portalCnOnly, portalFreeOnly]);

  const aiEnabled = hub.data.aiConfig.enabled;
  const aiRemaining = hub.data.aiConfig.remainingToday;
  const isStrictLocalSelected = effectiveEnv === "strict_local";
  const submitLabel = submitting
    ? "正在生成方案…"
    : isStrictLocalSelected
      ? "生成离线直达方案（不外发云端）"
      : aiEnabled && aiRemaining > 0
        ? "AI 推荐并生成直达方案"
        : "生成直达选型方案（本地规则库）";

  return (
    <div className={styles.pageStack}>
      <WorkspaceHeader area="discover">
        <a className="button small" href="#advisor">智能选型</a>
        <Link className="button small" href="/discover/news?tab=channels">
          便宜渠道 <ArrowUpRight size={14} aria-hidden="true" />
        </Link>
      </WorkspaceHeader>

      <DiscoverHighlights data={hub.data} loading={hub.loading} onScenario={query => {
        setQueryText(query.slice(0, 500));
        inputRef.current?.focus();
        inputRef.current?.scrollIntoView({ block: "center" });
      }} />

      {isAdmin && !hub.loading && !aiEnabled && (
        <div className={styles.adminHintBar}>
          <span>
            选型助手正在使用本地规则。配置站点 AI 后可获取个性化点评。
          </span>
          <Link className="button small primary" href="/settings/admin">
            <Sparkles size={13} aria-hidden="true" />
            去配置站点 AI
          </Link>
        </div>
      )}

      {/* 1. Hero Instant Advisor Command Bar (No Modal Wall!) */}
      <section className={styles.commandHero} id="advisor" style={{ scrollMarginTop: 128 }} aria-label="一句话 AI 智能选型与直达">
        <div className={styles.commandHead}>
          <div>
            <h2>想用 AI 做什么？</h2>
            <p className={styles.cardSub}>
              结合模型榜单、团队常用工具和你的现有额度，推荐适合的组合。
            </p>
          </div>
          {!hub.loading && (
            <span className={`tag ${aiEnabled ? "cyan" : ""}`}>
              <Sparkles size={13} aria-hidden="true" />
              {aiEnabled ? `站点 AI 已就绪 · 今日剩 ${aiRemaining} 次` : "本地规则直达模式"}
            </span>
          )}
        </div>

        <div className={styles.commandInputWrap}>
          <textarea
            ref={inputRef}
            className={styles.commandTextarea}
            rows={2}
            maxLength={500}
            value={queryText}
            onChange={(e) => {
              setQueryText(e.target.value);
              if (pageError) setPageError("");
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !submitting && userId > 0) {
                e.preventDefault();
                handleFormSubmit();
              }
            }}
            placeholder="例如：写嵌入式 C 和 Python，平时要读几十页英文芯片手册，国内直连、月预算 50 元以内…"
            aria-label="描述你的 AI 使用需求"
          />
          <div className={styles.commandActionsRow}>
            <span className="secondary-text" style={{ fontSize: 13 }}>
              {isStrictLocalSelected ? (
                <>
                  <ShieldCheck size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 4, color: "var(--cyan)" }} aria-hidden="true" />
                  涉密离线模式：需求绝不外发云端，仅在本机规则引擎生成离线方案
                </>
              ) : (
                "支持 Ctrl / ⌘ + Enter 快速提交 · 推荐结果自动附带可点击直达入口"
              )}
            </span>
            <div className={styles.actionRow}>
              <button
                type="button"
                className="button small"
                aria-expanded={showAdvanced}
                onClick={() => setShowAdvanced((v) => !v)}
              >
                <SlidersHorizontal size={14} aria-hidden="true" />
                细化用途/痛点{selectedGoals.length + selectedConcerns.length > 0 ? ` (${selectedGoals.length + selectedConcerns.length})` : ""}
              </button>
              <button
                type="button"
                className="button primary"
                disabled={submitting || hub.loading || userId <= 0}
                onClick={handleFormSubmit}
              >
                {submitting ? <LoaderCircle size={15} className="sync-spinner" aria-hidden="true" /> : <Compass size={15} aria-hidden="true" />}
                {submitLabel}
              </button>
            </div>
          </div>
        </div>

        {/* Inline Quick Constraint Chips */}
        <div className={styles.constraintStrip}>
          <div className={styles.constraintGroup}>
            <span className={styles.constraintLabel}>网络：</span>
            <div className={styles.chipRow} role="group" aria-label="网络与隐私条件">
              {ADVISOR_ENVIRONMENTS.map((env) => (
                <button
                  key={env.id}
                  type="button"
                  className={styles.chipBtn}
                  aria-pressed={effectiveEnv === env.id}
                  title={env.desc}
                  onClick={() => handleSelectEnv(env.id)}
                >
                  {env.shortLabel}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.constraintGroup}>
            <span className={styles.constraintLabel}>预算：</span>
            <div className={styles.chipRow} role="group" aria-label="月预算范围">
              {ADVISOR_BUDGETS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={styles.chipBtn}
                  aria-pressed={effectiveBudget === b.id}
                  title={b.desc}
                  onClick={() => handleSelectBudget(b.id)}
                >
                  {b.shortLabel}
                </button>
              ))}
            </div>
          </div>

          {hub.data.ownedStack.ownedLabels.length > 0 && (
            <label className="check-label" style={{ fontSize: 13.5 }}>
              <input
                type="checkbox"
                checked={includeMyStack}
                onChange={(e) => setIncludeMyStack(e.target.checked)}
              />
              <span>
                优先复用工作台已有工具（已识别 {hub.data.ownedStack.ownedLabels.length} 项，避免重复花钱）
              </span>
            </label>
          )}
        </div>

        {/* Optional Inline Multi-Goal / Concerns Drawer */}
        {showAdvanced && (
          <div className={styles.advancedDrawer}>
            <div className={styles.constraintGroup}>
              <span className={styles.constraintLabel}>用途方向（可多选）：</span>
              <div className={styles.chipRow} role="group" aria-label="用途方向">
                {PRIMARY_GOALS.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className={styles.chipBtn}
                    aria-pressed={selectedGoals.includes(g.id)}
                    onClick={() => toggleGoal(g.id)}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>
            <div className={styles.constraintGroup}>
              <span className={styles.constraintLabel}>最在意的点（可多选）：</span>
              <div className={styles.chipRow} role="group" aria-label="关注痛点">
                {ADVISOR_CONCERNS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={styles.chipBtn}
                    aria-pressed={selectedConcerns.includes(c.id)}
                    onClick={() => toggleConcern(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 8 One-Click Scenario Prompt Chips */}
        <div className={styles.quickPromptsRow}>
          <span className={styles.constraintLabel}>直接试一句：</span>
          <div className={styles.chipRow} role="group" aria-label="高频选型场景">
            {QUICK_PROMPTS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={styles.quickPromptChip}
                disabled={submitting || hub.loading || userId <= 0}
                aria-pressed={currentReport?.presetId === preset.id}
                onClick={() => handleQuickPrompt(preset)}
              >
                <span>{preset.label}</span>
                <small>{preset.tag}</small>
              </button>
            ))}
          </div>
        </div>

        {pageError && <p className="notice" role="alert" style={{ margin: 0 }}>{pageError}</p>}
      </section>

      {/* 2. Unified Recommendation Result & One-Stop Launch Workspace */}
      {currentReport && activeView && !reportExpanded && (
        <section className={styles.historySummaryBar} aria-label="上次选型摘要">
          <div className={styles.historySummaryMain}>
            <div className={styles.metaRow}>
              <span className="tag cyan">{activeView.isAi ? "上次 AI 点评" : "上次选型方案"}</span>
              <span className="tag">{activeView.estimatedCost}</span>
              <strong style={{ fontSize: 15, color: "var(--forest)" }}>{activeView.headline}</strong>
            </div>
            <div className={styles.actionRow}>
              {activeView.launchTools.slice(0, 2).map((tool) => (
                <a
                  key={tool.toolId}
                  className="button small primary"
                  href={tool.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {tool.primaryLabel} <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              ))}
              <button type="button" className="button small" onClick={() => setReportExpanded(true)}>
                <ChevronDown size={14} aria-hidden="true" />
                展开完整点评
              </button>
              <button
                type="button"
                className="button small ghost"
                onClick={handleClearReport}
                aria-label="清空上次选型结果"
                title="清空"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      )}

      {currentReport && activeView && reportExpanded && (
        <section className={styles.unifiedReportCard} aria-label="AI 选型与一站式直达方案">
          {/* Top Status & Controls */}
          <div className={styles.cardHead}>
            <div className={styles.metaRow}>
              {currentReport.aiSkippedReason === "strict_local" ? (
                <span className="tag cyan">
                  <ShieldCheck size={13} aria-hidden="true" />
                  涉密离线保护 · 需求未外发云端
                </span>
              ) : activeView.isAi ? (
                <span className="tag cyan">
                  <Sparkles size={13} aria-hidden="true" />
                  站点 AI 定制点评 · {activeView.model}
                </span>
              ) : (
                <span className="tag">规则直达基线</span>
              )}
              {activeView.isAi && (
                <span className="tag">
                  {enhancingAi ? "正在重新生成…" : activeView.cached ? "24h 缓存命中" : "实时生成"}
                </span>
              )}
              <span className="tag">{labelOfEnv(currentReport.input.environment ?? "any")}</span>
              <span className="tag">{labelOfBudget(currentReport.input.budget ?? "any")}</span>
            </div>

            <div className={styles.actionRow}>
              {currentReport.aiSkippedReason !== "strict_local" && aiEnabled && (
                <button
                  type="button"
                  className="button small"
                  disabled={submitting || enhancingAi}
                  onClick={handleRegenerateAi}
                  title={`今日剩余 ${aiRemaining} 次`}
                >
                  {enhancingAi ? <LoaderCircle size={13} className="sync-spinner" aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
                  {enhancingAi ? "AI 点评生成中…" : activeView.isAi ? "重新生成 AI 点评" : "生成 AI 点评"}
                </button>
              )}
              <button type="button" className="button small" onClick={() => setReportExpanded(false)}>
                <ChevronUp size={14} aria-hidden="true" />
                收起
              </button>
              <button type="button" className="button small ghost" onClick={handleClearReport}>
                清空
              </button>
            </div>
          </div>

          {enhancingAi && !activeView.isAi && (
            <div className={styles.aiProgressStrip} role="status">
              <LoaderCircle size={15} className="sync-spinner" aria-hidden="true" />
              <span>站点 AI 正在结合站内实时榜单、团队热用模型与你的条件深化点评（可先直接使用下方直达入口）…</span>
            </div>
          )}

          {aiError && !enhancingAi && (
            <div className={styles.aiErrorStrip} role="alert">
              <span>{aiError}</span>
              {aiEnabled && currentReport.aiSkippedReason !== "strict_local" && (
                <button type="button" className="button small" disabled={submitting} onClick={handleRegenerateAi}>
                  <RefreshCw size={13} aria-hidden="true" />
                  重试
                </button>
              )}
            </div>
          )}

          {/* Core Verdict */}
          <div className={styles.verdictHero}>
            <div className={styles.cardHead}>
              <h3 className={styles.resultTitle}>{activeView.headline}</h3>
              <span className="tag cyan" style={{ fontSize: 14, fontWeight: 700 }}>{activeView.estimatedCost}</span>
            </div>

            {activeView.ownedStackNote && (
              <div className={styles.ownedNoteCallout}>
                <CheckCircle2 size={15} aria-hidden="true" />
                <span><strong>省钱复用：</strong>{activeView.ownedStackNote}</span>
              </div>
            )}

            <p className={styles.itemSummary}>{activeView.verdictSummary}</p>

            {activeView.primaryModels.length > 0 && (
              <div className={styles.resultMeta}>
                <span className="secondary-text" style={{ fontSize: 13 }}>推荐模型：</span>
                {activeView.primaryModels.map((m) => (
                  <span className="tag" key={m}>{m}</span>
                ))}
              </div>
            )}
          </div>

          {/* ONE-STOP LAUNCH STRIP: Verified Direct Access Cards */}
          <div className={styles.reportSection}>
            <div className="section-heading" style={{ marginBottom: 0 }}>
              <h3>一站式直达访问（已校验官方入口）</h3>
              <span className="secondary-text">点按钮直接打开官网、下载客户端或接入工作台追踪额度</span>
            </div>
            <div className={styles.launchGrid}>
              {activeView.launchTools.map((tool) => (
                <article
                  key={tool.toolId}
                  className={`${styles.launchCard} ${tool.role === "primary" ? styles.launchCardPrimary : ""}`}
                >
                  <div className={styles.metaRow}>
                    <span className={`tag ${tool.role === "primary" ? "cyan" : ""}`}>{tool.roleLabel}</span>
                    <span className={`tag ${accessBadgeTone(tool.access)}`}>{tool.accessLabel}</span>
                    {tool.owned && <span className="tag cyan">已在工作台追踪</span>}
                  </div>
                  <div className={styles.launchCardHead}>
                    <strong>{tool.name}</strong>
                    <span className={styles.launchPrice}>{tool.priceHint}</span>
                  </div>
                  <p className={styles.itemMuted} style={{ margin: 0 }}>{tool.howToUse}</p>
                  <div className={styles.cardFooter}>
                    <div className={styles.actionRow}>
                      <a
                        className={`button small ${tool.role === "primary" ? "primary" : ""}`}
                        href={tool.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {tool.primaryLabel} <ArrowUpRight size={13} aria-hidden="true" />
                      </a>
                      {tool.secondaryUrl && tool.secondaryLabel && (
                        <a
                          className="button small"
                          href={tool.secondaryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {tool.secondaryLabel} <ExternalLink size={12} aria-hidden="true" />
                        </a>
                      )}
                      {tool.workbenchHref && tool.workbenchLabel && (
                        <Link className="button small" href={tool.workbenchHref}>
                          {tool.workbenchLabel}
                        </Link>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>

          {/* Matched Team Cheap Channels & Skills with DIRECT Launch / ZIP Download */}
          {(activeView.channels.length > 0 || activeView.skills.length > 0) && (
            <div className={styles.reportTwoCol}>
              {activeView.channels.length > 0 && (
                <div className={styles.subPanel}>
                  <div className="section-heading" style={{ marginBottom: 0 }}>
                    <h4>匹配到的团队便宜渠道</h4>
                    <Link className="text-link" href="/discover/news?tab=channels">全部渠道 <ArrowUpRight size={13} /></Link>
                  </div>
                  <div className={styles.matchList}>
                    {activeView.channels.map((ch) => (
                      <div key={ch.id} className={styles.matchItem} style={{ background: "var(--panel)" }}>
                        <div className={styles.matchInfo}>
                          <div className={styles.metaRow}>
                            <strong>{ch.title}</strong>
                            <span className="tag">团队分享 · {ch.author}</span>
                          </div>
                          <span>
                            {[ch.pricing, ch.region, ch.subtitle].filter(Boolean).join(" · ")}
                          </span>
                        </div>
                        <div className={styles.actionRow}>
                          {ch.url ? (
                            <>
                              <a className="button small primary" href={ch.url} target="_blank" rel="noopener noreferrer">
                                直达渠道 <ArrowUpRight size={13} aria-hidden="true" />
                              </a>
                              <Link className="button small" href={ch.shareHref}>看攻略</Link>
                            </>
                          ) : (
                            <Link className="button small primary" href={ch.shareHref}>查看开通指南</Link>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeView.skills.length > 0 && (
                <div className={styles.subPanel}>
                  <div className="section-heading" style={{ marginBottom: 0 }}>
                    <h4>推荐顺手安装的 Skill</h4>
                    <Link className="text-link" href="/discover/skills">Skill 仓库 <ArrowUpRight size={13} /></Link>
                  </div>
                  <div className={styles.matchList}>
                    {activeView.skills.map((sk) => (
                      <div key={sk.id} className={styles.matchItem} style={{ background: "var(--panel)" }}>
                        <div className={styles.matchInfo}>
                          <strong>{sk.title}</strong>
                          <span>{[sk.tool, sk.subtitle].filter(Boolean).join(" · ")}</span>
                        </div>
                        <div className={styles.actionRow}>
                          {sk.downloadHref ? (
                            <a className="button small primary" href={sk.downloadHref}>
                              <Download size={13} aria-hidden="true" />
                              下载 ZIP
                            </a>
                          ) : sk.sourceUrl ? (
                            <a className="button small primary" href={sk.sourceUrl} target="_blank" rel="noopener noreferrer">
                              安装指引
                              <ArrowUpRight size={13} aria-hidden="true" />
                            </a>
                          ) : null}
                          <Link className="button small" href={sk.shareHref}>详情</Link>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Action Steps (with inline direct launch!) + Pitfalls & Alternatives */}
          <div className={styles.reportTwoCol}>
            <div className={styles.subPanel}>
              <h4>今天就能照抄的落地步骤</h4>
              <ol className={styles.actionStepList}>
                {activeView.steps.map((step, idx) => (
                  <li key={idx} className={styles.actionStepItem}>
                    <div className={styles.actionStepBody}>
                      <strong>{step.title}</strong>
                      <p>{step.detail}</p>
                    </div>
                    {(step.toolUrl || step.workbenchHref) && (
                      <div className={styles.actionRow}>
                        {step.toolUrl && step.toolName && (
                          <a
                            className="button small"
                            href={step.toolUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            打开 {step.toolName} <ArrowUpRight size={12} aria-hidden="true" />
                          </a>
                        )}
                        {step.workbenchHref && step.workbenchLabel && (
                          <Link className="button small" href={step.workbenchHref}>
                            {step.workbenchLabel}
                          </Link>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            </div>

            <div className={styles.subPanel}>
              <h4>针对性避坑提醒</h4>
              <ul className={styles.warnList}>
                {activeView.pitfalls.map((tip, i) => <li key={i}>{tip}</li>)}
              </ul>

              {activeView.alternatives.length > 0 && (
                <div style={{ display: "grid", gap: 8, marginTop: 6 }}>
                  <h4>差异化对比路线</h4>
                  {activeView.alternatives.map((alt, idx) => (
                    <div key={idx} className={styles.altCompareCard}>
                      <div className={styles.cardHead} style={{ gap: 6 }}>
                        <div className={styles.metaRow}>
                          <span className="tag">{alt.label}</span>
                          <strong>{alt.title}</strong>
                        </div>
                        <span className="secondary-text" style={{ fontSize: 13, fontWeight: 600 }}>{alt.estimatedCost}</span>
                      </div>
                      <p className={styles.itemMuted} style={{ margin: 0 }}>{alt.tradeoff}</p>
                      {alt.tools.length > 0 && (
                        <div className={styles.chipRow}>
                          {alt.tools.map((t) => (
                            <a
                              key={t.toolId}
                              className={styles.inlineLaunchPill}
                              href={t.url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {t.name}
                              <ArrowUpRight size={12} aria-hidden="true" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Collapsible Three-Way Buying Matrix */}
          <details className={styles.buyingDetails}>
            <summary>展开三种买法横评（海外官订 / 按量中转 / 国产免费）</summary>
            <div className={styles.buyingGrid} style={{ marginTop: 12 }}>
              {activeView.buyingMatrix.map((opt) => (
                <div
                  key={opt.id}
                  className={`${styles.buyingCard} ${
                    opt.verdict === "recommended"
                      ? styles.buyingCardRecommended
                      : opt.verdict === "avoid"
                        ? styles.buyingCardAvoid
                        : ""
                  }`}
                >
                  <div className={styles.cardHead}>
                    <strong>{opt.label}</strong>
                    <span className={`tag ${opt.verdict === "recommended" ? "cyan" : opt.verdict === "avoid" ? "danger" : ""}`}>
                      {opt.verdictLabel}
                    </span>
                  </div>
                  <div className={styles.buyingPrice}>{opt.estimatedCost}</div>
                  <p className={styles.itemSummary}><strong>优势：</strong>{opt.pros}</p>
                  <p className={styles.itemMuted}><strong>注意：</strong>{opt.risk}</p>
                </div>
              ))}
            </div>
          </details>
        </section>
      )}

      {/* 3. Always-Visible Everyday One-Stop AI Launchpad */}
      <section className={styles.pageStack} style={{ gap: 14 }} aria-label="常用 AI 一站式导航墙">
        <div className="section-heading" style={{ marginBottom: 0 }}>
          <div>
            <h2>常用 AI 一站式直达导航</h2>
            <p className="secondary-text" style={{ marginTop: 3 }}>
              全部内置入口均为人工核验官网地址，标注网络条件、团队实测热度与工作台额度追踪状态；也可直接切到团队分享的便宜渠道。
            </p>
          </div>
        </div>

        <div className={styles.toolbar}>
          <div className={styles.chipRow} role="group" aria-label="导航分类筛选">
            <button
              type="button"
              className={styles.chipBtn}
              aria-pressed={portalTab === "featured"}
              onClick={() => setPortalTab("featured")}
            >
              精选常用
            </button>
            {AI_CATALOG_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={styles.chipBtn}
                aria-pressed={portalTab === cat.id}
                onClick={() => setPortalTab(cat.id)}
              >
                {cat.label}
              </button>
            ))}
            <button
              type="button"
              className={styles.chipBtn}
              aria-pressed={portalTab === "channels"}
              onClick={() => setPortalTab("channels")}
            >
              团队便宜渠道 ({hub.data.channels.length})
            </button>
          </div>

          <div className={styles.portalRightControls}>
            <label className="check-label" style={{ fontSize: 13.5 }}>
              <input type="checkbox" checked={portalCnOnly} onChange={(e) => setPortalCnOnly(e.target.checked)} />
              <span>仅国内/本地</span>
            </label>
            <label className="check-label" style={{ fontSize: 13.5 }}>
              <input type="checkbox" checked={portalFreeOnly} onChange={(e) => setPortalFreeOnly(e.target.checked)} />
              <span>免费可用</span>
            </label>
            <label className="library-search" style={{ minWidth: 210, maxWidth: 280 }}>
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={portalSearch}
                onChange={(e) => setPortalSearch(e.target.value)}
                placeholder="搜工具、模型或渠道…"
                aria-label="搜索 AI 工具或渠道"
              />
            </label>
          </div>
        </div>

        {hub.error && <p className="notice" role="alert" style={{ margin: 0 }}>{hub.error}</p>}

        {portalTab !== "channels" ? (
          filteredPortalTools.length === 0 ? (
            <div className={styles.card}>
              <p className="empty">
                {hub.loading ? "正在加载 AI 一站式导航…" : "当前筛选条件下没有匹配的工具，试试清空搜索词或放宽条件。"}
              </p>
            </div>
          ) : (
            <div className={styles.portalGrid}>
              {filteredPortalTools.map((tool) => (
                <article key={tool.id} className={styles.portalCard} data-ag-spotlight="">
                  <div className={styles.portalCardTop}>
                    <h3 className={styles.portalCardTitle}>
                      <a href={tool.url} target="_blank" rel="noopener noreferrer">
                        {tool.name}
                      </a>
                    </h3>
                    <div className={styles.metaRow}>
                      <span className={`tag ${accessBadgeTone(tool.access)}`}>{tool.accessLabel}</span>
                      {tool.owned && <span className="tag cyan">已接入</span>}
                      {tool.hotBadge && <span className="tag">{tool.hotBadge}</span>}
                    </div>
                  </div>
                  <p className={styles.itemMuted} style={{ margin: 0, fontSize: 13.5 }}>{tool.tagline}</p>
                  <div className={styles.portalPriceLine}>{tool.priceHint}</div>
                  <div className={styles.cardFooter}>
                    <div className={styles.actionRow}>
                      <a
                        className="button small primary"
                        href={tool.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {tool.primaryLabel} <ArrowUpRight size={13} aria-hidden="true" />
                      </a>
                      {tool.workbenchHref && tool.workbenchLabel ? (
                        <Link className="button small" href={tool.workbenchHref}>
                          {tool.workbenchLabel}
                        </Link>
                      ) : tool.secondaryUrl && tool.secondaryLabel ? (
                        <a
                          className="button small"
                          href={tool.secondaryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {tool.secondaryLabel} <ExternalLink size={12} aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )
        ) : filteredPortalChannels.length === 0 ? (
          <div className={styles.card}>
            <p className="empty">
              {hub.data.channels.length === 0
                ? "团队还没有发布便宜订阅渠道，去「AI 早报与渠道 → 便宜订阅渠道」添加第一个吧。"
                : "当前筛选条件下没有匹配的团队渠道。"}
            </p>
          </div>
        ) : (
          <div className={styles.portalGrid}>
            {filteredPortalChannels.map((ch) => (
              <article key={ch.id} className={styles.portalCard} data-ag-spotlight="">
                <div className={styles.portalCardTop}>
                  <h3 className={styles.portalCardTitle}>
                    <Link href={ch.shareHref}>{ch.title}</Link>
                  </h3>
                  <div className={styles.metaRow}>
                    <span className="tag">团队分享 · {ch.author}</span>
                    {ch.pricing && <span className="tag cyan">{ch.pricing}</span>}
                    {ch.region && <span className="tag">{ch.region}</span>}
                  </div>
                </div>
                {ch.task && <p className={styles.itemMuted} style={{ margin: 0, fontSize: 13.5 }}>{ch.task}</p>}
                <div className={styles.cardFooter}>
                  <div className={styles.actionRow}>
                    {ch.url ? (
                      <>
                        <a className="button small primary" href={ch.url} target="_blank" rel="noopener noreferrer">
                          打开渠道入口 <ArrowUpRight size={13} aria-hidden="true" />
                        </a>
                        <Link className="button small" href={ch.shareHref}>看攻略</Link>
                      </>
                    ) : (
                      <Link className="button small primary" href={ch.shareHref}>查看开通指南</Link>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Team usage and other discovery resources */}
      <section className={styles.pulseGrid} aria-label="站内发现实时动态">
        <article className={styles.pulseCard}>
          <div className={styles.cardHead}>
            <span className={styles.pulseEyebrow}>
              <Trophy size={14} aria-hidden="true" />
              团队常用模型
            </span>
            <Link className="text-link" href="/team/models">
              本站调用 <ArrowUpRight size={13} />
            </Link>
          </div>
          <div className={styles.pulseLines}>
            {hub.data.radarPulse.teamHotModels.slice(0, 3).map(m => <div key={m.model}><strong>{m.model}</strong> · {m.userCount} 人使用</div>)}
            {!hub.data.radarPulse.teamHotModels.length && <p className="secondary-text">暂无调用记录</p>}
          </div>
        </article>

        <article className={styles.pulseCard}>
          <div className={styles.cardHead}>
            <span className={styles.pulseEyebrow}>
              <Newspaper size={14} aria-hidden="true" />
              每日 AI 早报
            </span>
            <Link className="text-link" href="/discover/news">
              阅读早报 <ArrowUpRight size={13} />
            </Link>
          </div>
          {hub.data.latestDigest ? (
            <div className={styles.pulseLines}>
              <strong>{hub.data.latestDigest.issueTitle}</strong>
              {hub.data.latestDigest.highlights.slice(0, 2).map((line, i) => (
                <div key={i} className="secondary-text" style={{ fontSize: 13 }}>· {line}</div>
              ))}
            </div>
          ) : (
            <p className="secondary-text" style={{ margin: 0, fontSize: 13.5 }}>暂无已同步早报，前往早报页查看或触发同步。</p>
          )}
        </article>

        <article className={styles.pulseCard}>
          <div className={styles.cardHead}>
            <span className={styles.pulseEyebrow}>
              <Sparkles size={14} aria-hidden="true" />
              团队 Skill 仓库（{hub.data.skillsSummary.total}）
            </span>
            <Link className="text-link" href="/discover/skills">
              全部 Skill <ArrowUpRight size={13} />
            </Link>
          </div>
          {hub.data.skillsSummary.featured.length > 0 ? (
            <div className={styles.pulseLines}>
              {hub.data.skillsSummary.featured.slice(0, 2).map((sk) => (
                <div key={sk.id} className={styles.pulseSkillRow}>
                  <Link href={sk.shareHref} className="text-link" style={{ fontWeight: 600 }}>{sk.title}</Link>
                  {sk.downloadHref ? (
                    <a className="button small" href={sk.downloadHref}>
                      <Download size={12} aria-hidden="true" />
                      ZIP
                    </a>
                  ) : (
                    <Link className="button small" href={sk.shareHref}>
                      查看
                    </Link>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="secondary-text" style={{ margin: 0, fontSize: 13.5 }}>团队暂未发布 Skill，前往仓库导入或新建。</p>
          )}
        </article>
      </section>
    </div>
  );
}
