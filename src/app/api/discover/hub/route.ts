import { NextResponse } from "next/server";
import { readPublishedDiscoverLibrary } from "@/db/library";
import { readUserDailyAiCalls, resolveSiteAiConfig } from "@/db/site-ai";
import { ACCESS_LABEL, AI_CATALOG, sanitizeExternalHref } from "@/lib/ai-catalog";
import { effectiveSkillDistribution } from "@/lib/library";
import { isCurrentSession, withWorkspace } from "@/lib/auth";
import { detectUserOwnedStack, readSharedDiscoverPulse } from "@/lib/discover-context";
import { workspaceId } from "@/lib/workspace";

export const GET = withWorkspace((request) => {
  if (!isCurrentSession(request)) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }

  const userId = workspaceId();
  const pulse = readSharedDiscoverPulse();
  const ownedStack = detectUserOwnedStack(userId);
  const ownedSet = new Set(ownedStack.ownedToolIds);
  const libraryEntries = readPublishedDiscoverLibrary();

  const aiCfg = resolveSiteAiConfig();
  const usedToday = readUserDailyAiCalls(userId);

  const topBoardNames = [
    ...pulse.leaderboards.text.slice(0, 3),
    ...pulse.leaderboards.code.slice(0, 3),
  ].map((row) => row.modelName.toLowerCase());
  const topTeamNames = pulse.teamHotModels.slice(0, 3).map((row) => row.model.toLowerCase());

  const catalog = AI_CATALOG.map((tool) => {
    let hotBadge: string | null = null;
    if (tool.modelMatchers?.length) {
      const matchesTeam = tool.modelMatchers.some((m) => topTeamNames.some((n) => n.includes(m)));
      const matchesBoard = tool.modelMatchers.some((m) => topBoardNames.some((n) => n.includes(m)));
      if (matchesTeam) hotBadge = "团队热用";
      else if (matchesBoard) hotBadge = "榜单 Top 3";
    }
    return {
      id: tool.id,
      name: tool.name,
      category: tool.category,
      tagline: tool.tagline,
      access: tool.access,
      accessLabel: ACCESS_LABEL[tool.access],
      payment: tool.payment,
      priceHint: tool.priceHint,
      url: tool.url,
      primaryLabel: tool.primaryLabel,
      secondaryUrl: tool.secondaryUrl ?? null,
      secondaryLabel: tool.secondaryLabel ?? null,
      workbenchHref: tool.workbenchHref ?? null,
      workbenchLabel: tool.workbenchLabel ?? null,
      featured: tool.featured,
      owned: ownedSet.has(tool.id),
      hotBadge,
    };
  });

  const channels = libraryEntries
    .filter((entry) => entry.kind === "channel")
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      task: entry.task,
      pricing: entry.pricing,
      region: entry.region,
      model: entry.model,
      tags: entry.tags,
      author: entry.author,
      url: sanitizeExternalHref(entry.url),
      shareHref: `/share/${entry.id}`,
      updatedAt: entry.updatedAt,
    }));

  const skills = libraryEntries.filter((entry) => entry.kind === "skill");
  const publishedMeta: Record<string, {
    distribution: "inline" | "cli" | "link";
    installCmd: string;
    sourceUrl: string | null;
    downloadHref: string | null;
  }> = {};
  for (const entry of skills) {
    const distribution = effectiveSkillDistribution(entry);
    const canZip = distribution === "inline" && Boolean(entry.body.trim());
    publishedMeta[entry.id] = {
      distribution,
      installCmd: distribution === "cli" ? (entry.installCmd ?? "") : "",
      sourceUrl: sanitizeExternalHref(entry.url),
      downloadHref: canZip ? `/api/library/${entry.id}/download` : null,
    };
  }
  const skillsSummary = {
    total: skills.length,
    publishedIds: skills.map((entry) => entry.id),
    publishedMeta,
    featured: skills.slice(0, 4).map((entry) => {
      const meta = publishedMeta[entry.id];
      return {
        id: entry.id,
        title: entry.title,
        task: entry.task,
        tool: entry.tool,
        author: entry.author,
        distribution: meta.distribution,
        installCmd: meta.installCmd,
        sourceUrl: meta.sourceUrl,
        downloadHref: meta.downloadHref,
        shareHref: `/share/${entry.id}`,
      };
    }),
  };

  return NextResponse.json({
    userId,
    aiConfig: {
      enabled: aiCfg.enabled,
      dailyUserLimit: aiCfg.dailyUserLimit,
      remainingToday: Math.max(0, aiCfg.dailyUserLimit - usedToday),
    },
    ownedStack,
    catalog,
    channels,
    skillsSummary,
    radarPulse: {
      nowIso: new Date().toISOString(),
      today: pulse.today,
      boardStatus: pulse.boardStatus,
      modelsCheckedAt: pulse.modelsCheckedAt,
      modelsError: pulse.modelsError,
      recentModels: pulse.recentModels,
      topVision: pulse.leaderboards.vision[0] ?? null,
      topText: pulse.leaderboards.text[0] ?? null,
      topCode: pulse.leaderboards.code[0] ?? null,
      latestRelease: pulse.latestRelease,
      teamHotModels: pulse.teamHotModels.slice(0, 4),
    },
    skillSearch: skills.map(({ id, title, task, tool }) => ({ id, title, task: task.slice(0, 100), tool })),
    latestDigest: pulse.latestDigest,
  });
});
