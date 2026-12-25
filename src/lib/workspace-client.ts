// Pin every web request to the workspace that rendered the form. Cookies
// can change in another tab before the browser sends a pending request.
export const sessionChangeKey = "aiw.session-change";

export function workspaceHeaders(): Record<string, string> {
  const id = typeof document !== "undefined" && document.querySelector<HTMLElement>("[data-workspace-id]")?.dataset.workspaceId;
  return id ? { "X-AIW-Workspace": id } : {};
}

export function notifySessionChange() {
  try { localStorage.setItem(sessionChangeKey, crypto.randomUUID()); }
  catch { /* The server still checks the workspace when storage is unavailable. */ }
}
