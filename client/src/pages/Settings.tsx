import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AppHeader } from "../components/AppHeader";
import { HelpPopover } from "../components/HelpPopover";
import { HeaderUserLeft } from "../components/HeaderUserLeft";
import { api, downloadFile } from "../api";
import { useAuth } from "../auth";

export function Settings() {
  const navigate = useNavigate();
  const { user, refreshUser, logout, logoutEverywhere } = useAuth();
  const [signedInDevices, setSignedInDevices] = useState<number | null>(null);
  const [signingOutEverywhere, setSigningOutEverywhere] = useState(false);
  const [memberFormValid, setMemberFormValid] = useState(false);
  const [creatingMember, setCreatingMember] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [opening, setOpening] = useState("");
  const [shareWithHousehold, setShareWithHousehold] = useState(true);
  const [assignedUserId, setAssignedUserId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [regeneratingInviteCode, setRegeneratingInviteCode] = useState(false);
  const [resetPasswordBusyId, setResetPasswordBusyId] = useState<number | null>(null);
  const [resetPasswordDrafts, setResetPasswordDrafts] = useState<
    Record<number, string>
  >({});
  const [adminStatusSavingId, setAdminStatusSavingId] = useState<number | null>(
    null
  );
  const [accessSavingId, setAccessSavingId] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);

  async function exportCsv() {
    setExporting(true);
    setError(null);
    try {
      await downloadFile("/api/export/transactions.csv", "ebb-and-flow-transactions.csv");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not download");
    } finally {
      setExporting(false);
    }
  }

  useEffect(() => {
    if (user?.id == null) return;
    void api<{ signed_in_devices: number }>("/api/me/sessions")
      .then((d) => setSignedInDevices(d.signed_in_devices))
      .catch(() => setSignedInDevices(null));
  }, [user?.id]);

  async function signOutEverywhere() {
    if (
      !window.confirm(
        "Sign out on every device, including this one?\n\nUse this if a phone or computer was lost or someone else used your account."
      )
    ) {
      return;
    }
    setSigningOutEverywhere(true);
    setError(null);
    try {
      await logoutEverywhere();
      navigate("/login", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign out everywhere");
      setSigningOutEverywhere(false);
    }
  }

  useEffect(() => {
    if (user?.id != null) {
      setAssignedUserId((prev) => (prev === null ? user.id : prev));
    }
  }, [user?.id]);

  function syncMemberFormValidity(form: HTMLFormElement) {
    const fd = new FormData(form);
    const username = String(fd.get("newMemberUsername") ?? "").trim();
    const password = String(fd.get("newMemberPassword") ?? "");
    setMemberFormValid(username.length > 0 && password.length >= 8);
  }

  async function createEnvelope(e: React.FormEvent) {
    e.preventDefault();
    const raw = opening.replace(/[^0-9.]/g, "");
    const dollars = parseFloat(raw || "0");
    const cents = Math.round(dollars * 100);
    if (!name.trim()) return;
    setCreating(true);
    setError(null);
    setInfo(null);
    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
        opening_balance_cents: cents,
        shared_with_household: shareWithHousehold,
      };
      if (
        shareWithHousehold &&
        user?.is_admin &&
        assignedUserId != null
      ) {
        body.assigned_user_id = assignedUserId;
      }
      await api("/api/envelopes", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setName("");
      setOpening("");
      setShareWithHousehold(true);
      setAssignedUserId(user?.id ?? null);
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create envelope");
    } finally {
      setCreating(false);
    }
  }

  async function createFamilyAccount(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const username = String(fd.get("newMemberUsername") ?? "").trim();
    const password = String(fd.get("newMemberPassword") ?? "");
    const isAdmin = fd.get("newMemberIsAdmin") === "on";
    if (!user?.is_admin || !username || password.length < 8) return;
    setCreatingMember(true);
    setError(null);
    setInfo(null);
    try {
      await api("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({
          username,
          password,
          is_admin: isAdmin,
        }),
      });
      form.reset();
      setMemberFormValid(false);
      await refreshUser();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create account");
    } finally {
      setCreatingMember(false);
    }
  }

  async function setMemberAdmin(memberId: number, is_admin: boolean) {
    if (!user?.is_admin) return;
    setAdminStatusSavingId(memberId);
    setError(null);
    setInfo(null);
    try {
      await api(`/api/admin/users/${memberId}`, {
        method: "PATCH",
        body: JSON.stringify({ is_admin }),
      });
      await refreshUser();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not update administrator status"
      );
    } finally {
      setAdminStatusSavingId(null);
    }
  }

  async function setMemberAccess(memberId: number, username: string, disabled: boolean) {
    if (!user?.is_admin) return;
    if (
      disabled &&
      !window.confirm(
        `Turn off access for ${username}?\n\nThey'll be signed out on every device and can't sign in until you turn access back on. Their transactions stay in the history, and their schedules pause.`
      )
    ) {
      return;
    }
    setAccessSavingId(memberId);
    setError(null);
    setInfo(null);
    try {
      await api(`/api/admin/users/${memberId}`, {
        method: "PATCH",
        body: JSON.stringify({ disabled }),
      });
      await refreshUser();
      setInfo(disabled ? `${username} can no longer sign in.` : `${username} can sign in again.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change access");
    } finally {
      setAccessSavingId(null);
    }
  }

  async function changeMyPassword(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const currentPassword = String(fd.get("currentPassword") ?? "");
    const newPassword = String(fd.get("newPassword") ?? "");
    const confirmPassword = String(fd.get("confirmPassword") ?? "");

    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }

    setChangingPassword(true);
    setError(null);
    setInfo(null);
    try {
      await api("/api/me/password", {
        method: "PATCH",
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      form.reset();
      // Password change revokes active sessions; require fresh login immediately.
      logout();
      navigate("/login", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change password");
    } finally {
      setChangingPassword(false);
    }
  }

  async function regenerateInviteCode() {
    if (!user?.is_admin) return;
    setRegeneratingInviteCode(true);
    setError(null);
    setInfo(null);
    try {
      await api("/api/household/invite-code/regenerate", { method: "POST" });
      await refreshUser();
      setInfo("Invite code regenerated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not regenerate invite code");
    } finally {
      setRegeneratingInviteCode(false);
    }
  }

  async function resetMemberPassword(memberId: number) {
    if (!user?.is_admin) return;
    const nextPassword = (resetPasswordDrafts[memberId] ?? "").trim();
    if (nextPassword.length < 8) {
      setError("Reset password must be at least 8 characters.");
      return;
    }
    setResetPasswordBusyId(memberId);
    setError(null);
    setInfo(null);
    try {
      await api(`/api/admin/users/${memberId}/password`, {
        method: "PATCH",
        body: JSON.stringify({ new_password: nextPassword }),
      });
      setResetPasswordDrafts((prev) => ({ ...prev, [memberId]: "" }));
      setInfo("Password reset successfully.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset password");
    } finally {
      setResetPasswordBusyId(null);
    }
  }

  function confirmInviteCodeRegeneration(): boolean {
    return window.confirm(
      "Regenerate the household invite code?\n\nAnyone using the current code will no longer be able to join with it."
    );
  }

  function confirmMemberPasswordReset(username: string): boolean {
    return window.confirm(
      `Reset password for ${username}?\n\nThis will sign them out of active sessions.`
    );
  }

  const adminMemberCount = user?.household
    ? user.household.members.filter((m) => m.is_admin && !m.disabled).length
    : 0;
  const soleAdminInHousehold = adminMemberCount === 1;

  return (
    <div className="min-h-[100dvh] w-full min-w-0 overflow-x-clip bg-paper">
      <AppHeader left={<HeaderUserLeft user={user} />} />

      <main className="safe-x safe-b page-y mx-auto w-full min-w-0 max-w-3xl">
        <Link
          to="/"
          className="mb-4 inline-block text-sm font-medium text-accent hover:underline"
        >
          ← Dashboard
        </Link>
        <div className="mb-6 sm:mb-8">
          <h1 className="font-display text-2xl font-semibold text-ink sm:text-3xl">
            <HelpPopover
              content={
                <span>
                  Add envelopes and manage who can sign in. New accounts are
                  created by an administrator, not a public sign-up page.
                </span>
              }
            >
              <span className="font-display text-2xl font-semibold sm:text-3xl">
                Settings
              </span>
            </HelpPopover>
          </h1>
        </div>
        {error && (
          <div
            className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 shadow-sm dark:border-red-400/60 dark:bg-red-950/70 dark:text-red-50 dark:shadow-[0_0_32px_rgba(255,60,120,0.45),0_0_60px_rgba(239,68,68,0.2)]"
            role="alert"
          >
            {error}
          </div>
        )}
        {info && (
          <div
            className="mb-6 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 shadow-sm dark:border-emerald-400/60 dark:bg-emerald-950/60 dark:text-emerald-50"
            role="status"
          >
            {info}
          </div>
        )}

        {user?.household && (
          <>
            <section className="neon-panel mb-8 rounded-2xl border border-border bg-card p-4 shadow-sm sm:mb-10 sm:p-6">
              <h2 className="font-display text-base font-semibold text-ink sm:text-lg">
                Your data
              </h2>
              <p className="mt-2 text-sm text-muted">
                Download every transaction in the envelopes you can see, as a CSV
                file that opens in Numbers, Excel or Google Sheets.
              </p>
              <div className="pt-3 sm:flex sm:justify-end">
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void exportCsv()}
                  className="btn-secondary w-full touch-manipulation sm:w-auto"
                >
                  {exporting ? "Preparing…" : "Download transactions (CSV)"}
                </button>
              </div>
            </section>

            <section className="neon-panel mb-8 rounded-2xl border border-border bg-card p-4 shadow-sm sm:mb-10 sm:p-6">
              <h2 className="font-display text-base font-semibold text-ink sm:text-lg">
                Security
              </h2>
              <form onSubmit={changeMyPassword} className="mt-4 space-y-3">
                <p className="text-sm text-muted">
                  Change your password. You will be signed out on success.
                </p>
                <label className="block text-sm font-medium text-ink">
                  Current password
                  <input
                    name="currentPassword"
                    type="password"
                    autoComplete="current-password"
                    minLength={8}
                    required
                    className="input-field mt-1"
                  />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm font-medium text-ink">
                    New password
                    <input
                      name="newPassword"
                      type="password"
                      autoComplete="new-password"
                      minLength={8}
                      required
                      className="input-field mt-1"
                    />
                  </label>
                  <label className="block text-sm font-medium text-ink">
                    Confirm new password
                    <input
                      name="confirmPassword"
                      type="password"
                      autoComplete="new-password"
                      minLength={8}
                      required
                      className="input-field mt-1"
                    />
                  </label>
                </div>
                <div className="pt-1 sm:flex sm:justify-end">
                  <button
                    type="submit"
                    disabled={changingPassword}
                    className="btn-primary w-full touch-manipulation sm:w-auto"
                  >
                    {changingPassword ? "Saving…" : "Change password"}
                  </button>
                </div>
              </form>
              <div className="mt-6 border-t border-border pt-4">
                <p className="text-sm text-muted">
                  {signedInDevices == null
                    ? "Signing out here keeps your other devices signed in."
                    : signedInDevices === 1
                      ? "You're signed in on 1 device. Signing out here keeps other devices signed in."
                      : `You're signed in on ${signedInDevices} devices. Signing out here keeps the others signed in.`}
                </p>
                <div className="pt-3 sm:flex sm:justify-end">
                  <button
                    type="button"
                    disabled={signingOutEverywhere}
                    onClick={() => void signOutEverywhere()}
                    className="btn-secondary w-full touch-manipulation sm:w-auto"
                  >
                    {signingOutEverywhere ? "Signing out…" : "Sign out everywhere"}
                  </button>
                </div>
              </div>
              {/* The invite code only matters when open registration is on. */}
              {user.open_registration ? (
              <div className="mt-6 rounded-xl border border-border bg-paper/70 p-3 dark:bg-black/25">
                <p className="text-xs font-medium uppercase tracking-wide text-muted">
                  Household invite code
                </p>
                <p className="mt-1 break-all font-mono text-sm text-ink">
                  {user.household.invite_code}
                </p>
                {user.is_admin ? (
                  <div className="mt-3 sm:flex sm:justify-end">
                    <button
                      type="button"
                      disabled={regeneratingInviteCode}
                      onClick={() => {
                        if (!confirmInviteCodeRegeneration()) return;
                        void regenerateInviteCode();
                      }}
                      className="btn-primary w-full touch-manipulation sm:w-auto"
                    >
                      {regeneratingInviteCode
                        ? "Regenerating…"
                        : "Regenerate invite code"}
                    </button>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-muted">
                    Only administrators can regenerate the invite code.
                  </p>
                )}
              </div>
              ) : null}
            </section>

            <section className="neon-panel mb-8 rounded-2xl border border-border bg-card p-4 shadow-sm sm:mb-10 sm:p-6">
              <h2 className="font-display text-base font-semibold text-ink sm:text-lg">
                <HelpPopover
                  content={
                    <span>
                      Set a starting balance, then add Ebb and Flow on the
                      envelope page.
                    </span>
                  }
                >
                  <span className="font-display text-base font-semibold sm:text-lg">
                    New envelope
                  </span>
                </HelpPopover>
              </h2>
              <form onSubmit={createEnvelope} className="mt-4 space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                  <label className="block min-w-0 flex-1 text-sm font-medium text-ink">
                    Name
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Groceries"
                      className="input-field mt-1"
                    />
                  </label>
                  <label className="block w-full text-sm font-medium text-ink sm:w-40 sm:shrink-0">
                    Starting balance
                    <input
                      value={opening}
                      onChange={(e) => setOpening(e.target.value)}
                      placeholder="0.00"
                      inputMode="decimal"
                      className="input-field mt-1"
                    />
                  </label>
                </div>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-paper/60 p-3 dark:bg-black/20">
                  <input
                    type="checkbox"
                    checked={shareWithHousehold}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setShareWithHousehold(checked);
                      if (checked && user?.id != null) {
                        setAssignedUserId(user.id);
                      }
                    }}
                    className="mt-0.5 h-5 w-5 shrink-0 accent-accent"
                  />
                  <span className="flex min-w-0 flex-1 items-start justify-between gap-2">
                    <span className="block text-sm font-medium text-ink">
                      Share with household
                    </span>
                    <HelpPopover
                      variant="plain"
                      content={
                        <span>
                          Shared envelopes are visible to everyone; the assigned
                          user can add and edit (admins can always edit). Uncheck
                          for a private envelope only you can see.
                        </span>
                      }
                    >
                      <span className="shrink-0 text-xs text-muted" aria-label="About sharing">
                        ⓘ
                      </span>
                    </HelpPopover>
                  </span>
                </label>
                {user.is_admin && shareWithHousehold && user.household ? (
                  <label className="block text-sm font-medium text-ink">
                    <span className="flex items-center gap-1.5">
                      Assigned user
                      <HelpPopover
                        variant="plain"
                        content={
                          <span>
                            Who can add transactions and edit this shared envelope
                            (you remain the creator).
                          </span>
                        }
                      >
                        <span className="text-xs font-normal text-muted" aria-label="About assignment">
                          ⓘ
                        </span>
                      </HelpPopover>
                    </span>
                    <select
                      value={assignedUserId ?? user.id}
                      onChange={(e) =>
                        setAssignedUserId(Number(e.target.value))
                      }
                      className="input-field mt-1"
                    >
                      {[...user.household.members]
                        .sort((a, b) =>
                          a.username.localeCompare(b.username, undefined, {
                            sensitivity: "base",
                          })
                        )
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.username}
                            {m.is_admin ? " (admin)" : ""}
                            {m.id === user.id ? " — you" : ""}
                          </option>
                        ))}
                    </select>
                  </label>
                ) : null}
                <div className="pt-1 sm:flex sm:justify-end">
                  <button
                    type="submit"
                    disabled={creating || !name.trim()}
                    className="btn-primary w-full touch-manipulation sm:w-auto"
                  >
                    {creating ? "Adding…" : "Add"}
                  </button>
                </div>
              </form>
            </section>

            <section className="neon-panel mb-8 rounded-2xl border border-border bg-card p-4 shadow-sm sm:mb-10 sm:p-6">
              <h2 className="font-display text-base font-semibold text-ink sm:text-lg">
                <HelpPopover
                  content={
                    <span>Accounts that share envelopes and activity.</span>
                  }
                >
                  <span className="font-display text-base font-semibold sm:text-lg">
                    Users
                  </span>
                </HelpPopover>
              </h2>
              {user.is_admin ? (
                <form
                  onSubmit={createFamilyAccount}
                  onInput={(ev) =>
                    syncMemberFormValidity(ev.currentTarget as HTMLFormElement)
                  }
                  className="neon-panel mt-4 rounded-xl border border-border bg-paper/80 p-3 dark:bg-black/25 sm:p-4"
                >
                  <p className="flex flex-wrap items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted">
                    <span>Add user</span>
                    <HelpPopover
                      variant="plain"
                      content={
                        <span>
                          Creates a login. Share the password with them securely.
                        </span>
                      }
                    >
                      <span className="text-[10px] normal-case" aria-label="About adding users">
                        ⓘ
                      </span>
                    </HelpPopover>
                  </p>
                  <div className="mt-3 flex flex-col gap-3">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                      <label className="block min-w-0 flex-1 text-sm font-medium text-ink">
                        Username
                        <input
                          name="newMemberUsername"
                          type="text"
                          autoComplete="off"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          className="input-field mt-1"
                        />
                      </label>
                      <label className="block w-full text-sm font-medium text-ink sm:w-44 sm:shrink-0">
                        Password
                        <input
                          name="newMemberPassword"
                          type="password"
                          autoComplete="new-password"
                          minLength={8}
                          spellCheck={false}
                          className="input-field mt-1"
                        />
                      </label>
                    </div>
                    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-paper/60 p-3 dark:bg-black/20">
                      <input
                        type="checkbox"
                        name="newMemberIsAdmin"
                        className="mt-0.5 h-5 w-5 shrink-0 accent-accent"
                      />
                      <span className="flex min-w-0 flex-1 items-start justify-between gap-2 text-sm text-ink">
                        <span className="font-medium">Administrator</span>
                        <HelpPopover
                          variant="plain"
                          content={
                            <span>
                              Can edit any shared envelope, assign who manages
                              shared envelopes, and create accounts.
                            </span>
                          }
                        >
                          <span className="shrink-0 text-xs text-muted" aria-label="About administrators">
                            ⓘ
                          </span>
                        </HelpPopover>
                      </span>
                    </label>
                    <button
                      type="submit"
                      disabled={creatingMember || !memberFormValid}
                      className="btn-primary w-full touch-manipulation sm:w-auto sm:self-start"
                    >
                      {creatingMember ? "Creating…" : "Create account"}
                    </button>
                  </div>
                </form>
              ) : (
                <p className="mt-4 text-sm text-muted">
                  Ask an administrator to create an account if someone new needs
                  access.
                </p>
              )}
              <div className="mt-6">
                <p className="text-xs font-medium uppercase tracking-wide text-muted">
                  Who has access
                </p>
                <ul className="mt-2 space-y-2">
                  {user.household.members.map((m) => {
                    const saving = adminStatusSavingId === m.id;
                    const lockLastAdmin = soleAdminInHousehold && m.is_admin;
                    return (
                      <li
                        key={m.id}
                        className="max-w-full rounded-xl border border-border bg-paper px-3 py-2.5 text-sm text-ink dark:border-[rgba(0,245,255,0.55)] dark:bg-black/40 dark:shadow-[0_0_20px_rgba(0,240,255,0.45),0_0_40px_rgba(200,79,255,0.2)]"
                      >
                        <div className="flex max-w-full flex-wrap items-center justify-between gap-3">
                          <span className="min-w-0 break-all">
                            <span className="font-medium">{m.username}</span>
                            {m.is_admin ? (
                              <span className="ml-1.5 text-xs font-medium text-accent">
                                admin
                              </span>
                            ) : null}
                            {m.id === user.id ? (
                              <span className="ml-1 text-muted">(you)</span>
                            ) : null}
                            {m.disabled ? (
                              <span className="ml-1.5 text-xs font-medium text-warm">
                                access off
                              </span>
                            ) : null}
                          </span>
                          {user.is_admin ? (
                            <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs text-muted">
                              <input
                                type="checkbox"
                                className="h-4 w-4 shrink-0 accent-accent disabled:cursor-not-allowed disabled:opacity-60"
                                checked={m.is_admin}
                                disabled={saving || lockLastAdmin}
                                title={
                                  lockLastAdmin
                                    ? "Promote another administrator before removing the last one."
                                    : undefined
                                }
                                onChange={(e) => {
                                  void setMemberAdmin(m.id, e.target.checked);
                                }}
                              />
                              <span className="text-ink">Administrator</span>
                            </label>
                          ) : null}
                        </div>
                        {user.is_admin ? (
                          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
                            <label className="block min-w-0 flex-1 text-xs font-medium uppercase tracking-wide text-muted">
                              Reset password
                              <input
                                type="password"
                                minLength={8}
                                placeholder="New temporary password"
                                value={resetPasswordDrafts[m.id] ?? ""}
                                onChange={(e) =>
                                  setResetPasswordDrafts((prev) => ({
                                    ...prev,
                                    [m.id]: e.target.value,
                                  }))
                                }
                                className="input-field mt-1 normal-case tracking-normal"
                              />
                            </label>
                            <button
                              type="button"
                              disabled={
                                resetPasswordBusyId === m.id ||
                                (resetPasswordDrafts[m.id] ?? "").trim().length < 8
                              }
                              onClick={() => {
                                if (!confirmMemberPasswordReset(m.username)) return;
                                void resetMemberPassword(m.id);
                              }}
                              className="btn-primary w-full touch-manipulation sm:w-auto"
                            >
                              {resetPasswordBusyId === m.id
                                ? "Resetting…"
                                : "Reset password"}
                            </button>
                          </div>
                        ) : null}
                        {user.is_admin && m.id !== user.id ? (
                          <div className="mt-2 sm:flex sm:justify-end">
                            <button
                              type="button"
                              disabled={accessSavingId === m.id || (lockLastAdmin && !m.disabled)}
                              onClick={() =>
                                void setMemberAccess(m.id, m.username, !m.disabled)
                              }
                              className="btn-secondary w-full touch-manipulation sm:w-auto"
                            >
                              {accessSavingId === m.id
                                ? "Saving…"
                                : m.disabled
                                  ? "Turn access back on"
                                  : "Turn off access"}
                            </button>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
