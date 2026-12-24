import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2, LogOut, User } from 'lucide-react';
import {
  GEMINI_TTS_VOICES,
  LANGUAGE_OPTIONS,
  type AppLanguage,
  type GeminiTtsVoiceId,
  type UserProfile,
} from '../../shared/types.ts';
import { changePassword, updateUserPrefs } from '../lib/api.ts';

interface ProfileViewProps {
  user: UserProfile;
  onUserUpdated: (user: UserProfile) => void;
  onChangeLanguage: (lang: AppLanguage) => void;
  onLogout: () => void;
}

const SPEED_OPTIONS = [0.75, 0.9, 1.0, 1.15, 1.3, 1.5];

export function ProfileView({
  user,
  onUserUpdated,
  onChangeLanguage,
  onLogout,
}: ProfileViewProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(user.name);
  const [language, setLanguage] = useState<AppLanguage>(user.preferredLanguage);
  const [ttsVoice, setTtsVoice] = useState<GeminiTtsVoiceId>(user.ttsVoice);
  const [ttsSpeed, setTtsSpeed] = useState<number>(user.ttsSpeed);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsNotice, setPrefsNotice] = useState<string | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);
  const [pwdNotice, setPwdNotice] = useState<string | null>(null);
  const [pwdError, setPwdError] = useState<string | null>(null);

  async function handleSavePrefs(e: FormEvent) {
    e.preventDefault();
    setPrefsError(null);
    setPrefsNotice(null);
    setSavingPrefs(true);
    try {
      const res = await updateUserPrefs({
        name: name.trim() || user.name,
        preferredLanguage: language,
        ttsVoice,
        ttsSpeed,
      });
      onUserUpdated(res.user);
      onChangeLanguage(language);
      setPrefsNotice(t('profile.savedNotice'));
    } catch (err) {
      setPrefsError(err instanceof Error ? err.message : 'Unable to save preferences.');
    } finally {
      setSavingPrefs(false);
    }
  }

  async function handlePasswordChange(e: FormEvent) {
    e.preventDefault();
    setPwdError(null);
    setPwdNotice(null);
    if (newPassword.length < 8) {
      setPwdError(t('auth.errPasswordShort'));
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPwdError(t('auth.errPasswordMismatch'));
      return;
    }

    setSavingPwd(true);
    try {
      const res = await changePassword({ currentPassword, newPassword });
      setPwdNotice(res.message);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
    } catch (err) {
      setPwdError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setSavingPwd(false);
    }
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6 animate-tg-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-navy-900 tracking-tight">
            {t('profile.title')}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">{t('profile.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{t('profile.signOut')}</span>
        </button>
      </div>

      {/* Account info + preferences */}
      <form
        onSubmit={handleSavePrefs}
        className="bg-white border border-slate-200 rounded-2xl p-6 space-y-6"
      >
        <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
          <div className="w-11 h-11 rounded-full bg-navy-900 text-white flex items-center justify-center shrink-0">
            <User className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-navy-900 truncate">
              {user.name}
            </h2>
            <p className="text-xs text-slate-500 truncate">
              {user.email} · {user.isGuest ? t('nav.guest') : t('nav.member')}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="pref-name" className="block text-xs font-semibold text-navy-900 mb-1.5">
              {t('profile.fullName')}
            </label>
            <input
              id="pref-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-slate-50/40 px-3.5 py-2 text-sm text-slate-900 focus:bg-white focus:border-navy-700 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="pref-email" className="block text-xs font-semibold text-navy-900 mb-1.5">
              {t('profile.email')}
            </label>
            <input
              id="pref-email"
              type="email"
              value={user.email}
              disabled
              className="w-full rounded-lg border border-slate-200 bg-slate-100 px-3.5 py-2 text-sm text-slate-500"
            />
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 space-y-2">
          <h3 className="text-sm font-semibold text-navy-900">{t('profile.languageTitle')}</h3>
          <p className="text-xs text-slate-500">{t('profile.languageSub')}</p>
          <div className="flex flex-wrap gap-2 pt-1">
            {LANGUAGE_OPTIONS.map((opt) => (
              <button
                key={opt.code}
                type="button"
                onClick={() => {
                  setLanguage(opt.code);
                  onChangeLanguage(opt.code);
                }}
                className={`px-4 py-2 rounded-lg border text-xs font-semibold transition-colors ${
                  language === opt.code
                    ? 'border-navy-900 bg-navy-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {opt.nativeLabel} ({opt.label})
              </button>
            ))}
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 space-y-3">
          <h3 className="text-sm font-semibold text-navy-900">{t('profile.ttsTitle')}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="pref-voice" className="block text-xs font-semibold text-navy-900 mb-1.5">
                {t('profile.ttsVoiceLabel')}
              </label>
              <select
                id="pref-voice"
                value={ttsVoice}
                onChange={(e) => setTtsVoice(e.target.value as GeminiTtsVoiceId)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
              >
                {GEMINI_TTS_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pref-speed" className="block text-xs font-semibold text-navy-900 mb-1.5">
                {t('profile.ttsSpeedLabel')}
              </label>
              <select
                id="pref-speed"
                value={ttsSpeed}
                onChange={(e) => setTtsSpeed(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono text-slate-900 focus:border-navy-700 focus:outline-none tabular-nums"
              >
                {SPEED_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {s.toFixed(2).replace(/\.00$/, '')}x
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {prefsError && (
          <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
            <span>{prefsError}</span>
          </div>
        )}

        {prefsNotice && (
          <div role="status" className="flex items-start gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-800">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
            <span>{prefsNotice}</span>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingPrefs}
            className="px-5 py-2.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-400 text-white text-xs font-semibold transition-colors"
          >
            {savingPrefs ? '…' : t('profile.savePreferences')}
          </button>
        </div>
      </form>

      {/* Password change section */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        <h2 className="font-display text-base font-semibold text-navy-900">
          {t('profile.changePasswordTitle')}
        </h2>

        {user.isGuest ? (
          <p className="text-xs text-slate-600 leading-relaxed">{t('profile.guestPasswordNote')}</p>
        ) : (
          <form onSubmit={handlePasswordChange} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="pwd-current" className="block text-xs font-semibold text-navy-900 mb-1.5">
                  {t('profile.currentPassword')}
                </label>
                <input
                  id="pwd-current"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-navy-700 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="pwd-new" className="block text-xs font-semibold text-navy-900 mb-1.5">
                  {t('profile.newPassword')}
                </label>
                <input
                  id="pwd-new"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-navy-700 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="pwd-confirm" className="block text-xs font-semibold text-navy-900 mb-1.5">
                  {t('profile.confirmNewPassword')}
                </label>
                <input
                  id="pwd-confirm"
                  type="password"
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-navy-700 focus:outline-none"
                />
              </div>
            </div>

            {pwdError && (
              <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
                <span>{pwdError}</span>
              </div>
            )}

            {pwdNotice && (
              <div role="status" className="flex items-start gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-800">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
                <span>{pwdNotice}</span>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingPwd || !currentPassword || !newPassword}
                className="px-5 py-2.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-300 text-white text-xs font-semibold transition-colors"
              >
                {savingPwd ? '…' : t('profile.updatePassword')}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
