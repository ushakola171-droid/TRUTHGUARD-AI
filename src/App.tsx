import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe, Menu, Mic, Plus, User } from 'lucide-react';
import {
  LANGUAGE_OPTIONS,
  type AppLanguage,
  type AuthResponse,
  type DashboardStats,
  type UserProfile,
  type VerificationReport,
} from '../shared/types.ts';
import { persistLanguage } from './i18n.ts';
import {
  deleteReportById,
  fetchDashboardStats,
  fetchReportById,
  logoutUser,
  setAuthToken,
  setUnauthorizedHandler,
  updateUserPrefs,
} from './lib/api.ts';
import { Sidebar, type NavRoute } from './components/Sidebar.tsx';
import { AuthView } from './components/AuthView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { TextAnalysisView } from './components/TextAnalysisView.tsx';
import { ImageAnalysisView } from './components/ImageAnalysisView.tsx';
import { VideoAnalysisView } from './components/VideoAnalysisView.tsx';
import { UrlAnalysisView } from './components/UrlAnalysisView.tsx';
import { VoiceAssistantView } from './components/VoiceAssistantView.tsx';
import { HistoryView } from './components/HistoryView.tsx';
import { ProfileView } from './components/ProfileView.tsx';
import { ReportView } from './components/ReportView.tsx';
import { ChatbotWidget } from './components/ChatbotWidget.tsx';

const ROUTE_LABEL_KEYS: Record<NavRoute, string> = {
  dashboard: 'nav.dashboard',
  text: 'nav.text',
  image: 'nav.image',
  video: 'nav.video',
  url: 'nav.url',
  voice: 'nav.voice',
  history: 'nav.history',
  profile: 'nav.profile',
  report: 'nav.report',
};

export default function App() {
  const { t, i18n } = useTranslation();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [language, setLanguage] = useState<AppLanguage>(
    () => (i18n.language === 'te' || i18n.language === 'hi' ? i18n.language : 'en')
  );

  const [route, setRoute] = useState<NavRoute>('dashboard');
  const [previousRoute, setPreviousRoute] = useState<Exclude<NavRoute, 'report'>>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);

  const [activeReport, setActiveReport] = useState<VerificationReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const handleClearSession = useCallback(() => {
    setAuthToken(null);
    setUser(null);
    setStats(null);
    setActiveReport(null);
    setChatOpen(false);
    setRoute('dashboard');
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(handleClearSession);
    return () => setUnauthorizedHandler(null);
  }, [handleClearSession]);

  const handleChangeLanguage = useCallback(
    (nextLang: AppLanguage) => {
      setLanguage(nextLang);
      persistLanguage(nextLang);
      void i18n.changeLanguage(nextLang);
      if (user) {
        setUser((prev) => (prev ? { ...prev, preferredLanguage: nextLang } : prev));
        void updateUserPrefs({ preferredLanguage: nextLang }).catch(() => {
          // ignore transient sync error
        });
      }
    },
    [i18n, user]
  );

  const handleAuthenticated = useCallback(
    (auth: AuthResponse) => {
      setAuthToken(auth.token);
      setUser(auth.user);
      const preferred = auth.user.preferredLanguage ?? 'en';
      setLanguage(preferred);
      persistLanguage(preferred);
      void i18n.changeLanguage(preferred);
      setRoute('dashboard');
    },
    [i18n]
  );

  const handleLogout = useCallback(async () => {
    await logoutUser();
    handleClearSession();
  }, [handleClearSession]);

  const loadStats = useCallback(async () => {
    if (!user) return;
    setStatsLoading(true);
    setStatsError(null);
    try {
      const data = await fetchDashboardStats();
      setStats(data);
    } catch (err) {
      setStatsError(err instanceof Error ? err.message : 'Unable to load dashboard metrics.');
    } finally {
      setStatsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void loadStats();
    }
  }, [user, loadStats]);

  const handleNavigate = useCallback((next: Exclude<NavRoute, 'report'>) => {
    setReportError(null);
    setRoute(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleReportCreated = useCallback(
    (report: VerificationReport) => {
      setPreviousRoute(route === 'report' ? 'dashboard' : route);
      setActiveReport(report);
      setReportError(null);
      setRoute('report');
      setHistoryRefreshKey((k) => k + 1);
      void loadStats();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [route, loadStats]
  );

  const handleOpenReport = useCallback(
    async (id: string) => {
      setPreviousRoute(route === 'report' ? 'history' : route);
      setReportLoading(true);
      setReportError(null);
      setRoute('report');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      try {
        const data = await fetchReportById(id);
        setActiveReport(data);
      } catch (err) {
        setActiveReport(null);
        setReportError(err instanceof Error ? err.message : 'Unable to load verification report.');
      } finally {
        setReportLoading(false);
      }
    },
    [route]
  );

  const handleDeleteActiveReport = useCallback(
    async (id: string) => {
      await deleteReportById(id);
      setActiveReport(null);
      setHistoryRefreshKey((k) => k + 1);
      void loadStats();
      setRoute(previousRoute);
    },
    [loadStats, previousRoute]
  );

  const handleHistoryChanged = useCallback(() => {
    setHistoryRefreshKey((k) => k + 1);
    void loadStats();
  }, [loadStats]);

  if (!user) {
    return (
      <AuthView
        currentLanguage={language}
        onChangeLanguage={handleChangeLanguage}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <div className="min-h-screen flex bg-[#f4f6fa] text-slate-900">
      <Sidebar
        activeRoute={route}
        totalAnalyses={stats?.totalAnalyses ?? 0}
        user={user}
        isOpenMobile={mobileMenuOpen}
        onNavigate={handleNavigate}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onLogout={() => void handleLogout()}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-navy-900 transition-colors"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 whitespace-nowrap shrink-0 hidden sm:inline">
                {t('brand')}
              </span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-navy-900 truncate">
                {t(ROUTE_LABEL_KEYS[route])}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <Globe className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
              <select
                value={language}
                onChange={(e) => handleChangeLanguage(e.target.value as AppLanguage)}
                aria-label="Select application language"
                className="bg-transparent text-xs font-medium text-slate-800 focus:outline-none cursor-pointer"
              >
                {LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.nativeLabel}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => handleNavigate('voice')}
              title={t('nav.voice')}
              aria-label={t('nav.voice')}
              className="hidden sm:inline-flex items-center justify-center p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors"
            >
              <Mic className="w-4 h-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => handleNavigate('profile')}
              title={user.name}
              aria-label={t('nav.profile')}
              className="inline-flex items-center justify-center p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors"
            >
              <User className="w-4 h-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => handleNavigate('text')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{t('nav.newCheck')}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8 max-w-[1440px] w-full mx-auto pb-24">
          {route === 'dashboard' && (
            <DashboardView
              stats={stats}
              loading={statsLoading}
              error={statsError}
              onNavigate={handleNavigate}
              onOpenReport={(id) => void handleOpenReport(id)}
              onRetry={() => void loadStats()}
            />
          )}

          {route === 'text' && (
            <TextAnalysisView language={language} onReportCreated={handleReportCreated} />
          )}

          {route === 'image' && (
            <ImageAnalysisView language={language} onReportCreated={handleReportCreated} />
          )}

          {route === 'video' && (
            <VideoAnalysisView language={language} onReportCreated={handleReportCreated} />
          )}

          {route === 'url' && (
            <UrlAnalysisView language={language} onReportCreated={handleReportCreated} />
          )}

          {route === 'voice' && (
            <VoiceAssistantView
              language={language}
              defaultVoice={user.ttsVoice}
              defaultSpeed={user.ttsSpeed}
              activeReport={activeReport}
              onChangeLanguage={handleChangeLanguage}
            />
          )}

          {route === 'history' && (
            <HistoryView
              refreshSignal={historyRefreshKey}
              onOpenReport={(id) => void handleOpenReport(id)}
              onHistoryChanged={handleHistoryChanged}
              onNavigate={handleNavigate}
            />
          )}

          {route === 'profile' && (
            <ProfileView
              user={user}
              onUserUpdated={setUser}
              onChangeLanguage={handleChangeLanguage}
              onLogout={() => void handleLogout()}
            />
          )}

          {route === 'report' &&
            (reportLoading ? (
              <div className="max-w-4xl mx-auto bg-white border border-slate-200 rounded-xl p-10 text-center">
                <p className="text-sm font-medium text-slate-700">Loading verification report…</p>
              </div>
            ) : reportError || !activeReport ? (
              <div className="max-w-3xl mx-auto bg-red-50 border border-red-200 rounded-xl p-6 text-center space-y-3">
                <p className="text-sm text-red-800">
                  {reportError || 'The requested verification report could not be found.'}
                </p>
                <button
                  type="button"
                  onClick={() => handleNavigate(previousRoute)}
                  className="px-4 py-2 rounded-lg bg-white border border-slate-200 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  {t('report.back')}
                </button>
              </div>
            ) : (
              <ReportView
                report={activeReport}
                language={language}
                defaultVoice={user.ttsVoice}
                defaultSpeed={user.ttsSpeed}
                onBack={() => handleNavigate(previousRoute)}
                onDelete={handleDeleteActiveReport}
                onAskAiAboutReport={() => setChatOpen(true)}
              />
            ))}
        </main>
      </div>

      <ChatbotWidget
        isOpen={chatOpen}
        language={language}
        defaultVoice={user.ttsVoice}
        defaultSpeed={user.ttsSpeed}
        activeReport={route === 'report' ? activeReport : null}
        onToggle={setChatOpen}
        onChangeLanguage={handleChangeLanguage}
      />
    </div>
  );
}
