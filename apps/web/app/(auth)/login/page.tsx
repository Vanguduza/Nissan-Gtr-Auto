"use client";

import { AuthSplitShell } from "@/components/auth-split-shell";
import Link from "next/link";
import { FormEvent, Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { signInWithEmailOrPhone } from "@/lib/auth-otp";
import { startCustomerOAuth, type CustomerOAuthProvider } from "@/lib/auth-oauth";
import {
  COUNTRY_DIAL_CODES,
  DEFAULT_COUNTRY_DIAL,
  countryDialOptionValue,
  nationalDigitsOnly,
  parseCountryDialOption,
  toE164,
} from "@/lib/country-dial-codes";
import { createWebClient } from "@/lib/supabase";
import {
  loadStaffContext,
  postLoginPath,
  signInWithStaffIdentifier,
} from "@/lib/staff-auth";
import { clearStaffIdleLockStorage } from "@/lib/staff-idle-lock-state";
import { safeAuthNextPath as safeNext } from "@/lib/auth-next";
import styles from "./auth.module.css";

const DEFAULT_COUNTRY_OPTION =
  COUNTRY_DIAL_CODES.find((c) => c.dial === DEFAULT_COUNTRY_DIAL && c.iso === "ZW") ??
  COUNTRY_DIAL_CODES.find((c) => c.dial === DEFAULT_COUNTRY_DIAL) ?? {
    iso: "ZW",
    name: "Zimbabwe",
    dial: DEFAULT_COUNTRY_DIAL,
  };

type LoginMethod = "email" | "phone" | "employee";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = safeNext(searchParams.get("next"));
  const staffNext = Boolean(next) && (next === "/staff" || next?.startsWith("/staff/") || next === "/procurement" || next?.startsWith("/procurement/"));
  const [staffMode, setStaffMode] = useState(staffNext);
  const [method, setMethod] = useState<LoginMethod>(staffNext ? "employee" : "email");
  const [email, setEmail] = useState("");
  const [employeeCode, setEmployeeCode] = useState("");
  const [countryOption, setCountryOption] = useState(countryDialOptionValue(DEFAULT_COUNTRY_OPTION));
  const [phoneNational, setPhoneNational] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(() => {
    const notice = searchParams.get("notice");
    if (notice === "password-reset") {
      return "Password updated. Sign in with your new password.";
    }
    if (notice === "staff-only") {
      return "That area is for staff accounts only.";
    }
    return null;
  });
  const [busy, setBusy] = useState(false);

  const selectedDial = parseCountryDialOption(countryOption)?.dial ?? DEFAULT_COUNTRY_DIAL;
  const phoneE164 = method === "phone" ? toE164(selectedDial, phoneNational) : null;
  const canSubmit = method === "email" ? Boolean(email.trim()) : method === "employee" ? Boolean(employeeCode.trim()) : Boolean(nationalDigitsOnly(phoneNational));

  async function finishStaffRedirect(client: NonNullable<ReturnType<typeof createWebClient>>) {
    const ctx = await loadStaffContext(client);
    if (!ctx.ok) {
      setMessage(ctx.error);
      return;
    }
    if (staffMode && !ctx.data?.isStaff) { await client.auth.signOut(); setMessage("Use a staff account, or choose Customer login."); return; }
    // Fresh password sign-in resets idle lock so reload after login is not locked.
    clearStaffIdleLockStorage();
    const dest = postLoginPath(
      Boolean(ctx.data?.isStaff),
      next,
      ctx.data?.roles ?? [],
      Boolean(ctx.data?.mustChangePassword),
    );
    setMessage(
      ctx.data?.mustChangePassword
        ? "Signed in — password change required…"
        : ctx.data?.isStaff
          ? "Signed in — opening staff…"
          : "Signed in — redirecting…",
    );
    router.replace(dest);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const client = createWebClient();
    if (!client) { setMessage("Supabase client is not configured."); setBusy(false); return; }

    try {
    if (method === "employee") {
      const loggedIn = await signInWithStaffIdentifier(client, employeeCode, password);
      if (!loggedIn.ok) { setBusy(false); setMessage(loggedIn.error); return; }
    } else {
      const loggedIn = await signInWithEmailOrPhone(client, {
        email: method === "email" ? email || null : null,
        phoneE164: method === "phone" ? phoneE164 : null,
        password,
      });
      if (!loggedIn.ok) { setBusy(false); setMessage(loggedIn.error); return; }
    }
    await finishStaffRedirect(client);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Sign-in failed. Please retry."); } finally { setBusy(false); }
  }

  async function onOAuth(provider: CustomerOAuthProvider) {
    setBusy(true);
    setMessage(null);
    const client = createWebClient();
    if (!client) { setMessage("Supabase client is not configured."); setBusy(false); return; }
    try {
      const started = await startCustomerOAuth(client, provider, next);
      if (!started.ok) { setBusy(false); setMessage(started.error); }
    } catch { setBusy(false); setMessage("Unable to start Google sign-in. Please try again."); }
  }

  const showCustomerOAuth = !staffMode;
  function chooseMode(staff: boolean) { setStaffMode(staff); setMethod(staff ? "employee" : "email"); setMessage(null); setPassword(""); }

  return (
    <div className={styles.form}>
      <h1 className={styles.title}>Sign in</h1>
      {!staffMode && <p className={styles.alt}>New customer? <Link href="/signup">Create an account</Link></p>}
      <div className={styles.modeSwitch} role="group" aria-label="Account type">
        <button type="button" aria-pressed={!staffMode} className={!staffMode ? styles.tabActive : styles.tab} onClick={() => chooseMode(false)}>Customer login</button>
        <button type="button" aria-pressed={staffMode} className={staffMode ? styles.tabActive : styles.tab} onClick={() => chooseMode(true)}>Staff login</button>
      </div>

      <div className={styles.tabs} role="tablist" aria-label="Sign in with">
        <button type="button" role="tab" aria-selected={method === "email"} className={method === "email" ? styles.tabActive : styles.tab} onClick={() => { setMethod("email"); setMessage(null); }}>Email</button>
        <button type="button" role="tab" aria-selected={method === "phone"} className={method === "phone" ? styles.tabActive : styles.tab} onClick={() => { setMethod("phone"); setMessage(null); }}>Phone number</button>
        {staffMode && <button type="button" role="tab" aria-selected={method === "employee"} className={method === "employee" ? styles.tabActive : styles.tab} onClick={() => { setMethod("employee"); setMessage(null); }}>Employee #</button>}
      </div>

      <form onSubmit={(e) => void onSubmit(e)}>
        {method === "email" ? (
          <label className={styles.label}>Email<input className={styles.input} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        ) : method === "phone" ? (
          <label className={styles.label}>Phone number<div className={styles.phoneRow}><select className={styles.countrySelect} aria-label="Country code" value={countryOption} onChange={(e) => setCountryOption(e.target.value)}>{COUNTRY_DIAL_CODES.map((c) => <option key={countryDialOptionValue(c)} value={countryDialOptionValue(c)}>{c.name} ({c.dial})</option>)}</select><input className={styles.input} type="tel" inputMode="numeric" pattern="[0-9]*" autoComplete="tel-national" value={phoneNational} onChange={(e) => setPhoneNational(e.target.value.replace(/\D/g, ""))} placeholder="771234567" required /></div></label>
        ) : (
          <><label className={styles.label}>Emp # / email / phone<input className={styles.input} type="text" autoComplete="username" value={employeeCode} onChange={(e) => setEmployeeCode(e.target.value)} placeholder="GTR…" required /></label></>
        )}
        <label className={styles.label}>Password<input className={styles.input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <button className={styles.submit} type="submit" disabled={busy || !canSubmit}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>

      <p className={styles.alt}><Link href="/forgot-password">Forgot password?</Link></p>

      {showCustomerOAuth ? (
        <div className={styles.oauthBlock}>
          <p className={styles.oauthDivider} role="presentation">
            <span>or continue with</span>
          </p>
          <button
            type="button"
            className={styles.oauthGoogle}
            disabled={busy}
            onClick={() => void onOAuth("google")}
          >
            Google
          </button>

        </div>
      ) : null}

      {message ? <p className={styles.message}>{message}</p> : null}
    </div>
  );
}

export default function LoginPage() {
  return (
    <AuthSplitShell>
      <Suspense fallback={<p className={styles.message}>Loading…</p>}><LoginForm /></Suspense>
    </AuthSplitShell>
  );
}
