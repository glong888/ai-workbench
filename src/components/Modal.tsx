"use client";

import { X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

export function Modal({ title, size = "default", children, onClose }: { title: string; size?: "default" | "wide" | "xl"; children: React.ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("form input:not([type=hidden]):not([disabled]), form select:not([disabled]), form textarea:not([disabled])")?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const modalClass = size === "xl" ? "modal modal-xl" : size === "wide" ? "modal modal-wide" : "modal";
  return <dialog ref={ref} className={modalClass} aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    }}>
    <div className="modal-header"><h2>{title}</h2><button type="button" className="icon-button" onClick={onClose} aria-label="关闭"><X size={17} /></button></div>
    {children}
  </dialog>;
}
