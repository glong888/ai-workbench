import { ArrowUpRight } from "lucide-react";
import { sanitizeExternalHref } from "@/lib/ai-catalog";
import { bodyLabel, effectiveSkillDistribution, inferSkillCategory, libraryKinds, SKILL_CATEGORIES, SKILL_DISTRIBUTIONS, type LibraryEntry } from "@/lib/library";
import { CopyLibraryText } from "@/components/CopyLibraryText";

const dateFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short" });
const dayFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium" });

export function EntryByline({ entry, mine = false, compact = false }: { entry: Pick<LibraryEntry, "updatedAt" | "kind" | "author" | "publishedAt">; mine?: boolean; compact?: boolean }) {
  const updated = dateFormat.format(new Date(entry.updatedAt));
  return <div className="library-meta"><span className="tag">{libraryKinds[entry.kind]}</span>
    <span className="entry-author" title={entry.author}>{entry.author}</span><time dateTime={entry.updatedAt} title={`${updated}（北京时间）`}>更新于 {compact ? dayFormat.format(new Date(entry.updatedAt)) : `${updated}（北京时间）`}</time>
    {mine && <span className="tag">{entry.publishedAt ? "团队可见" : "私有"}</span>}
  </div>;
}

export function EntrySource({ entry }: { entry: Pick<LibraryEntry, "url" | "kind"> }) {
  const safeHref = sanitizeExternalHref(entry.url);
  if (!safeHref) return null;
  const label = entry.kind === "channel" ? "打开服务入口" : entry.kind === "skill" ? "打开源码" : "打开来源链接";
  return <a className="button small" href={safeHref} target="_blank" rel="noopener noreferrer">{label}<ArrowUpRight size={14} aria-hidden="true" /></a>;
}

export function LibraryEntryContent({ entry }: { entry: LibraryEntry }) {
  const isSkill = entry.kind === "skill";
  const dist = isSkill ? effectiveSkillDistribution(entry) : "inline";
  const fields = [
    ...(isSkill ? [
      ["场景分类", SKILL_CATEGORIES[inferSkillCategory(entry)]],
      ["分发方式", SKILL_DISTRIBUTIONS[dist]],
      ["前置依赖", entry.prerequisites ?? ""],
      ["安装命令", dist === "cli" ? (entry.installCmd ?? "") : ""],
    ] : []),
    ["适用任务", entry.task], ["适用工具", entry.tool], ["模型", entry.model], ["使用渠道", entry.channel],
    ["版本", entry.version], ["许可证", entry.license], [bodyLabel(entry.kind), entry.body],
    [isSkill ? "效果演示 · 产出样例" : entry.kind === "guide" ? "结果检查方法" : "实际效果与经验", isSkill ? (entry.demoRenderMode === "html" ? "（HTML 视觉对比请在 Skill 仓库弹窗中查看渲染效果）" : (entry.demoOutcome || entry.outcome)) : entry.outcome],
    ["费用说明", entry.pricing || (entry.kind === "channel" ? "未知" : "")],
    ["地区与使用条件", entry.region || (entry.kind === "channel" ? "未知" : "")],
  ];
  return <dl className="library-content">{fields.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    {entry.promptExample && <div><dt>{isSkill ? "效果演示 · 触发指令" : "示例提示词"}</dt><dd>{entry.promptExample}</dd><dd><CopyLibraryText text={entry.promptExample} label={isSkill ? "复制触发词" : "复制提示词"} /></dd></div>}
  </dl>;
}

export function EntryCopyAction({ entry }: { entry: LibraryEntry }) {
  return entry.body && ["prompt", "template", "skill"].includes(entry.kind) ? <CopyLibraryText text={entry.body} label="复制内容" /> : null;
}
