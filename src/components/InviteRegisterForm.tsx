"use client";

import { notifySessionChange } from "@/lib/workspace-client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { PasswordField } from "@/components/PasswordField";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";
import { formatRetryWait, validateUsernameInput } from "@/lib/username-policy";

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

export function InviteRegisterForm({ token }: { token: string }) {
  const [username, setUsername] = useState("");
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const [retryRemaining, setRetryRemaining] = useState(0);
  const usernameInputRef = useRef<HTMLInputElement>(null);

  const isCoolingDown = retryRemaining > 0;
  useEffect(() => {
    if (!isCoolingDown) return;
    const timer = window.setInterval(() => {
      setRetryRemaining((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isCoolingDown]);

  const usernameCheck = validateUsernameInput(username);
  // Show immediate feedback if the user typed spaces or Chinese/illegal chars, or once touched.
  const hasImmediateCharError = Boolean(username.trim()) && (/\s/.test(username.trim()) || /[^\x00-\x7F]/.test(username.trim()));
  const inlineUsernameError =
    fieldError?.field === "username"
      ? fieldError.message
      : (usernameTouched || hasImmediateCharError) && username.length > 0 && !usernameCheck.valid
        ? usernameCheck.error
        : "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || retryRemaining > 0) return;

    setUsernameTouched(true);
    setFieldError(null);
    setError("");

    if (!usernameCheck.valid) {
      setFieldError({ field: "username", message: usernameCheck.error });
      setError(usernameCheck.error);
      usernameInputRef.current?.focus();
      return;
    }

    const form = new FormData(event.currentTarget);
    const teamAlias = String(form.get("teamAlias") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const confirm = String(form.get("confirmPassword") ?? "");

    if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      setError(`密码须为 ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} 个字符`);
      return;
    }
    if (password !== confirm) {
      setError("两次输入的密码不一致");
      return;
    }

    setPending(true);
    try {
      const response = await fetch("/api/auth/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          username: usernameCheck.normalized,
          teamAlias,
          password,
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        field?: string;
        retryAfterSeconds?: number;
      } | null;

      if (!response.ok) {
        if (response.status === 429) {
          const headerSecs = Number(response.headers.get("retry-after"));
          const secs = Number(data?.retryAfterSeconds) || (Number.isFinite(headerSecs) && headerSecs > 0 ? headerSecs : 60);
          setRetryRemaining(Math.max(1, Math.ceil(secs)));
          setError("");
        } else {
          const msg = data?.error || `注册失败（HTTP ${response.status}）`;
          setError(msg);
          if (data?.field) {
            setFieldError({ field: data.field, message: msg });
            if (data.field === "username") usernameInputRef.current?.focus();
          }
        }
        setPending(false);
        return;
      }

      notifySessionChange();
      window.location.replace("/");
    } catch {
      setError("网络连接异常，请检查网络后重试");
      setPending(false);
    }
  }

  const displayError =
    retryRemaining > 0
      ? `尝试次数过多，请等待 ${formatRetryWait(retryRemaining)} 后再试`
      : error;

  return (
    <form className="login-form" method="post" noValidate onSubmit={submit}>
      <div className="field">
        <label htmlFor="invite-username">登录名（仅英文、数字、._-，3–40 位，不能有空格）</label>
        <input
          ref={usernameInputRef}
          id="invite-username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="例如 alice 或 zhang_san"
          required
          minLength={3}
          maxLength={40}
          value={username}
          aria-invalid={inlineUsernameError ? "true" : undefined}
          aria-describedby={inlineUsernameError ? "invite-username-error" : "invite-username-hint"}
          style={inlineUsernameError ? { borderColor: "var(--red)", background: "var(--red-soft)" } : undefined}
          onChange={(e) => {
            setUsername(e.target.value);
            if (fieldError?.field === "username") setFieldError(null);
            if (error && retryRemaining === 0) setError("");
          }}
          onBlur={() => setUsernameTouched(true)}
        />
        {inlineUsernameError ? (
          <div
            id="invite-username-error"
            role="alert"
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 8,
              fontSize: 13.5,
              color: "var(--red)",
              lineHeight: 1.5,
            }}
          >
            <span>{inlineUsernameError}</span>
            {usernameCheck.suggestion && (
              <button
                type="button"
                className="button small"
                style={{ minHeight: 28, padding: "0 10px", fontSize: 12.5 }}
                onClick={() => {
                  setUsername(usernameCheck.suggestion!);
                  setFieldError(null);
                  setError("");
                  usernameInputRef.current?.focus();
                }}
              >
                改用 {usernameCheck.suggestion}
              </button>
            )}
          </div>
        ) : (
          <span id="invite-username-hint" className="secondary-text" style={{ fontSize: 13 }}>
            以英文字母或数字开头，支持英文、数字、点(.)、短横线(-)和下划线(_)，不支持空格或中文。
          </span>
        )}
      </div>
      <div className="field">
        <label htmlFor="invite-alias">团队显示代号（可选，支持中文昵称和空格）</label>
        <input
          id="invite-alias"
          name="teamAlias"
          placeholder="例如 小王（留空则显示匿名编号）"
          maxLength={32}
          onChange={() => {
            if (fieldError?.field === "teamAlias") setFieldError(null);
            if (error && retryRemaining === 0) setError("");
          }}
        />
      </div>
      <PasswordField
        id="invite-password"
        name="password"
        label={`设置登录密码（至少 ${MIN_PASSWORD_LENGTH} 位）`}
        autoComplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
        required
      />
      <PasswordField
        id="invite-password-confirm"
        name="confirmPassword"
        label="再次确认密码"
        autoComplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
        required
      />
      {displayError && <p className="notice" role="alert">{displayError}</p>}
      <button className="button primary" type="submit" disabled={pending || retryRemaining > 0}>
        {pending
          ? "正在创建工作区…"
          : retryRemaining > 0
            ? `请等待 ${formatClock(retryRemaining)} 后重试`
            : "创建账号并进入工作台"}
      </button>
    </form>
  );
}
