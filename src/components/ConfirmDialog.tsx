"use client";

import { useState, type FormEvent } from "react";
import { AlertTriangle } from "lucide-react";
import { Modal } from "@/components/Modal";

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  dangerous?: boolean;
  requireConfirmation?: boolean;
  confirmationKeyword?: string;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

/**
 * 确认对话框组件
 * @example
 * <ConfirmDialog
 *   title="删除账户"
 *   message="确定要删除该账户吗？此操作无法撤销。"
 *   dangerous
 *   requireConfirmation
 *   confirmationKeyword="删除"
 *   onConfirm={handleDelete}
 *   onCancel={() => setShowDialog(false)}
 * />
 */
export function ConfirmDialog({
  title,
  message,
  confirmText = "确认",
  cancelText = "取消",
  dangerous = false,
  requireConfirmation = false,
  confirmationKeyword = "确认",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [pending, setPending] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const [error, setError] = useState("");

  const isConfirmationValid = !requireConfirmation || inputValue.trim() === confirmationKeyword;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!isConfirmationValid || pending) return;

    setError("");
    setPending(true);
    try {
      await onConfirm();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试");
      setPending(false);
    }
  }

  return (
    <Modal title={title} onClose={onCancel}>
      <form className="form" onSubmit={handleSubmit}>
        <div className="modal-body">
          {dangerous && (
            <div className="confirm-warning">
              <AlertTriangle size={20} aria-hidden="true" />
              <strong>警告：此操作无法撤销</strong>
            </div>
          )}
          <p className="confirm-message">{message}</p>
          {requireConfirmation && (
            <div className="field">
              <label htmlFor="confirm-input">
                请输入「<strong>{confirmationKeyword}</strong>」以确认
              </label>
              <input
                id="confirm-input"
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                placeholder={confirmationKeyword}
                autoComplete="off"
                spellCheck={false}
                required
                disabled={pending}
              />
            </div>
          )}
          {error && <p className="notice" role="alert">{error}</p>}
        </div>
        <div className="form-actions">
          <button type="button" className="button" onClick={onCancel} disabled={pending}>
            {cancelText}
          </button>
          <button
            type="submit"
            className={dangerous ? "button danger" : "button primary"}
            disabled={!isConfirmationValid || pending}
          >
            {pending ? "处理中…" : confirmText}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Hook for confirm dialog with promise-based API
 * @example
 * const confirm = useConfirmDialog();
 * const confirmed = await confirm({
 *   title: "删除账户",
 *   message: "确定要删除该账户吗？",
 *   dangerous: true
 * });
 * if (confirmed) { ... }
 */
export function useConfirmDialog() {
  const [dialogProps, setDialogProps] = useState<(ConfirmDialogProps & { resolve: (value: boolean) => void }) | null>(null);

  function confirm(props: Omit<ConfirmDialogProps, "onConfirm" | "onCancel">): Promise<boolean> {
    return new Promise((resolve) => {
      setDialogProps({
        ...props,
        onConfirm: () => {
          setDialogProps(null);
          resolve(true);
        },
        onCancel: () => {
          setDialogProps(null);
          resolve(false);
        },
        resolve,
      });
    });
  }

  const dialog = dialogProps ? (
    <ConfirmDialog
      title={dialogProps.title}
      message={dialogProps.message}
      confirmText={dialogProps.confirmText}
      cancelText={dialogProps.cancelText}
      dangerous={dialogProps.dangerous}
      requireConfirmation={dialogProps.requireConfirmation}
      confirmationKeyword={dialogProps.confirmationKeyword}
      onConfirm={dialogProps.onConfirm}
      onCancel={dialogProps.onCancel}
    />
  ) : null;

  return { confirm, dialog };
}
