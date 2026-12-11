import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2, Lock, Mail, ShieldCheck, X } from 'lucide-react';
import { apiFetch, setAuthToken } from '../../lib/api';
import { signInSuperAdminWithGoogle } from '../../lib/googleAuth';
import type { AuthUser } from '../../types/mis';

interface ReLoginModalProps {
  open: boolean;
  initialEmail: string;
  userRole: AuthUser['role'];
  onClose: () => void;
  onReAuthenticated: (user: AuthUser) => void;
}

/**
 * In-place Re-Authentication Modal.
 * Opens directly over the current page when a session expires so the user can
 * restore editing privileges WITHOUT navigating away or destroying unsaved/local state.
 */
export const ReLoginModal: React.FC<ReLoginModalProps> = ({
  open,
  initialEmail,
  userRole,
  onClose,
  onReAuthenticated,
}) => {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setEmail(initialEmail);
      setPassword('');
      setError(null);
    }
  }, [open, initialEmail]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading && !googleLoading) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, loading, googleLoading, onClose]);

  if (!open) return null;

  const busy = loading || googleLoading;

  async function handleEmailSubmit(e: React.FormEvent) {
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
      setPassword('');
      onReAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in. Please check your credentials.');
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleReLogin() {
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
      const res = await fetch('/api/auth/google-super-admin', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ idToken }),
      });
      const body = (await res.json().catch(() => null)) as {
        token?: string;
        user?: AuthUser;
        error?: string;
      } | null;
      if (!res.ok || !body?.token || !body?.user) {
        throw new Error(body?.error || `Google sign-in failed (HTTP ${res.status}).`);
      }
      setAuthToken(body.token);
      onReAuthenticated(body.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google re-authentication failed.');
    } finally {
      setGoogleLoading(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="relogin-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-2xl border border-emerald-200 bg-white shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 border-b border-emerald-100 bg-emerald-950 px-6 py-4 text-white">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 id="relogin-modal-title" className="text-base font-bold text-white">
                Re-login to Continue Editing
              </h2>
              <p className="text-xs text-emerald-200/85">
                Your data is safely preserved on this page.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close re-login modal"
            disabled={busy}
            onClick={onClose}
            className="rounded-lg p-1.5 text-emerald-200 hover:bg-emerald-900 hover:text-white transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700"
            >
              {error}
            </div>
          )}

          {userRole === 'SUPER_ADMIN' ? (
            <div className="space-y-3">
              <p className="text-xs text-slate-600 leading-relaxed">
                Your Super Admin session timed out. Sign in with Google again to unlock full editing without losing your current screen.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleGoogleReLogin()}
                className="flex w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-xs hover:bg-slate-50 hover:border-emerald-400 disabled:opacity-60 transition-colors cursor-pointer"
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
                <span>{googleLoading ? 'Re-authenticating...' : 'Sign in with Google'}</span>
              </button>
            </div>
          ) : (
            <form onSubmit={handleEmailSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="relogin-email"
                  className="block text-xs font-semibold text-emerald-950"
                >
                  Account Email
                </label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-2.5 h-4 w-4 text-emerald-600" />
                  <input
                    id="relogin-email"
                    type="email"
                    required
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-xl border border-emerald-200 bg-emerald-50/30 py-2 pl-10 pr-3.5 text-sm text-emerald-950 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="relogin-password"
                  className="block text-xs font-semibold text-emerald-950"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-2.5 h-4 w-4 text-emerald-600" />
                  <input
                    id="relogin-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoFocus
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full rounded-xl border border-emerald-200 bg-emerald-50/30 py-2 pl-10 pr-10 text-sm text-emerald-950 placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-3 top-2 p-1 text-emerald-700/70 hover:text-emerald-900 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Stay in Read-Only
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-emerald-800 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {loading ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Verifying...
                    </>
                  ) : (
                    'Sign In & Resume'
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
