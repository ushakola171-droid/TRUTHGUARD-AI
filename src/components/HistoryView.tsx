import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ArrowRight, Search, Trash2 } from 'lucide-react';
import type { InputType, ReportListItem, Verdict } from '../../shared/types.ts';
import { clearAllHistory, deleteReportById, fetchReports, formatDateTime } from '../lib/api.ts';
import { InputTypeMark, VerdictMark } from './VerdictElements.tsx';
import type { NavRoute } from './Sidebar.tsx';

interface HistoryViewProps {
  refreshSignal: number;
  onOpenReport: (id: string) => void;
  onHistoryChanged: () => void;
  onNavigate: (route: Exclude<NavRoute, 'report'>) => void;
}

const TYPE_FILTERS: Array<{ id: InputType | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'text', label: 'Text' },
  { id: 'image', label: 'Image' },
  { id: 'video', label: 'Video' },
  { id: 'url', label: 'URL' },
];

const VERDICT_FILTERS: Array<{ id: Verdict | 'all'; label: string }> = [
  { id: 'all', label: 'All verdicts' },
  { id: 'SUPPORTED', label: 'Supported' },
  { id: 'MISLEADING', label: 'Misleading' },
  { id: 'FALSE', label: 'False' },
  { id: 'UNVERIFIED', label: 'Unverified' },
];

export function HistoryView({
  refreshSignal,
  onOpenReport,
  onHistoryChanged,
  onNavigate,
}: HistoryViewProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ReportListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [typeFilter, setTypeFilter] = useState<InputType | 'all'>('all');
  const [verdictFilter, setVerdictFilter] = useState<Verdict | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const handle = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchReports({
          type: typeFilter,
          verdict: verdictFilter,
          q: searchQuery,
          limit: 100,
        });
        if (!cancelled) {
          setItems(res.items);
          setTotal(res.total);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load verification history.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [typeFilter, verdictFilter, searchQuery, refreshSignal]);

  async function handleDeleteSingle(id: string) {
    try {
      await deleteReportById(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
      setTotal((prev) => Math.max(0, prev - 1));
      setPendingDeleteId(null);
      onHistoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete the report.');
    }
  }

  async function handleClearAll() {
    setClearing(true);
    try {
      await clearAllHistory();
      setItems([]);
      setTotal(0);
      setConfirmClearAll(false);
      onHistoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear verification history.');
    } finally {
      setClearing(false);
    }
  }

  const hasFilters = typeFilter !== 'all' || verdictFilter !== 'all' || searchQuery.trim().length > 0;

  return (
    <div className="space-y-6 animate-tg-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-navy-900 tracking-tight">
            {t('history.title')}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            {t('history.subtitle')}
          </p>
        </div>

        {total > 0 && !confirmClearAll && (
          <button
            type="button"
            onClick={() => setConfirmClearAll(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-700 transition-colors whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t('history.clearHistory')}</span>
          </button>
        )}

        {confirmClearAll && (
          <div className="inline-flex items-center gap-2 pl-3.5 pr-2 py-1.5 rounded-lg border border-red-200 bg-red-50">
            <span className="text-xs font-medium text-red-800 whitespace-nowrap">
              Delete all saved reports?
            </span>
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearAll()}
              className="px-2.5 py-1 rounded bg-red-700 hover:bg-red-800 text-white text-xs font-semibold disabled:opacity-60 whitespace-nowrap"
            >
              {clearing ? 'Clearing…' : 'Delete all'}
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => setConfirmClearAll(false)}
              className="px-2 py-1 rounded text-xs font-medium text-slate-700 hover:bg-white whitespace-nowrap"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {/* Filters toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {TYPE_FILTERS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTypeFilter(opt.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  typeFilter === opt.id
                    ? 'bg-white text-navy-900 shadow-xs'
                    : 'text-slate-600 hover:text-navy-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <select
            value={verdictFilter}
            onChange={(e) => setVerdictFilter(e.target.value as Verdict | 'all')}
            aria-label="Filter by verdict"
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-navy-700 focus:outline-none"
          >
            {VERDICT_FILTERS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.id === 'all' ? t('history.allVerdicts') : t(`verdict.${opt.id}`)}
              </option>
            ))}
          </select>
        </div>

        <div className="relative w-full lg:w-72">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('history.searchPlaceholder')}
            aria-label={t('history.searchPlaceholder')}
            className="w-full rounded-lg border border-slate-200 bg-slate-50/50 pl-9 pr-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-navy-700 focus:outline-none"
          />
        </div>
      </div>

      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 rounded-xl px-5 py-3.5 text-sm text-red-800">
          {error}
        </div>
      )}

      {/* History list */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="px-6 py-4 flex items-center justify-between gap-4">
                <div className="h-4 w-72 bg-slate-100 rounded animate-pulse" />
                <div className="h-4 w-28 bg-slate-100 rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-slate-800">
              {hasFilters ? 'No matching reports found' : 'Your verification history is empty'}
            </p>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              {hasFilters
                ? 'Try clearing your search query or adjusting the input/verdict filters.'
                : 'Completed text, image, video, and URL verifications are automatically saved here.'}
            </p>
            {hasFilters ? (
              <button
                type="button"
                onClick={() => {
                  setTypeFilter('all');
                  setVerdictFilter('all');
                  setSearchQuery('');
                }}
                className="mt-4 px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
              >
                Reset filters
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('text')}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold"
              >
                <span>Analyze First Claim</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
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
                  <th className="py-3 px-4 font-medium text-right">Date</th>
                  <th className="py-3 px-6 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                    <td
                      onClick={() => onOpenReport(item.id)}
                      className="py-3.5 px-6 max-w-md cursor-pointer"
                    >
                      <p className="text-sm font-medium text-slate-900 hover:text-navy-700 truncate">
                        {item.title}
                      </p>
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
                    <td className="py-3.5 px-4 text-right text-xs font-mono text-slate-500 whitespace-nowrap tabular-nums">
                      {formatDateTime(item.createdAt)}
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap">
                      {pendingDeleteId === item.id ? (
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleDeleteSingle(item.id)}
                            className="text-xs font-semibold text-red-700 hover:text-red-900"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDeleteId(null)}
                            className="text-xs font-medium text-slate-500 hover:text-slate-800"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => onOpenReport(item.id)}
                            className="text-xs font-semibold text-navy-700 hover:text-navy-900"
                          >
                            Open
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete report ${item.title}`}
                            onClick={() => setPendingDeleteId(item.id)}
                            className="p-1.5 rounded-md text-slate-400 hover:text-red-700 hover:bg-red-50 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
