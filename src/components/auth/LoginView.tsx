import React, { useState } from 'react';
import {
  Eye,
  EyeOff,
  Lock,
  Mail,
  ShieldCheck,
  Loader2,
  Leaf,
  MapPin,
  BarChart3,
  WifiOff,
  KeyRound,
  Languages,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../../lib/api';
import { signInSuperAdminWithGoogle } from '../../lib/googleAuth';
import { useI18n, type AppLang } from '../../lib/i18n';
import type { AuthUser } from '../../types/mis';

export const LoginView: React.FC<{
  onAuthenticated: (user: AuthUser) => void;
  sessionNotice?: string | null;
}> = ({ onAuthenticated, sessionNotice }) => {
  const { lang, setLang, t, languages } = useI18n();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
        }),
      });
      setAuthToken(data.token);
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setLoading(false);
    }
  }

  async function handleSuperAdminGoogleSignIn() {
    setError(null);
    setGoogleLoading(true);
    try {
      const { accessToken, idToken } = await signInSuperAdminWithGoogle();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
      }

      let res: Response | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        res = await fetch('/api/auth/google-super-admin', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ idToken }),
        });
        if (res.status !== 502 && res.status !== 503 && res.status !== 504) {
          break;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
      }

      if (!res) {
        throw new Error('Unable to reach the authentication server. Please retry.');
      }

      const contentType = res.headers.get('content-type') || '';
      const body = contentType.includes('application/json')
        ? ((await res.json().catch(() => null)) as
            | { token?: string; user?: AuthUser; error?: string }
            | null)
        : null;

      if (!res.ok || !body?.token || !body?.user) {
        if (body?.error) {
          throw new Error(body.error);
        }
        if (res.status === 502 || res.status === 503 || res.status === 504) {
          throw new Error('The server is waking up or temporarily busy. Please click Sign in again.');
        }
        if (contentType.includes('text/html') || res.status === 404 || res.status === 405) {
          throw new Error(
            'Backend API server is not reachable on this URL. Please re-publish the app so the Node.js server is active.'
          );
        }
        throw new Error(`Google Super Admin sign-in failed (HTTP ${res.status}). Please retry.`);
      }

      setAuthToken(body.token);
      onAuthenticated(body.user);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Sign-In was cancelled or failed';
      if (msg.includes('popup-closed-by-user')) {
        setError('Google Sign-In popup was closed before completing authentication.');
      } else if (msg.includes('auth/unauthorized-domain')) {
        setError(
          'This domain is not yet added to Firebase Authorized Domains. Add this domain in Firebase Console → Authentication → Settings → Authorized domains.'
        );
      } else {
        setError(msg);
      }
    } finally {
      setGoogleLoading(false);
    }
  }

  const busy = loading || googleLoading;

  return (
    <div className="min-h-screen bg-[#f2f9f5] flex items-center justify-center p-4 md:p-8">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 overflow-hidden rounded-3xl border border-emerald-100 bg-white shadow-xl shadow-emerald-950/10">
        {/* Left Dark-Green Brand & Governance Panel */}
        <div className="lg:col-span-5 flex flex-col justify-between bg-emerald-950 text-emerald-50 p-7 md:p-9">
          <div className="space-y-6">
            <div className="flex items-center gap-3.5">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-500/20 ring-1 ring-emerald-400/40 text-emerald-300">
                <Leaf className="h-6 w-6" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-white">{t('app.name')}</h1>
                <p className="text-xs font-medium text-emerald-300">
                  {t('app.tagline')}
                </p>
              </div>
            </div>

            <div className="space-y-2.5">
              <h2 className="text-2xl font-bold leading-snug text-white">
                Verified grassroots impact, from village field entry to donor reporting.
              </h2>
              <p className="text-sm leading-relaxed text-emerald-100/80">
                Built for multi-tenant NGO governance with strict village-level isolation, offline-first field collection, financial audit controls, and AI-powered MEAL analytics.
              </p>
            </div>

            <div className="space-y-3 pt-2">
              {[
                {
                  icon: MapPin,
                  title: 'Strict Village & Project Isolation',
                  desc: 'Field staff access only explicitly assigned projects and villages.',
                },
                {
                  icon: WifiOff,
                  title: 'Offline-First Mobile Field Sync',
                  desc: 'Capture records without connectivity with automatic IndexedDB sync.',
                },
                {
                  icon: BarChart3,
                  title: 'Executive AI MEAL Reporting',
                  desc: 'Generate structured tables, graphs, and insights from live MIS data.',
                },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.title}
                    className="flex items-start gap-3 rounded-2xl bg-emerald-900/50 border border-emerald-800/70 p-3.5"
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-800/80 text-emerald-300">
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white">{item.title}</div>
                      <div className="mt-0.5 text-xs text-emerald-200/75 leading-relaxed">
                        {item.desc}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="mt-8 flex items-center gap-2 border-t border-emerald-800/80 pt-5 text-xs text-emerald-300/90">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>Role-Based Access Control · Encrypted Session Security</span>
          </div>
        </div>

        {/* Right Production Sign-In Panel */}
        <div className="lg:col-span-7 flex flex-col justify-center bg-white p-7 md:p-11">
          <div className="mx-auto w-full max-w-md space-y-6">
            <div className="flex items-center justify-end">
              <label className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-1.5">
                <Languages className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
                <span className="sr-only">{t('common.language')}</span>
                <select
                  aria-label={t('common.language')}
                  value={lang}
                  onChange={(e) => setLang(e.target.value as AppLang)}
                  className="bg-transparent text-xs font-semibold text-emerald-950 focus:outline-none cursor-pointer"
                >
                  {languages.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.nativeName} ({opt.name})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-700">
                <KeyRound className="h-3.5 w-3.5" />
                {t('login.eyebrow')}
              </div>
              <h2 className="text-2xl font-bold tracking-tight text-emerald-950">
                {t('login.title')}
              </h2>
              <p className="text-sm text-slate-600">
                {t('login.subtitle')}
              </p>
            </div>

            {sessionNotice && !error && (
              <div
                role="status"
                className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
              >
                {sessionNotice}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="login-email"
                  className="block text-sm font-medium text-emerald-950"
                >
                  {t('login.emailLabel')}
                </label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-3 h-4 w-4 text-emerald-600" />
                  <input
                    id="login-email"
                    type="email"
                    required
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@organization.org"
                    className="w-full rounded-xl border border-emerald-200 bg-emerald-50/30 py-2.5 pl-10 pr-3.5 text-sm text-emerald-950 placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="login-password"
                  className="block text-sm font-medium text-emerald-950"
                >
                  {t('login.passwordLabel')}
                </label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-3 h-4 w-4 text-emerald-600" />
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full rounded-xl border border-emerald-200 bg-emerald-50/30 py-2.5 pl-10 pr-10 text-sm text-emerald-950 placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-3 top-2.5 p-1 text-emerald-700/70 hover:text-emerald-900"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-3 text-sm font-semibold text-white shadow-sm shadow-emerald-900/15 hover:bg-emerald-800 disabled:opacity-60 transition-colors min-h-[46px]"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('login.authenticating')}
                  </>
                ) : (
                  t('login.submitBtn')
                )}
              </button>
            </form>

            {/* Super Admin Google Sign-In Section */}
            <div className="relative py-1">
              <div className="absolute inset-0 flex items-center" aria-hidden="true">
                <div className="w-full border-t border-emerald-100" />
              </div>
              <div className="relative flex justify-center">
                <span className="bg-white px-3 text-xs font-semibold uppercase tracking-wider text-emerald-700/80">
                  {t('login.superAdminLabel')}
                </span>
              </div>
            </div>

            <div className="rounded-2xl border border-emerald-100 bg-emerald-50/50 p-4 space-y-3">
              <p className="text-xs text-emerald-900/80 leading-relaxed">
                Super Administrators authenticate exclusively through verified Google Sign-In to manage NGO tenants and provision NGO Admin credentials.
              </p>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSuperAdminGoogleSignIn()}
                className="flex w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-xs hover:bg-slate-50 hover:border-emerald-400 disabled:opacity-60 transition-colors min-h-[46px]"
              >
                {googleLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-700" />
                ) : (
                  <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                    />
                    <path
                      fill="#34A853"
                      d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                    />
                  </svg>
                )}
                <span>
                  {googleLoading
                    ? t('login.authenticating')
                    : t('login.googleBtn')}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
