import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Mic,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  INPUT_TYPE_LABELS,
  VERDICT_META,
  type DashboardStats,
  type InputType,
  type Verdict,
} from '../../shared/types.ts';
import { formatShortDate } from '../lib/api.ts';
import { InputTypeMark, VerdictIcon, VerdictMark } from './VerdictElements.tsx';
import type { NavRoute } from './Sidebar.tsx';

interface DashboardViewProps {
  stats: DashboardStats | null;
  loading: boolean;
  error: string | null;
  onNavigate: (route: Exclude<NavRoute, 'report'>) => void;
  onOpenReport: (id: string) => void;
  onRetry: () => void;
}

const VERDICT_ORDER: Verdict[] = ['SUPPORTED', 'MISLEADING', 'FALSE', 'UNVERIFIED'];
const INPUT_ORDER: InputType[] = ['text', 'image', 'video', 'url'];

export function DashboardView({
  stats,
  loading,
  error,
  onNavigate,
  onOpenReport,
  onRetry,
}: DashboardViewProps) {
  const { t } = useTranslation();
  const total = stats?.totalAnalyses ?? 0;

  const pieData = stats
    ? VERDICT_ORDER.map((verdict) => ({
        name: t(`verdict.${verdict}`),
        verdict,
        value: stats.byVerdict[verdict],
        color: VERDICT_META[verdict].chartColor,
      })).filter((entry) => entry.value > 0)
    : [];

  return (
    <div className="space-y-6 animate-tg-in">
      {/* Executive navy hero banner with generated architectural prism image */}
      <section className="relative overflow-hidden rounded-2xl bg-navy-900 border border-navy-800">
        <img
          src="/src/assets/images/dashboard_navy_header_1798011977375.jpg"
          alt="Geometric glass planes reflecting daylight on deep navy steel"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-85"
        />
        <div
          className="absolute inset-0 bg-gradient-to-r from-navy-950/95 via-navy-900/85 to-navy-900/35"
          aria-hidden="true"
        />
        <div className="relative z-10 px-6 py-7 sm:px-8 sm:py-9 flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="max-w-xl">
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight text-balance">
              {t('dashboard.heroTitle')}
            </h1>
            <p className="mt-2.5 text-sm sm:text-[15px] text-slate-200 leading-relaxed">
              {t('dashboard.heroSubtitle')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('text')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white text-navy-900 hover:bg-slate-100 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <FileText className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('dashboard.analyzeText')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('image')}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-white/12 text-white hover:bg-white/20 border border-white/15 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('dashboard.image')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('video')}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-white/12 text-white hover:bg-white/20 border border-white/15 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Film className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('dashboard.video')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('url')}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-white/12 text-white hover:bg-white/20 border border-white/15 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Globe className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('dashboard.newsUrl')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('voice')}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-blue-600/80 text-white hover:bg-blue-600 border border-blue-400/30 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Mic className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('dashboard.voiceAssistant')}</span>
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-5 py-4 flex items-center justify-between gap-4">
          <p className="text-sm text-red-800">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="text-xs font-semibold text-red-700 hover:text-red-900 whitespace-nowrap shrink-0 underline underline-offset-2"
          >
            Retry
          </button>
        </div>
      )}

      {/* 5-column KPI summary row */}
      <section aria-label="Verification metrics" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 col-span-2 sm:col-span-1">
          <p className="text-xs font-medium text-slate-500">{t('dashboard.totalAnalyses')}</p>
          <p className="mt-2 font-display text-3xl font-bold text-navy-900 tabular-nums">
            {loading ? '—' : total}
          </p>
          <p className="mt-1 text-xs text-slate-500">{t('dashboard.savedInHistory')}</p>
        </div>

        {VERDICT_ORDER.map((verdict) => {
          const meta = VERDICT_META[verdict];
          const count = stats?.byVerdict[verdict] ?? 0;
          const share = total > 0 ? Math.round((count / total) * 100) : 0;
          return (
            <div key={verdict} className="bg-white border border-slate-200 rounded-xl p-5">
              <div className={`inline-flex items-center gap-1.5 text-xs font-medium ${meta.textClass}`}>
                <VerdictIcon verdict={verdict} className="w-3.5 h-3.5" />
                <span>{t(`verdict.${verdict}`)}</span>
              </div>
              <p className="mt-2 font-display text-3xl font-bold text-navy-900 tabular-nums">
                {loading ? '—' : count}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {total > 0 ? t('dashboard.ofTotal', { pct: share }) : t('dashboard.noDataYet')}
              </p>
            </div>
          );
        })}
      </section>

      {/* Analytics charts row */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-5">
            <div>
              <h2 className="font-display text-base font-semibold text-navy-900">
                {t('dashboard.activityTitle')}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {t('dashboard.activitySubtitle')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
              {VERDICT_ORDER.map((verdict) => (
                <span key={verdict} className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: VERDICT_META[verdict].chartColor }}
                    aria-hidden="true"
                  />
                  <span>{t(`verdict.${verdict}`)}</span>
                </span>
              ))}
            </div>
          </div>

          <div className="h-64 w-full mt-auto">
            {total === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center border border-dashed border-slate-200 rounded-lg px-4">
                <BarChart3 className="w-8 h-8 text-slate-300 mb-2" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-700">{t('dashboard.noTrends')}</p>
                <p className="text-xs text-slate-500 mt-1 max-w-sm">
                  {t('dashboard.noTrendsBody')}
                </p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={stats?.dailyActivity ?? []}
                  margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0b1628',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#f8fafc',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: '#e2e8f0' }}
                    labelStyle={{ color: '#94a3b8', marginBottom: '4px' }}
                  />
                  <Bar dataKey="SUPPORTED" name={t('verdict.SUPPORTED')} stackId="a" fill="#16a34a" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="MISLEADING" name={t('verdict.MISLEADING')} stackId="a" fill="#d97706" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="FALSE" name={t('verdict.FALSE')} stackId="a" fill="#dc2626" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="UNVERIFIED" name={t('verdict.UNVERIFIED')} stackId="a" fill="#64748b" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-6 flex flex-col">
          <h2 className="font-display text-base font-semibold text-navy-900">
            Distribution by verdict
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Breakdown of recorded classifications and input types
          </p>

          <div className="h-44 w-full">
            {total === 0 ? (
              <div className="h-full flex items-center justify-center border border-dashed border-slate-200 rounded-lg text-xs text-slate-500">
                Awaiting first report
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pieData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={48}
                    outerRadius={72}
                    paddingAngle={2}
                    stroke="#ffffff"
                    strokeWidth={2}
                  >
                    {pieData.map((entry) => (
                      <Cell key={entry.verdict} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0b1628',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#f8fafc',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: '#e2e8f0' }}
                  />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="mt-auto pt-4 border-t border-slate-100 space-y-2.5">
            {INPUT_ORDER.map((type) => {
              const count = stats?.byInputType[type] ?? 0;
              const pct = total > 0 ? (count / total) * 100 : 0;
              return (
                <div key={type} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-600 font-medium">{INPUT_TYPE_LABELS[type]}</span>
                    <span className="font-mono text-slate-900 tabular-nums">{count}</span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-navy-700 rounded-full transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Recent Verification Activity table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-navy-900">
              Recent verification activity
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Latest completed analyses stored in your SQLite database
            </p>
          </div>
          {total > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-navy-700 hover:text-navy-900 whitespace-nowrap shrink-0"
            >
              <span>View all history</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {loading ? (
          <div className="divide-y divide-slate-100">
            {[0, 1, 2].map((i) => (
              <div key={i} className="px-6 py-4 flex items-center justify-between gap-4">
                <div className="h-4 w-64 bg-slate-100 rounded animate-pulse" />
                <div className="h-4 w-24 bg-slate-100 rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : !stats || stats.recentActivity.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-800">No verification reports yet</p>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Start by analyzing a claim, image, video clip, or news URL. Every verified report is automatically saved here for later inspection.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('text')}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <span>Run First Text Analysis</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/60 text-xs font-medium text-slate-500">
                  <th className="py-3 px-6 font-medium">Report</th>
                  <th className="py-3 px-4 font-medium">Input</th>
                  <th className="py-3 px-4 font-medium">Verdict</th>
                  <th className="py-3 px-4 font-medium text-right">Confidence</th>
                  <th className="py-3 px-4 font-medium text-right">Sources</th>
                  <th className="py-3 px-6 font-medium text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stats.recentActivity.map((item) => (
                  <tr
                    key={item.id}
                    onClick={() => onOpenReport(item.id)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="py-3.5 px-6 max-w-md">
                      <p className="text-sm font-medium text-slate-900 truncate">{item.title}</p>
                      <p className="text-xs text-slate-500 truncate mt-0.5">{item.inputSummary}</p>
                      {item.searchProviders && item.searchProviders.length > 0 ? (
                        <p className="mt-1 inline-flex items-center gap-1 text-[10px] font-mono font-semibold text-navy-700 uppercase tracking-wide">
                          <span>{t('report.freeSearchBadge')}</span>
                          <span aria-hidden="true">·</span>
                          <span>{item.searchProviders.join(', ')}</span>
                        </p>
                      ) : (
                        item.groundingUsed === false && (
                          <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                            <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                            <span>{t('report.liveSearchUnavailableBadge')}</span>
                          </p>
                        )
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <InputTypeMark type={item.inputType} />
                    </td>
                    <td className="py-3.5 px-4">
                      <VerdictMark verdict={item.verdict} />
                    </td>
                    <td className="py-3.5 px-4 text-right text-xs font-mono text-slate-700 tabular-nums">
                      {item.confidence}%
                    </td>
                    <td className="py-3.5 px-4 text-right text-xs font-mono text-slate-700 tabular-nums">
                      {item.sourceCount}
                    </td>
                    <td className="py-3.5 px-6 text-right text-xs font-mono text-slate-500 whitespace-nowrap tabular-nums">
                      {formatShortDate(item.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
