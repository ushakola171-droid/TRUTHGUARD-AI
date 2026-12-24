import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2, Eye, EyeOff, Globe, ShieldCheck } from 'lucide-react';
import { LANGUAGE_OPTIONS, type AppLanguage, type AuthResponse } from '../../shared/types.ts';
import { loginUser, registerUser, requestPasswordReset, startGuestSession } from '../lib/api.ts';
import { BrandLogoMark } from './VerdictElements.tsx';

interface AuthViewProps {
  currentLanguage: AppLanguage;
  onChangeLanguage: (lang: AppLanguage) => void;
  onAuthenticated: (response: AuthResponse) => void;
}

type AuthMode = 'login' | 'signup' | 'forgot';

export function AuthView({
  currentLanguage,
  onChangeLanguage,
  onAuthenticated,
}: AuthViewProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<AuthMode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [guestLoading, setGuestLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function switchMode(next: AuthMode) {
    setMode(next);
    setError(null);
    setNotice(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const trimmedEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError(t('auth.errEmailInvalid'));
      return;
    }

    if (mode === 'forgot') {
      setLoading(true);
      try {
        const res = await requestPasswordReset(trimmedEmail);
        setNotice(res.message);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to submit reset request.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === 'signup') {
      if (name.trim().length < 2) {
        setError(t('auth.errNameShort'));
        return;
      }
      if (password.length < 8) {
        setError(t('auth.errPasswordShort'));
        return;
      }
      if (password !== confirmPassword) {
        setError(t('auth.errPasswordMismatch'));
        return;
      }
      setLoading(true);
      try {
        const res = await registerUser({
          name: name.trim(),
          email: trimmedEmail,
          password,
          confirmPassword,
          preferredLanguage: currentLanguage,
        });
        onAuthenticated(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Registration failed.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!password) {
      setError(t('auth.errPasswordShort'));
      return;
    }

    setLoading(true);
    try {
      const res = await loginUser({ email: trimmedEmail, password });
      onAuthenticated(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password.');
    } finally {
      setLoading(false);
    }
  }

  async function handleGuest() {
    setError(null);
    setNotice(null);
    setGuestLoading(true);
    try {
      const res = await startGuestSession(currentLanguage);
      onAuthenticated(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start guest session.');
    } finally {
      setGuestLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#f4f6fa] grid grid-cols-1 lg:grid-cols-12">
      {/* Dark navy editorial brand panel */}
      <div className="relative lg:col-span-5 xl:col-span-6 bg-navy-900 text-white overflow-hidden flex flex-col justify-between p-8 sm:p-12">
        <img
          src="/src/assets/images/dashboard_navy_header_1798011977375.jpg"
          alt="Deep navy architectural glass planes"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-65"
        />
        <div
          className="absolute inset-0 bg-gradient-to-br from-navy-950/95 via-navy-900/88 to-navy-900/50"
          aria-hidden="true"
        />

        <div className="relative z-10 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <BrandLogoMark className="w-8 h-8 shrink-0" />
            <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap">
              {t('brand')}
            </span>
          </div>

          <div className="flex items-center gap-1.5 bg-white/10 border border-white/15 rounded-lg px-2.5 py-1.5">
            <Globe className="w-3.5 h-3.5 text-slate-300 shrink-0" aria-hidden="true" />
            <select
              value={currentLanguage}
              onChange={(e) => onChangeLanguage(e.target.value as AppLanguage)}
              aria-label="Select language"
              className="bg-transparent text-xs font-medium text-white focus:outline-none cursor-pointer"
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code} className="text-slate-900">
                  {opt.nativeLabel}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="relative z-10 max-w-lg my-12 lg:my-0">
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white text-balance leading-tight">
            {t('auth.tagline')}
          </h1>
          <ul className="mt-8 space-y-4 text-sm text-slate-200">
            <li className="flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-blue-300 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{t('auth.feature1')}</span>
            </li>
            <li className="flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-blue-300 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{t('auth.feature2')}</span>
            </li>
            <li className="flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-blue-300 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{t('auth.feature3')}</span>
            </li>
          </ul>
        </div>

        <p className="relative z-10 text-xs text-slate-400">
          © {new Date().getFullYear()} TRUTHGUARD AI
        </p>
      </div>

      {/* Crisp white authentication form panel */}
      <div className="lg:col-span-7 xl:col-span-6 flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-7 sm:p-8 shadow-sm">
          {mode !== 'forgot' && (
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg mb-6">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`py-2 text-xs font-semibold rounded-md transition-colors ${
                  mode === 'login'
                    ? 'bg-white text-navy-900 shadow-xs'
                    : 'text-slate-600 hover:text-navy-900'
                }`}
              >
                {t('auth.tabSignIn')}
              </button>
              <button
                type="button"
                onClick={() => switchMode('signup')}
                className={`py-2 text-xs font-semibold rounded-md transition-colors ${
                  mode === 'signup'
                    ? 'bg-white text-navy-900 shadow-xs'
                    : 'text-slate-600 hover:text-navy-900'
                }`}
              >
                {t('auth.tabSignUp')}
              </button>
            </div>
          )}

          <div className="mb-6">
            <h2 className="font-display text-xl font-bold text-navy-900">
              {mode === 'login'
                ? t('auth.signInTitle')
                : mode === 'signup'
                  ? t('auth.signUpTitle')
                  : t('auth.forgotTitle')}
            </h2>
            <p className="mt-1 text-xs text-slate-500 leading-relaxed">
              {mode === 'login'
                ? t('auth.signInSubtitle')
                : mode === 'signup'
                  ? t('auth.signUpSubtitle')
                  : t('auth.forgotSubtitle')}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-semibold text-navy-900 mb-1.5">
                  {t('auth.nameLabel')}
                </label>
                <input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('auth.namePlaceholder')}
                  className="w-full rounded-lg border border-slate-300 bg-slate-50/40 px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-semibold text-navy-900 mb-1.5">
                {t('auth.emailLabel')}
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('auth.emailPlaceholder')}
                className="w-full rounded-lg border border-slate-300 bg-slate-50/40 px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15"
              />
            </div>

            {mode !== 'forgot' && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="auth-password" className="block text-xs font-semibold text-navy-900">
                    {t('auth.passwordLabel')}
                  </label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="text-xs font-medium text-navy-700 hover:underline"
                    >
                      {t('auth.forgotLink')}
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('auth.passwordPlaceholder')}
                    className="w-full rounded-lg border border-slate-300 bg-slate-50/40 pl-3.5 pr-10 py-2.5 text-sm text-slate-900 focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-navy-900"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
            )}

            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-confirm" className="block text-xs font-semibold text-navy-900 mb-1.5">
                  {t('auth.confirmPasswordLabel')}
                </label>
                <input
                  id="auth-confirm"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t('auth.confirmPasswordPlaceholder')}
                  className="w-full rounded-lg border border-slate-300 bg-slate-50/40 px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15"
                />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {notice && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-800"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
                <span>{notice}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={loading || guestLoading}
              className="w-full py-2.5 px-4 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-400 text-white text-sm font-semibold transition-colors"
            >
              {loading
                ? '…'
                : mode === 'login'
                  ? t('auth.submitSignIn')
                  : mode === 'signup'
                    ? t('auth.submitSignUp')
                    : t('auth.submitForgot')}
            </button>
          </form>

          {mode === 'forgot' ? (
            <button
              type="button"
              onClick={() => switchMode('login')}
              className="mt-4 w-full text-center text-xs font-medium text-navy-700 hover:underline"
            >
              {t('auth.backToSignIn')}
            </button>
          ) : (
            <>
              <div className="my-5 flex items-center gap-3">
                <div className="flex-1 h-px bg-slate-200" />
                <span className="text-xs text-slate-400">{t('auth.orDivider')}</span>
                <div className="flex-1 h-px bg-slate-200" />
              </div>

              <button
                type="button"
                disabled={loading || guestLoading}
                onClick={() => void handleGuest()}
                className="w-full py-2.5 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold transition-colors"
              >
                {guestLoading ? '…' : t('auth.continueGuest')}
              </button>
              <p className="mt-2.5 text-center text-[11px] text-slate-500">
                {t('auth.guestNote')}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
