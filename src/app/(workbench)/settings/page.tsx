"use client";

import { notifySessionChange } from "@/lib/workspace-client";
import { useState, type FormEvent } from "react";
import { LockKeyhole, Mail, Save, ShieldCheck, UserRound } from "lucide-react";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ClientPage, apiRequest, useApi } from "@/components/ClientPage";
import { AntigravityCursorSettingsSection } from "@/components/AntigravityCursor";
import { ThemeSettingsSection } from "@/components/ThemeSettingsSection";
import { WallpaperSettingsSection } from "@/components/WallpaperSettingsSection";
import { AvatarDisplay } from "@/components/AvatarDisplay";
import { PasswordField } from "@/components/PasswordField";
import { PasswordStrengthIndicator } from "@/components/PasswordStrengthIndicator";
import { useToast } from "@/components/ToastProvider";
import { parseError } from "@/lib/error-handler";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";
import { AVATAR_MAX_BYTES, AVATAR_MAX_MB } from "@/lib/avatar";

interface Profile {
  userId: number;
  username: string;
  teamAlias: string;
  avatarData: string | null;
  notificationEmail: string;
  emailVerifiedAt: string | null;
  hideTeamSpend: boolean;
}

interface ProfileResponse {
  profile: Profile;
  workspace: { accounts: number; subscriptions: number };
}

function ProfileAvatar({ profile, refresh }: { profile: Profile; refresh: () => Promise<void> }) {
  const toast = useToast();
  const [preview, setPreview] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(avatarData: string | null) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await apiRequest("/api/me/avatar", { method: "POST", body: JSON.stringify({ avatarData }) });
      await refresh();
      setPreview(undefined);
      toast.success(avatarData ? "头像已保存" : "已恢复默认头像");
    } catch (cause) {
      setError(parseError(cause).message);
    } finally {
      setSaving(false);
    }
  }

  return <form className="form" onSubmit={(event) => { event.preventDefault(); if (preview) void save(preview); }}>
    <div className="profile-avatar-field">
      <AvatarDisplay avatarData={preview ?? profile.avatarData ?? undefined} userId={profile.userId} />
      <div className="field">
        <label htmlFor="profile-avatar">头像</label>
        <input id="profile-avatar" type="file" accept="image/png,image/jpeg,image/gif,image/webp" aria-describedby="profile-avatar-hint" disabled={saving} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file) return;
          setPreview(undefined);
          if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type) || file.size > AVATAR_MAX_BYTES) {
            setError(`请选择 ${AVATAR_MAX_MB} MB 以内的 PNG、JPEG、GIF 或 WebP 图片`);
            return;
          }
          setError("");
          setSaving(true);
          const reader = new FileReader();
          reader.onload = () => setPreview(String(reader.result));
          reader.onerror = () => setError("无法读取图片，请重新选择");
          reader.onloadend = () => setSaving(false);
          reader.readAsDataURL(file);
        }} />
        <span className="profile-hint" id="profile-avatar-hint">团队成员可以看到。支持 PNG、JPEG、GIF、WebP，最大 {AVATAR_MAX_MB} MB。</span>
      </div>
    </div>
    {error && <div className="notice" role="alert">{error}</div>}
    <div className="form-actions">
      {profile.avatarData && <button type="button" className="button" disabled={saving} onClick={() => void save(null)}>恢复默认头像</button>}
      <button className="button primary" disabled={saving || !preview}><Save size={15} aria-hidden="true" />保存头像</button>
    </div>
  </form>;
}

function NotificationEmailForm({
  email,
  verifiedAt,
  refresh,
}: {
  email: string;
  verifiedAt: string | null;
  refresh: () => Promise<void>;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [verifyCode, setVerifyCode] = useState("");
  const [verifyMessage, setVerifyMessage] = useState("");
  const [error, setError] = useState("");
  const value = draft ?? email;
  const trimmed = value.trim();
  const isVerified = Boolean(verifiedAt && trimmed && trimmed.toLowerCase() === email.trim().toLowerCase());

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const notificationEmail = value.trim();
    if (saving || notificationEmail === email) return;
    setSaving(true);
    setError("");
    setVerifyMessage("");
    try {
      await apiRequest("/api/profile", { method: "PATCH", body: JSON.stringify({ notificationEmail }) });
      await refresh();
      setDraft(null);
      setVerifyCode("");
      toast.success(notificationEmail ? "收件邮箱已保存（如需验证码登录请完成邮箱验证）" : "收件邮箱已清除");
    } catch (cause) {
      setError(parseError(cause).message);
    } finally {
      setSaving(false);
    }
  }

  async function sendVerifyCode() {
    if (sendingCode || !trimmed) return;
    setSendingCode(true);
    setError("");
    setVerifyMessage("");
    try {
      const res = await apiRequest<{ message?: string }>("/api/me/email-verification/send", {
        method: "POST",
        body: JSON.stringify({ email: trimmed }),
      });
      setVerifyMessage(res.message || "6 位验证码已发送，请在 10 分钟内完成验证");
      toast.success("验证邮件已发送");
    } catch (cause) {
      setError(parseError(cause).message);
    } finally {
      setSendingCode(false);
    }
  }

  async function submitVerifyCode() {
    if (verifyingCode || !trimmed || verifyCode.length !== 6) return;
    setVerifyingCode(true);
    setError("");
    try {
      await apiRequest("/api/me/email-verification/verify", {
        method: "POST",
        body: JSON.stringify({ email: trimmed, code: verifyCode }),
      });
      await refresh();
      setDraft(null);
      setVerifyCode("");
      setVerifyMessage("邮箱已完成验证，现可用于邮箱验证码登录。");
      toast.success("邮箱验证成功");
    } catch (cause) {
      setError(parseError(cause).message);
    } finally {
      setVerifyingCode(false);
    }
  }

  return <form className="form" onSubmit={save}>
    <div className="field">
      <label htmlFor="notification-email">收件邮箱 {isVerified ? "（已验证）" : trimmed ? "（未验证）" : ""}</label>
      <input id="notification-email" name="notificationEmail" type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} aria-describedby="notification-email-hint" disabled={saving} value={value} onChange={(event) => setDraft(event.target.value)} />
      <span className="profile-hint" id="notification-email-hint">仅本人可见，用于接收每日冠军通知。仅完成验证后的邮箱可用于登录页免密验证码登录。</span>
    </div>
    {trimmed && !isVerified && (
      <div className="field">
        <label htmlFor="profile-email-verify-code">邮箱验证（开启免密验证码登录）</label>
        <div className="form-actions">
          <input
            id="profile-email-verify-code"
            type="text"
            inputMode="numeric"
            maxLength={6}
            placeholder="输入 6 位验证码"
            value={verifyCode}
            onChange={(event) => setVerifyCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            style={{ maxWidth: 160 }}
          />
          <button type="button" className="button" disabled={sendingCode} onClick={() => void sendVerifyCode()}>
            {sendingCode ? "发送中…" : "发送验证码"}
          </button>
          <button type="button" className="button primary" disabled={verifyingCode || verifyCode.length !== 6} onClick={() => void submitVerifyCode()}>
            {verifyingCode ? "验证中…" : "确认验证"}
          </button>
        </div>
      </div>
    )}
    {verifyMessage && <div className="notice" role="status">{verifyMessage}</div>}
    {error && <div className="notice" role="alert">{error}</div>}
    <div className="form-actions"><button className="button primary" disabled={saving || value.trim() === email}><Save size={15} aria-hidden="true" />{saving ? "保存中" : "保存收件邮箱"}</button></div>
  </form>;
}

function CredentialsForm({ username }: { username: string }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const toast = useToast();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const values = new FormData(event.currentTarget);
    const nextUsername = String(values.get("username") ?? "").trim().toLowerCase();
    const currentPassword = String(values.get("currentPassword") ?? "");
    const newPwd = String(values.get("newPassword") ?? "");
    if (newPwd !== values.get("confirmPassword")) {
      setError("两次输入的新密码不一致");
      return;
    }
    if (nextUsername === username && !newPwd) {
      setError("请更改登录名或填写新密码");
      return;
    }
    setError("");
    setSaving(true);
    try {
      await apiRequest("/api/auth/credentials", {
        method: "POST",
        body: JSON.stringify({ username: nextUsername, currentPassword, newPassword: newPwd || undefined }),
      });
      toast.success("登录信息已更新，即将跳转到登录页");
      notifySessionChange();
      setTimeout(() => window.location.replace("/login?updated=1"), 1000);
    } catch (cause) {
      const errorInfo = parseError(cause);
      setError(errorInfo.message);
      setSaving(false);
    }
  }

  return <form className="form" method="post" action="/api/auth/credentials" onSubmit={save}>
    <div className="field"><label htmlFor="login-name">登录名</label><input id="login-name" name="username" defaultValue={username} autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={40} /></div>
    <PasswordField id="current-password" name="currentPassword" label="当前密码" autoComplete="current-password" required />
    <div className="form-row">
      <div className="field">
        <PasswordField id="new-password" name="newPassword" label="新密码" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} describedBy="password-hint" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
        <PasswordStrengthIndicator password={newPassword} />
      </div>
      <PasswordField id="confirm-password" name="confirmPassword" label="确认新密码" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} />
    </div>
    <p className="profile-hint" id="password-hint">新密码须为 {MIN_PASSWORD_LENGTH}–{MAX_PASSWORD_LENGTH} 个字符，只改登录名时留空。保存后需重新登录。</p>
    {error && <div className="notice" role="alert">{error}</div>}
    <div className="form-actions"><button className="button primary" disabled={saving}><Save size={15} aria-hidden="true" />{saving ? "保存中" : "保存登录信息"}</button></div>
  </form>;
}

export default function SettingsPage() {
  const router = useRouter();
  const toast = useToast();
  const { data, refresh, error } = useApi<ProfileResponse>("/api/profile", {
    profile: { userId: 0, username: "", teamAlias: "", avatarData: null, notificationEmail: "", emailVerifiedAt: null, hideTeamSpend: false },
    workspace: { accounts: 0, subscriptions: 0 },
  }, 0);
  const [alias, setAlias] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingPrivacy, setSavingPrivacy] = useState(false);
  const currentAlias = alias ?? data.profile.teamAlias;

  const toggleHideSpend = async (next: boolean) => {
    if (savingPrivacy) return;
    setSavingPrivacy(true);
    try {
      await apiRequest("/api/profile", { method: "PATCH", body: JSON.stringify({ hideTeamSpend: next }) });
      await refresh();
      toast.success(next ? "已在团队排行和模型调用榜中对其他成员隐藏花费" : "已恢复在团队排行和模型调用榜中展示花费");
    } catch (cause) {
      toast.error(parseError(cause).message);
    } finally {
      setSavingPrivacy(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await apiRequest("/api/profile", { method: "PATCH", body: JSON.stringify({ teamAlias: currentAlias }) });
      await refresh();
      setAlias(null);
      router.refresh();
      toast.success("个人资料已保存，团队榜会显示新的代号");
    } catch (cause) {
      const errorInfo = parseError(cause);
      toast.error(errorInfo.message);
    } finally {
      setSaving(false);
    }
  };

  return <ClientPage>
    <WorkspaceHeader area="settings" />
    <nav className="profile-jumps" aria-label="设置页内导航">
      <a href="#profile">团队资料</a>
      <a href="#security">登录与安全</a>
      <a href="#email">邮件通知</a>
      <a href="#appearance">外观与主题</a>
    </nav>
    {error && <div className="notice page-error" role="alert">{error} <button className="button small" onClick={() => void refresh()}>重新读取</button></div>}
    <div className="profile-layout">
      <section id="profile" className="panel" aria-labelledby="profile-heading">
        <div className="panel-header"><div><h2 id="profile-heading">团队资料</h2><p>团队榜使用代号展示，不公开账户名称和登录用户名。</p></div><UserRound size={21} aria-hidden="true" /></div>
        {data.profile.userId > 0 && <ProfileAvatar profile={data.profile} refresh={refresh} />}
        <form className="form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className="field profile-alias-field">
            <label htmlFor="profile-alias">团队代号</label>
            <input id="profile-alias" aria-describedby="profile-alias-hint" maxLength={32} disabled={saving || !data.profile.username} value={currentAlias} onChange={(event) => setAlias(event.target.value)} placeholder="例如：北极星" autoComplete="nickname" />
            <span className="profile-hint" id="profile-alias-hint">最多 32 个字符，团队内唯一。留空时显示为「成员 NN」。</span>
            <button className="button primary" disabled={saving || alias === null}><Save size={15} aria-hidden="true" />{saving ? "保存中" : "保存团队代号"}</button>
          </div>
        </form>
        {data.profile.userId > 0 && (
          <label className="check-label profile-privacy">
            <input
              type="checkbox"
              aria-labelledby="profile-privacy-title"
              aria-describedby="profile-privacy-hint"
              checked={data.profile.hideTeamSpend}
              disabled={savingPrivacy}
              onChange={(event) => void toggleHideSpend(event.target.checked)}
            />
            <strong id="profile-privacy-title">对其他成员隐藏我的花费</strong>
            <span className="profile-hint" id="profile-privacy-hint">开启后，团队排行和模型调用榜会隐藏实际花费和估算花费。你仍参与请求数和 Token 排行。</span>
          </label>
        )}
      </section>
      <section id="security" className="panel" aria-labelledby="security-heading">
        <div className="panel-header"><h2 id="security-heading">登录与安全</h2><LockKeyhole size={21} aria-hidden="true" /></div>
        {data.profile.username && <CredentialsForm key={data.profile.username} username={data.profile.username} />}
        <div className="form">
          <div className="profile-security-row"><span>会话策略</span><strong>7 天，退出即撤销</strong></div>
          <div className="notice">可在顶栏点击「切换账号」退出并登录其他用户。忘记密码时联系管理员重设；重设会立即撤销旧会话。</div>
          <div className="notice">团队榜会展示你的团队代号和周期用量。你可以在「团队资料」中对其他成员隐藏花费。团队榜不会显示你的账户名称、余额或凭据。</div>
        </div>
      </section>
      <section id="email" className="panel" aria-labelledby="notifications-heading">
        <div className="panel-header"><h2 id="notifications-heading">邮件通知</h2><Mail size={21} aria-hidden="true" /></div>
        {data.profile.userId > 0 && <NotificationEmailForm email={data.profile.notificationEmail} verifiedAt={data.profile.emailVerifiedAt} refresh={refresh} />}
      </section>
      <section className="panel" aria-labelledby="workspace-heading">
        <div className="panel-header"><div><h2 id="workspace-heading">我的工作区</h2><p>只有你能管理此工作区的 AI 账户、订阅和预算。</p></div><ShieldCheck size={21} aria-hidden="true" /></div>
        <dl className="workspace-stats">
          <div><dt><Link className="text-link" href="/ai">AI 账户</Link></dt><dd>{data.profile.username ? data.workspace.accounts : "—"}</dd></div>
          <div><dt><Link className="text-link" href="/finance#subscriptions">已记录订阅</Link></dt><dd>{data.profile.username ? data.workspace.subscriptions : "—"}</dd></div>
        </dl>
      </section>
      <ThemeSettingsSection />
      <details className="panel profile-advanced">
        <summary>高级外观 · 壁纸与光标交互</summary>
        <WallpaperSettingsSection />
        <AntigravityCursorSettingsSection />
      </details>
    </div>
  </ClientPage>;
}
