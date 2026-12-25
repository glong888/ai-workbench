"use client";

import { notifySessionChange } from "@/lib/workspace-client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import Image from "next/image";
import { ArrowRight, Camera, CheckCircle2, KeyRound, Mail, RotateCcw, ShieldCheck, Trash2, Upload } from "lucide-react";
import { AvatarDisplay } from "@/components/AvatarDisplay";
import { apiRequest } from "@/components/ClientPage";
import { PasswordField } from "@/components/PasswordField";
import { useToast } from "@/components/ToastProvider";
import { AVATAR_MAX_BYTES, AVATAR_MAX_MB } from "@/lib/avatar";
import { parseError } from "@/lib/error-handler";
import styles from "@/components/LoginForm.module.css";

type LoginMode = "password" | "email";

interface AccountSummary {
  userId: number;
  username: string;
  teamAlias: string;
  avatarData: string | null;
  notificationEmail: string;
  emailVerifiedAt: string | null;
}

interface LoginResponse {
  ok: boolean;
  profile?: AccountSummary | null;
}

interface CodeSendResponse {
  ok: boolean;
  cooldownSeconds?: number;
  message?: string;
}

function readAvatarFile(
  file: File,
  onSuccess: (dataUrl: string) => void,
  onError: (msg: string) => void,
) {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type) || file.size > AVATAR_MAX_BYTES) {
    onError(`请选择 ${AVATAR_MAX_MB} MB 以内的 PNG、JPEG、GIF 或 WebP 图片`);
    return;
  }
  const reader = new FileReader();
  reader.onload = () => onSuccess(String(reader.result));
  reader.onerror = () => onError("无法读取图片，请重新选择");
  reader.readAsDataURL(file);
}

export function LoginForm({
  destination,
  emailVerificationAvailable = true,
}: {
  destination: string;
  emailVerificationAvailable?: boolean;
}) {
  const toast = useToast();

  // 登录前状态
  const [mode, setMode] = useState<LoginMode>("password");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [openPostSetup, setOpenPostSetup] = useState(false);

  // 邮箱验证码登录字段
  const [loginEmail, setLoginEmail] = useState("");
  const [loginCode, setLoginCode] = useState("");
  const [sendingLoginCode, setSendingLoginCode] = useState(false);
  const [loginCooldown, setLoginCooldown] = useState(0);
  const [loginCodeNotice, setLoginCodeNotice] = useState("");

  // 登录时顺便更换头像（认证通过后原子写入）
  const [showPreAvatar, setShowPreAvatar] = useState(false);
  const [preAvatarPreview, setPreAvatarPreview] = useState<string | null>(null);
  const [preAvatarError, setPreAvatarError] = useState("");
  const preAvatarInputRef = useRef<HTMLInputElement>(null);

  // 登录后原地完善资料（更换头像 + 邮箱验证）状态
  const [signedInProfile, setSignedInProfile] = useState<AccountSummary | null>(null);
  const [postAvatarDraft, setPostAvatarDraft] = useState<string | undefined>(undefined);
  const [postAvatarSaving, setPostAvatarSaving] = useState(false);
  const [postAvatarError, setPostAvatarError] = useState("");
  const postAvatarInputRef = useRef<HTMLInputElement>(null);

  const [verifyEmail, setVerifyEmail] = useState("");
  const [verifyCode, setVerifyCode] = useState("");
  const [verifySending, setVerifySending] = useState(false);
  const [verifySubmitting, setVerifySubmitting] = useState(false);
  const [verifyCooldown, setVerifyCooldown] = useState(0);
  const [verifyNotice, setVerifyNotice] = useState("");
  const [verifyError, setVerifyError] = useState("");

  useEffect(() => {
    if (loginCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setLoginCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [loginCooldown]);

  useEffect(() => {
    if (verifyCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setVerifyCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [verifyCooldown]);

  function handlePreAvatarPick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setPreAvatarError("");
    readAvatarFile(
      file,
      (dataUrl) => setPreAvatarPreview(dataUrl),
      (msg) => setPreAvatarError(msg),
    );
  }

  async function sendLoginCode() {
    if (sendingLoginCode || loginCooldown > 0) return;
    const trimmed = loginEmail.trim();
    if (!trimmed) {
      setError("请先输入已绑定的邮箱地址");
      return;
    }
    setError("");
    setLoginCodeNotice("");
    setSendingLoginCode(true);
    try {
      const res = await apiRequest<CodeSendResponse>("/api/auth/email-code", {
        method: "POST",
        body: JSON.stringify({ email: trimmed }),
      });
      setLoginCooldown(res.cooldownSeconds ?? 60);
      setLoginCodeNotice(res.message || "验证码已发送，请在 10 分钟内输入");
      toast.success("请求已提交，请查收邮箱");
    } catch (cause) {
      setError(parseError(cause).message);
    } finally {
      setSendingLoginCode(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setError("");
    setPending(true);
    try {
      let res: LoginResponse;
      if (mode === "password") {
        const payload: Record<string, unknown> = {
          username: form.get("username"),
          password: form.get("password"),
        };
        if (preAvatarPreview) payload.avatarData = preAvatarPreview;
        res = await apiRequest<LoginResponse>("/api/auth/login", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      } else {
        const payload: Record<string, unknown> = {
          email: loginEmail.trim(),
          code: loginCode.trim(),
        };
        if (preAvatarPreview) payload.avatarData = preAvatarPreview;
        res = await apiRequest<LoginResponse>("/api/auth/email-login", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }

      notifySessionChange();
      if (openPostSetup && res.profile) {
        setSignedInProfile(res.profile);
        setVerifyEmail(res.profile.notificationEmail || loginEmail.trim());
        setPostAvatarDraft(undefined);
        setPending(false);
        toast.success(preAvatarPreview ? "登录成功，头像已同步更新" : "登录成功，可在此完善邮箱验证与头像");
        return;
      }

      toast.success(preAvatarPreview ? "登录成功，头像已更新" : "登录成功");
      window.location.replace(destination);
    } catch (cause) {
      setError(parseError(cause).message);
      setPending(false);
    }
  }

  function handlePostAvatarPick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setPostAvatarError("");
    readAvatarFile(
      file,
      (dataUrl) => setPostAvatarDraft(dataUrl),
      (msg) => setPostAvatarError(msg),
    );
  }

  async function savePostAvatar(avatarData: string | null) {
    if (!signedInProfile || postAvatarSaving) return;
    setPostAvatarSaving(true);
    setPostAvatarError("");
    try {
      const res = await apiRequest<{ success: boolean; avatarData?: string | null }>("/api/me/avatar", {
        method: "POST",
        body: JSON.stringify({ avatarData }),
      });
      setSignedInProfile((prev) => (prev ? { ...prev, avatarData: res.avatarData ?? avatarData } : prev));
      setPostAvatarDraft(undefined);
      toast.success(avatarData ? "头像已保存" : "已恢复默认头像");
    } catch (cause) {
      setPostAvatarError(parseError(cause).message);
    } finally {
      setPostAvatarSaving(false);
    }
  }

  async function sendPostVerifyCode() {
    if (verifySending || verifyCooldown > 0) return;
    const trimmed = verifyEmail.trim();
    if (!trimmed) {
      setVerifyError("请输入要验证的邮箱地址");
      return;
    }
    setVerifyError("");
    setVerifyNotice("");
    setVerifySending(true);
    try {
      const res = await apiRequest<CodeSendResponse>("/api/me/email-verification/send", {
        method: "POST",
        body: JSON.stringify({ email: trimmed }),
      });
      setVerifyCooldown(res.cooldownSeconds ?? 60);
      setVerifyNotice(res.message || "验证码已发送，请在 10 分钟内完成验证");
      toast.success("验证邮件已发送");
    } catch (cause) {
      setVerifyError(parseError(cause).message);
    } finally {
      setVerifySending(false);
    }
  }

  async function confirmPostVerifyEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (verifySubmitting) return;
    setVerifyError("");
    setVerifyNotice("");
    setVerifySubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; email: string; verifiedAt: string }>(
        "/api/me/email-verification/verify",
        {
          method: "POST",
          body: JSON.stringify({ email: verifyEmail.trim(), code: verifyCode.trim() }),
        },
      );
      setSignedInProfile((prev) =>
        prev ? { ...prev, notificationEmail: res.email, emailVerifiedAt: res.verifiedAt } : prev,
      );
      setVerifyCode("");
      setVerifyNotice("邮箱已验证并绑定，下次可直接使用邮箱验证码登录");
      toast.success("邮箱验证成功");
    } catch (cause) {
      setVerifyError(parseError(cause).message);
    } finally {
      setVerifySubmitting(false);
    }
  }

  // 已登录原地完善面板（邮箱验证 + 头像更改）
  if (signedInProfile) {
    const displayedAvatar = postAvatarDraft ?? signedInProfile.avatarData ?? undefined;
    const isCurrentEmailVerified = Boolean(
      signedInProfile.emailVerifiedAt &&
        signedInProfile.notificationEmail &&
        verifyEmail.trim().toLowerCase() === signedInProfile.notificationEmail.toLowerCase(),
    );

    return (
      <div className={styles.setupStack}>
        <div className={styles.setupCard}>
          <div className={styles.setupHeader}>
            <strong>
              <Camera size={16} aria-hidden="true" />
              更改头像
            </strong>
            <span className="secondary-text" style={{ fontSize: 12.5 }}>
              @{signedInProfile.username}
            </span>
          </div>
          <div className={styles.profileRow}>
            <AvatarDisplay avatarData={displayedAvatar} userId={Math.max(1, signedInProfile.userId)} size="medium" />
            <div className={styles.avatarMeta}>
              <input
                ref={postAvatarInputRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                style={{ display: "none" }}
                disabled={postAvatarSaving}
                onChange={handlePostAvatarPick}
              />
              <div className={styles.avatarActions}>
                <button
                  type="button"
                  className="button small"
                  disabled={postAvatarSaving}
                  onClick={() => postAvatarInputRef.current?.click()}
                >
                  <Upload size={14} aria-hidden="true" />
                  选择图片
                </button>
                {postAvatarDraft && (
                  <button
                    type="button"
                    className="button small primary"
                    disabled={postAvatarSaving}
                    onClick={() => void savePostAvatar(postAvatarDraft)}
                  >
                    {postAvatarSaving ? "保存中…" : "保存头像"}
                  </button>
                )}
                {signedInProfile.avatarData && (
                  <button
                    type="button"
                    className="button small"
                    disabled={postAvatarSaving}
                    onClick={() => void savePostAvatar(null)}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    恢复默认
                  </button>
                )}
              </div>
              <p className={styles.avatarHint}>支持 PNG、JPEG、GIF、WebP，最大 {AVATAR_MAX_MB} MB，保存后立即同步团队展示。</p>
            </div>
          </div>
          {postAvatarError && <p className="notice" role="alert">{postAvatarError}</p>}
        </div>

        <form className={styles.setupCard} onSubmit={confirmPostVerifyEmail}>
          <div className={styles.setupHeader}>
            <strong>
              <ShieldCheck size={16} aria-hidden="true" />
              邮箱验证与绑定
            </strong>
            {isCurrentEmailVerified ? (
              <span className={styles.badgeVerified}>
                <CheckCircle2 size={13} aria-hidden="true" />
                已验证
              </span>
            ) : (
              <span className={styles.badgePending}>未验证</span>
            )}
          </div>
          {!emailVerificationAvailable && (
            <p className="notice" role="status">
              站点尚未配置发信服务（QQ SMTP 或 Resend），暂无法发送验证码，可先直接进入工作台。
            </p>
          )}
          <div className="field">
            <label htmlFor="post-verify-email">邮箱地址</label>
            <input
              id="post-verify-email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              placeholder="name@example.com"
              value={verifyEmail}
              onChange={(e) => {
                setVerifyEmail(e.target.value);
                if (verifyError) setVerifyError("");
              }}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="post-verify-code">6 位邮箱验证码</label>
            <div className={styles.codeRow}>
              <input
                id="post-verify-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="输入 6 位数字"
                className={styles.codeInput}
                value={verifyCode}
                onChange={(e) => {
                  setVerifyCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                  if (verifyError) setVerifyError("");
                }}
                required
              />
              <button
                type="button"
                className={`button ${styles.sendBtn}`}
                disabled={verifySending || verifyCooldown > 0 || !emailVerificationAvailable}
                onClick={() => void sendPostVerifyCode()}
              >
                {verifySending ? "发送中…" : verifyCooldown > 0 ? `${verifyCooldown}s 后重发` : "发送验证码"}
              </button>
            </div>
          </div>
          {verifyNotice && <p className="notice" role="status">{verifyNotice}</p>}
          {verifyError && <p className="notice" role="alert">{verifyError}</p>}
          <div className="form-actions">
            <button
              type="submit"
              className="button small primary"
              disabled={verifySubmitting || verifyCode.length !== 6 || !emailVerificationAvailable}
            >
              {verifySubmitting ? "验证中…" : "完成邮箱验证"}
            </button>
          </div>
        </form>

        <button
          type="button"
          className={`button primary ${styles.enterBtn}`}
          onClick={() => window.location.replace(destination)}
        >
          进入工作台
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <div className={styles.wrapper}>
      <div className={styles.modeTabs} role="tablist" aria-label="登录方式">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "password"}
          className={`${styles.modeTab} ${mode === "password" ? styles.modeTabActive : ""}`}
          onClick={() => {
            setMode("password");
            setError("");
          }}
        >
          <KeyRound size={15} aria-hidden="true" />
          <span>密码登录</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "email"}
          className={`${styles.modeTab} ${mode === "email" ? styles.modeTabActive : ""}`}
          onClick={() => {
            setMode("email");
            setError("");
          }}
        >
          <Mail size={15} aria-hidden="true" />
          <span>邮箱验证登录</span>
        </button>
      </div>

      <form
        className={`login-form ${styles.formCompact}`}
        action={mode === "password" ? "/api/auth/login" : "/api/auth/email-login"}
        method="post"
        onSubmit={submit}
      >
        {mode === "password" ? (
          <>
            <div className="field">
              <label htmlFor="login-username">用户名</label>
              <input
                id="login-username"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={40}
              />
            </div>
            <PasswordField id="login-password" name="password" label="密码" autoComplete="current-password" required />
          </>
        ) : (
          <>
            {!emailVerificationAvailable && (
              <p className="notice" role="status">
                当前站点尚未配置邮件发送服务（QQ SMTP 或 Resend），请先使用「密码登录」或联系管理员开启发信。
              </p>
            )}
            <div className="field">
              <label htmlFor="login-email">绑定邮箱</label>
              <input
                id="login-email"
                name="email"
                type="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={254}
                placeholder="输入已完成验证绑定的邮箱"
                value={loginEmail}
                onChange={(e) => {
                  setLoginEmail(e.target.value);
                  if (error) setError("");
                }}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="login-email-code">6 位邮箱验证码</label>
              <div className={styles.codeRow}>
                <input
                  id="login-email-code"
                  name="code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="6 位数字"
                  className={styles.codeInput}
                  value={loginCode}
                  onChange={(e) => {
                    setLoginCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                    if (error) setError("");
                  }}
                  required
                />
                <button
                  type="button"
                  className={`button ${styles.sendBtn}`}
                  disabled={sendingLoginCode || loginCooldown > 0 || !emailVerificationAvailable}
                  onClick={() => void sendLoginCode()}
                >
                  {sendingLoginCode ? "发送中…" : loginCooldown > 0 ? `${loginCooldown}s 后重发` : "发送验证码"}
                </button>
              </div>
            </div>
            {loginCodeNotice && <p className="notice" role="status">{loginCodeNotice}</p>}
          </>
        )}

        <div className={styles.avatarBox}>
          <button
            type="button"
            className={styles.avatarToggle}
            aria-expanded={showPreAvatar}
            onClick={() => setShowPreAvatar((prev) => !prev)}
          >
            <span className={styles.avatarToggleLeft}>
              <Camera size={15} aria-hidden="true" />
              <span>登录时顺便更换头像（可选）</span>
            </span>
            <span className={styles.avatarToggleHint}>
              {preAvatarPreview ? "已选新头像" : showPreAvatar ? "收起" : "展开"}
            </span>
          </button>

          {showPreAvatar && (
            <div className={styles.avatarEditor}>
              <div className={styles.previewCircle}>
                {preAvatarPreview ? (
                  <Image
                    src={preAvatarPreview}
                    alt="新头像预览"
                    width={48}
                    height={48}
                    unoptimized
                    className={styles.previewImg}
                  />
                ) : (
                  <Camera size={20} aria-hidden="true" />
                )}
              </div>
              <div className={styles.avatarMeta}>
                <input
                  ref={preAvatarInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp"
                  style={{ display: "none" }}
                  disabled={pending}
                  onChange={handlePreAvatarPick}
                />
                <div className={styles.avatarActions}>
                  <button
                    type="button"
                    className="button small"
                    disabled={pending}
                    onClick={() => preAvatarInputRef.current?.click()}
                  >
                    <Upload size={14} aria-hidden="true" />
                    {preAvatarPreview ? "重新选择" : "选择头像图片"}
                  </button>
                  {preAvatarPreview && (
                    <button
                      type="button"
                      className="button small"
                      disabled={pending}
                      onClick={() => {
                        setPreAvatarPreview(null);
                        setPreAvatarError("");
                      }}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      取消
                    </button>
                  )}
                </div>
                <p className={styles.avatarHint}>
                  支持 PNG、JPEG、GIF、WebP（最大 {AVATAR_MAX_MB} MB），登录验证通过后自动应用。
                </p>
              </div>
            </div>
          )}
          {preAvatarError && <p className="notice" role="alert">{preAvatarError}</p>}
        </div>

        <label className={styles.postCheck}>
          <input
            type="checkbox"
            checked={openPostSetup}
            onChange={(e) => setOpenPostSetup(e.target.checked)}
          />
          <span>登录后先在当前页验证邮箱或调整头像</span>
        </label>

        {error && <p className="notice" role="alert">{error}</p>}

        <button
          className="button primary"
          type="submit"
          disabled={pending || (mode === "email" && (!emailVerificationAvailable || loginCode.length !== 6))}
        >
          {pending
            ? "正在验证登录…"
            : mode === "email"
              ? "验证邮箱并登录"
              : openPostSetup
                ? "登录并前往验证 / 换头像"
                : "登录"}
        </button>
      </form>
    </div>
  );
}
