"use client";

import { loginPath } from "@/lib/navigation";
import { workspaceHeaders } from "@/lib/workspace-client";
import { useCallback, useEffect, useRef, useState } from "react";

// A retry of the same draft reuses its key. A successful save ends the operation.
export function useCreateRequest() {
  const pending = useRef<{ url: string; body: string; key: string } | null>(null);
  return async function create<T>(url: string, fields: object) {
    const body = JSON.stringify(fields);
    if (pending.current?.url !== url || pending.current.body !== body) {
      pending.current = { url, body, key: crypto.randomUUID() };
    }
    const { key } = pending.current;
    const result = await apiRequest<T>(url, { method: "POST", headers: { "Idempotency-Key": key }, body });
    if (pending.current?.key === key) pending.current = null;
    return result;
  };
}

export function ClientPage({ children }: { children: React.ReactNode }) {
  return children;
}

export function useApi<T>(url: string | null, initial: T, pollInterval = 30_000) {
  const [report, setReport] = useState<{ url: string; data: T } | null>(null);
  const [failure, setFailure] = useState<{ url: string; message: string } | null>(null);
  const currentUrl = useRef<string | null>(url);
  const active = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (!url || currentUrl.current !== url) return;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    try {
      const data = await apiRequest<T>(url, { cache: "no-store", signal: request.signal });
      if (!request.signal.aborted) { setReport({ url, data }); setFailure(null); }
    } catch (reason) {
      if (!request.signal.aborted) setFailure({ url, message: reason instanceof Error ? reason.message : "请求失败" });
    } finally {
      if (active.current === request) active.current = null;
    }
  }, [url]);
  useEffect(() => {
    currentUrl.current = url;
    if (!url) return;
    const refreshVisible = () => { if (!document.hidden && !active.current) void refresh(); };
    refreshVisible();
    const timer = pollInterval > 0 ? window.setInterval(refreshVisible, pollInterval) : undefined;
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      currentUrl.current = null;
      active.current?.abort();
      active.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [url, refresh, pollInterval]);
  function acceptSaved(data: T) {
    if (!url || currentUrl.current !== url) return;
    active.current?.abort();
    setReport({ url, data });
    setFailure(null);
  }
  const error = failure?.url === url ? failure.message : "";
  return { data: report?.url === url ? report.data : initial, lastData: report?.data, loading: url !== null && report?.url !== url && !error, error, refresh, acceptSaved };
}

export async function apiRequest<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  for (const [name, value] of Object.entries(workspaceHeaders())) headers.set(name, value);
  if (options.body != null && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(url, { ...options, headers });
  if (response.status === 401 && !options.signal?.aborted && !url.startsWith("/api/auth/")) {
    window.location.replace(loginPath(location.pathname + location.search + location.hash));
    return new Promise<T>(() => {});
  }
  const text = await response.text();
  let data: (T & { error?: string }) | null = null;
  if (text) {
    try { data = JSON.parse(text) as T & { error?: string }; } catch { data = null; }
  }
  if (!response.ok) throw new Error(data?.error || `请求失败（HTTP ${response.status}）`);
  if (data === null) throw new Error("服务端返回了非 JSON 响应");
  return data;
}
