"use client";

import { useEffect, useRef, useState } from "react";
import { apiRequest } from "@/components/ClientPage";
import { capabilityDisplayLabel } from "@/lib/connect-guides";
import type { Account } from "@/lib/types";

interface Draft {
  adapter: Account["adapter"];
  name: string;
  currency: string;
  baseUrl: string | null;
  credential: string;
  credentialKind: "model_key" | "account_token";
  siteTimezone: string;
}

export function useAccountProbe() {
  const current = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => () => current.current?.abort(), []);

  function clear() {
    current.current?.abort();
    current.current = null;
    setBusy(false);
    setMessage("");
    setError("");
  }

  async function run(draft: Draft) {
    clear();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    try {
      const result = await apiRequest<{ capabilities: Record<string, boolean> }>("/api/accounts/probe-draft", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({ ...draft, kind: "relay", name: draft.name.trim() || "连接测试", credential: draft.credential.trim() }),
      });
      if (controller.signal.aborted) return;
      const labels = Object.keys(result.capabilities).filter((key) => result.capabilities[key])
        .map((key) => capabilityDisplayLabel(key, draft.adapter));
      setMessage(`连接测试通过：${labels.join("、") || "账户认证成功"}`);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "连接测试失败");
    } finally {
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  }
  return { run, clear, busy, message, error };
}
