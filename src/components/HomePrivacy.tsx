"use client";

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";

export const HomePrivacy = createContext(false);
export const useAmountsHidden = () => useContext(HomePrivacy);
export const amountMask = "••••";

export interface AmountsHiddenControl {
  hidden: boolean;
  toggle: () => void;
  setHidden: (value: boolean) => void;
}

const noop = () => {};
// Safe default outside a provider: amounts stay masked and controls do nothing.
const defaultControl: AmountsHiddenControl = { hidden: true, toggle: noop, setHidden: noop };
export const AmountsHiddenControlContext = createContext<AmountsHiddenControl>(defaultControl);
export const useAmountsHiddenControl = () => useContext(AmountsHiddenControlContext);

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
// The preference is stored per account in this browser; every control (top bar,
// home eye, command palette, settings switch) writes through setHidden/toggle
// and hears about other writes via the broadcast event (same tab) or the
// storage event (other tabs), so all of them stay in sync.
export function useHomePrivacy(workspaceId?: number): AmountsHiddenControl {
  const key = `aiw.home.hideAmounts.${workspaceId}`;
  const hidden = useSyncExternalStore(subscribe, () => {
    if (!workspaceId) return true;
    if (temporary.has(key)) return temporary.get(key)!;
    try { return localStorage.getItem(key) === "1"; }
    catch { return true; }
  }, () => true);

  const setHidden = useCallback((value: boolean) => {
    if (!workspaceId) return;
    try {
      localStorage.setItem(key, value ? "1" : "0");
      temporary.delete(key);
    } catch {
      temporary.set(key, value);
    }
    window.dispatchEvent(new Event(changed));
  }, [key, workspaceId]);

  const toggle = useCallback(() => setHidden(!hidden), [hidden, setHidden]);

  return useMemo(() => ({ hidden, toggle, setHidden }), [hidden, toggle, setHidden]);
}

// Provides both the boolean context read by amount displays and the control
// context used by toggles, keyed by the signed-in account id.
export function AmountsPrivacyProvider({ workspaceId, children }: { workspaceId?: number; children?: ReactNode }) {
  const control = useHomePrivacy(workspaceId);
  return (
    <HomePrivacy value={control.hidden}>
      <AmountsHiddenControlContext value={control}>{children}</AmountsHiddenControlContext>
    </HomePrivacy>
  );
}
