"use client";

import { createContext, useContext, useSyncExternalStore } from "react";

export const HomePrivacy = createContext(false);
export const useAmountsHidden = () => useContext(HomePrivacy);
export const amountMask = "••••";

const changed = "aiw-home-privacy";
const temporary = new Map<string, boolean>();

function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener("storage", notify);
  };
}

// Read before rendering the first overview, including when switching workspaces.
export function useHomePrivacy(workspaceId?: number) {
  const key = `aiw.home.hideAmounts.${workspaceId}`;
  const hidden = useSyncExternalStore(subscribe, () => {
    if (!workspaceId) return true;
    if (temporary.has(key)) return temporary.get(key)!;
    try { return localStorage.getItem(key) === "1"; }
    catch { return true; }
  }, () => true);

  function toggle() {
    if (!workspaceId) return;
    try {
      localStorage.setItem(key, hidden ? "0" : "1");
      temporary.delete(key);
    } catch {
      temporary.set(key, !hidden);
    }
    window.dispatchEvent(new Event(changed));
  }
  return { hidden, toggle };
}
