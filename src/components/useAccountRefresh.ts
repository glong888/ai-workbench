"use client";

import { useEffect, useRef, useState } from "react";
import { apiRequest } from "@/components/ClientPage";
import type { Account } from "@/lib/types";

export function useAccountRefresh(reload: () => Promise<void>, notify: (message: string) => void) {
  const pending = useRef(new Map<number, AbortController>());
  const [refreshing, setRefreshing] = useState<ReadonlySet<number>>(() => new Set());

  useEffect(() => {
    const requests = pending.current;
    return () => { for (const controller of requests.values()) controller.abort(); };
  }, []);

  async function refreshAccount(account: Pick<Account, "id">) {
    if (pending.current.has(account.id)) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current.set(account.id, controller);
    setRefreshing(new Set(pending.current.keys()));
    try {
      const { requestId } = await apiRequest<{ requestId: number }>(`/api/accounts/${account.id}/refresh`, { method: "POST", signal });
      const deadline = Date.now() + 40_000;
      while (!signal.aborted && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 3_000));
        if (signal.aborted) return;
        const { request } = await apiRequest<{ request: { status: string; result_message?: string | null } }>(`/api/sync-requests/${requestId}`, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]) });
        if (request.status === "done" || request.status === "error") {
          await reload();
          if (!signal.aborted) notify(request.result_message || (request.status === "done" ? "用量已更新" : "同步失败"));
          return;
        }
      }
      if (!signal.aborted) notify("同步仍在后台进行，完成后会自动更新");
    } catch (error) {
      if (!signal.aborted) notify(error instanceof DOMException && error.name === "TimeoutError" ? "同步仍在后台进行，完成后会自动更新" : error instanceof Error ? error.message : "刷新失败");
    } finally {
      pending.current.delete(account.id);
      if (!signal.aborted) setRefreshing(new Set(pending.current.keys()));
    }
  }

  return { refreshAccount, refreshing };
}
