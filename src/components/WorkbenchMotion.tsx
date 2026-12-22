"use client";

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { BorderBeam } from "border-beam";
import { formatUsageCount } from "@/lib/usage-format";

const reducedMotion = "(prefers-reduced-motion: reduce)";

// Keep the original link/button responsible for focus and selection semantics.
export function SelectionMarker({ selection }: { selection: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const marker = ref.current!;
    const group = marker.parentElement!;
    const active = group.querySelector<HTMLElement>(':scope > [aria-pressed="true"], :scope > [aria-current]');
    if (!active) {
      marker.hidden = true;
      return;
    }
    const place = () => {
      marker.hidden = !active.offsetWidth;
      marker.style.width = `${active.offsetWidth}px`;
      marker.style.height = `${active.offsetHeight}px`;
      marker.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(group);
    for (const child of group.children) if (child !== marker) observer.observe(child);
    return () => observer.disconnect();
  }, [selection]);
  return <span ref={ref} className="selection-marker" aria-hidden="true" />;
}

// Screen readers get the final value without announcing intermediate frames.
export function AnimatedCount({ value, suffix = "" }: { value: number; suffix?: string }) {
  const display = useRef<HTMLSpanElement>(null);
  const current = useRef(0);
  const label = formatUsageCount(value) + suffix;
  useLayoutEffect(() => {
    const node = display.current!;
    const preference = matchMedia(reducedMotion);
    const from = current.current;
    const start = performance.now();
    let frame = 0;
    function finish() {
      cancelAnimationFrame(frame);
      current.current = value;
      node.textContent = label;
    }
    function step(now: number) {
      const t = Math.min(1, Math.max(0, (now - start) / 540));
      if (t === 1) return finish();
      current.current = Math.round(from + (value - from) * (1 - (1 - t) ** 3));
      node.textContent = formatUsageCount(current.current) + suffix;
      frame = requestAnimationFrame(step);
    }
    if (preference.matches || document.hidden || from === value) return finish();
    step(start);
    preference.addEventListener("change", finish);
    document.addEventListener("visibilitychange", finish);
    return () => {
      cancelAnimationFrame(frame);
      preference.removeEventListener("change", finish);
      document.removeEventListener("visibilitychange", finish);
    };
  }, [label, value, suffix]);
  return <span className="rolling-count">
    <span className="sr-only">{label}</span>
    <span aria-hidden="true" ref={display}>{label}</span>
  </span>;
}

const scheduled = new WeakMap<HTMLElement, number>();

export function followSpotlight(event: PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse" || matchMedia(reducedMotion).matches ||
      document.documentElement.classList.contains("ag-cursor-enabled")) return;
  const { currentTarget: card, clientX, clientY } = event;
  if (scheduled.has(card)) return;
  scheduled.set(card, requestAnimationFrame(() => {
    scheduled.delete(card);
    if (!card.isConnected) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty("--spot-x", `${clientX - rect.left}px`);
    card.style.setProperty("--spot-y", `${clientY - rect.top}px`);
  }));
}

// Mount only for a short accent. No permanent compositor loop on idle dashboards.
export function RevealBeam() {
  const [playing, setPlaying] = useState(false);
  // 黑色橙红主题按深色渲染光束（并换暖色），液态玻璃按浅色，经典保持 auto/ocean。
  const [theme, setTheme] = useState<string | undefined>(undefined);
  useEffect(() => {
    const preference = matchMedia(reducedMotion);
    if (preference.matches || document.hidden) return;
    const start = requestAnimationFrame(() => {
      setTheme(document.documentElement.dataset.theme);
      setPlaying(true);
    });
    function end() {
      cancelAnimationFrame(start);
      setPlaying(false);
    }
    const timeout = window.setTimeout(end, 1800);
    preference.addEventListener("change", end);
    document.addEventListener("visibilitychange", end);
    return () => {
      cancelAnimationFrame(start);
      clearTimeout(timeout);
      preference.removeEventListener("change", end);
      document.removeEventListener("visibilitychange", end);
    };
  }, []);
  return playing ? <div className="reveal-beam" aria-hidden="true">
    <BorderBeam colorVariant={theme === "black-orange" ? "sunset" : "ocean"} theme={theme === "black-orange" ? "dark" : theme === "liquid-glass" ? "light" : "auto"} borderRadius={12} duration={1.5} glowSize={0.55}
      staticColors style={{ width: "100%", height: "100%" }}>
      <div />
    </BorderBeam>
  </div> : null;
}
