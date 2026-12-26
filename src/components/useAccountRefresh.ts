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
      let queued = true;
      let missingHeartbeats = 0;
      let progress = "";
      while (!signal.aborted && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 3_000));
        if (signal.aborted) return;
        const { request, worker } = await apiRequest<{
          request: { status: string; result_message?: string | null };
          worker?: { online: boolean };
        }>(`/api/sync-requests/${requestId}`, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]) });
        if (request.status === "done" || request.status === "error") {
          await reload();
          if (!signal.aborted) notify(request.result_message || (request.status === "done" ? "用量已更新" : "同步失败"));
          return;
        }
        queued = request.status === "queued";
        if (signal.aborted) return;
        missingHeartbeats = worker?.online === false ? missingHeartbeats + 1 : 0;
        if (missingHeartbeats >= 2) {
          notify("未检测到同步服务心跳，任务已保留。请在同步与备份中查看状态，或联系管理员检查 Worker。");
          return;
        }
        if (worker?.online && Date.now() >= deadline - 34_000 && progress !== request.status) {
          progress = request.status;
          notify(queued ? "刷新请求正在排队，无需重复提交。" : "正在向站点同步用量…");
        }
      }
      if (!signal.aborted) notify(queued ? "刷新请求仍在排队，无需重复提交。" : "同步仍在后台进行，完成后会自动更新");
    } catch (error) {
      if (!signal.aborted) notify(error instanceof DOMException && error.name === "TimeoutError" ? "读取同步进度超时，请在同步与备份中查看状态。" : error instanceof Error ? error.message : "刷新失败");
    } finally {
      pending.current.delete(account.id);
      if (!signal.aborted) setRefreshing(new Set(pending.current.keys()));
    }
  }

  return { refreshAccount, refreshing };
}
