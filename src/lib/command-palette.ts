// Pure filtering for the command palette, kept free of React so it can be
// unit-tested directly. Matching is substring-based over the label plus
// keywords (Chinese text has no word boundaries to tokenise on); a query with
// spaces requires every part to match somewhere in label + keywords.

export interface PaletteCommand {
  id: string;
  label: string;
  keywords?: string;
}

export function filterCommands<T extends PaletteCommand>(commands: readonly T[], query: string): T[] {
  const parts = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [...commands];
  return commands.filter((command) => {
    const haystack = `${command.label} ${command.keywords ?? ""}`.toLowerCase();
    return parts.every((part) => haystack.includes(part));
  });
}
