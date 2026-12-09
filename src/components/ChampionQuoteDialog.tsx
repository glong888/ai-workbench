"use client";

import { useState, type FormEvent } from "react";
import { apiRequest } from "@/components/ClientPage";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/ToastProvider";

export function ChampionQuoteDialog({ onSaved }: { onSaved: () => void }) {
  const [open, setOpen] = useState(true);
  const [quote, setQuote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = quote.trim();
    if (pending || !text) return;
    setPending(true);
    setError("");
    try {
      await apiRequest("/api/me/quote", { method: "POST", body: JSON.stringify({ quote: text }) });
      toast.success("冠军名言已保存");
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "名言提交失败，请重试");
    } finally {
      setPending(false);
    }
  }

  return <>
    <button type="button" className="button small" onClick={() => setOpen(true)}>填写今日冠军名言</button>
    {open && <Modal title="填写今日冠军名言" onClose={() => { if (!pending) setOpen(false); }}>
      <form className="form" onSubmit={submit}>
        <label className="field">冠军名言
          <textarea value={quote} onChange={(event) => setQuote(event.target.value)} maxLength={50} rows={3} disabled={pending} aria-describedby="champion-quote-hint" />
        </label>
        <p className="secondary-text" id="champion-quote-hint">{quote.length}/50 字 · 这次冠军名言只能提交一次。</p>
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="button" className="button" onClick={() => setOpen(false)} disabled={pending}>稍后填写</button>
          <button type="submit" className="button primary" disabled={pending || !quote.trim()}>{pending ? "提交中…" : "提交名言"}</button>
        </div>
      </form>
    </Modal>}
  </>;
}
