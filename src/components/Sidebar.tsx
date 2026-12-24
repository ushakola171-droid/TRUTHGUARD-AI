import { useTranslation } from 'react-i18next';
import {
  FileText,
  Film,
  Globe,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  LogOut,
  Mic,
  User,
  X,
} from 'lucide-react';
import type { UserProfile } from '../../shared/types.ts';
import { BrandLogoMark } from './VerdictElements.tsx';

export type NavRoute =
  | 'dashboard'
  | 'text'
  | 'image'
  | 'video'
  | 'url'
  | 'voice'
  | 'history'
  | 'profile'
  | 'report';

interface SidebarProps {
  activeRoute: NavRoute;
  totalAnalyses: number;
  user: UserProfile;
  isOpenMobile: boolean;
  onNavigate: (route: Exclude<NavRoute, 'report'>) => void;
  onCloseMobile: () => void;
  onLogout: () => void;
}

const NAV_ITEMS: Array<{
  id: Exclude<NavRoute, 'report'>;
  labelKey: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
  { id: 'text', labelKey: 'nav.text', icon: FileText },
  { id: 'image', labelKey: 'nav.image', icon: ImageIcon },
  { id: 'video', labelKey: 'nav.video', icon: Film },
  { id: 'url', labelKey: 'nav.url', icon: Globe },
  { id: 'voice', labelKey: 'nav.voice', icon: Mic },
  { id: 'history', labelKey: 'nav.history', icon: History },
  { id: 'profile', labelKey: 'nav.profile', icon: User },
];

export function Sidebar({
  activeRoute,
  totalAnalyses,
  user,
  isOpenMobile,
  onNavigate,
  onCloseMobile,
  onLogout,
}: SidebarProps) {
  const { t } = useTranslation();
  const effectiveActive = activeRoute === 'report' ? 'history' : activeRoute;

  const navContent = (
    <div className="flex flex-col h-full bg-navy-900 text-slate-100 w-62 select-none">
      <div className="h-16 px-5 flex items-center justify-between border-b border-white/10 shrink-0">
        <button
          type="button"
          onClick={() => {
            onNavigate('dashboard');
            onCloseMobile();
          }}
          className="flex items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded-md"
        >
          <BrandLogoMark className="w-7 h-7 shrink-0" />
          <span className="font-display text-[15px] font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            {t('brand')}
          </span>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Primary Navigation" className="flex-1 px-3 py-5 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = effectiveActive === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onNavigate(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                isActive
                  ? 'bg-white/12 text-white'
                  : 'text-slate-300 hover:bg-white/6 hover:text-white'
              }`}
            >
              <Icon
                className={`w-4.5 h-4.5 shrink-0 ${isActive ? 'text-blue-300' : 'text-slate-400'}`}
                aria-hidden="true"
              />
              <span>{t(item.labelKey)}</span>
            </button>
          );
        })}
      </nav>

      <div className="px-4 py-4 border-t border-white/10 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2 text-slate-400 px-1">
          <span>{t('nav.savedReports')}</span>
          <span className="font-mono text-slate-200 tabular-nums">{totalAnalyses}</span>
        </div>

        <div className="flex items-center justify-between gap-2 px-2 py-2 rounded-lg bg-white/6">
          <button
            type="button"
            onClick={() => {
              onNavigate('profile');
              onCloseMobile();
            }}
            className="min-w-0 text-left flex-1"
          >
            <p className="text-xs font-semibold text-white truncate">{user.name}</p>
            <p className="text-[11px] text-slate-400 truncate">
              {user.isGuest ? t('nav.guest') : user.email}
            </p>
          </button>
          <button
            type="button"
            onClick={onLogout}
            title={t('nav.logout')}
            aria-label={t('nav.logout')}
            className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors shrink-0"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 h-screen sticky top-0 border-r border-navy-950/20">
        {navContent}
      </aside>

      {isOpenMobile && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-navy-950/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 h-full shadow-2xl">{navContent}</aside>
        </div>
      )}
    </>
  );
}
