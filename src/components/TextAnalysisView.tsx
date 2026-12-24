import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Search } from 'lucide-react';
import type { AppLanguage, VerificationReport } from '../../shared/types.ts';
import { verifyTextClaim } from '../lib/api.ts';
import { SourceUrlsInput } from './SourceUrlsInput.tsx';
import { VerificationProgress } from './VerdictElements.tsx';

interface TextAnalysisViewProps {
  language: AppLanguage;
  onReportCreated: (report: VerificationReport) => void;
}

const SAMPLE_CLAIMS = [
  {
    label: 'Science claim',
    text: 'The Great Wall of China is the only man-made structure visible from the Moon with the naked eye.',
  },
  {
    label: 'Health claim',
    text: 'Drinking hot lemon water every morning completely cures viral infections within 24 hours by alkalizing the bloodstream.',
  },
  {
    label: 'Space history',
    text: 'The James Webb Space Telescope was launched on December 25, 2021, aboard an Ariane 5 rocket from French Guiana.',
  },
];

export function TextAnalysisView({ language, onReportCreated }: TextAnalysisViewProps) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [sourceUrls, setSourceUrls] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = text.trim();
    if (trimmed.length < 10) {
      setError('Please enter at least 10 characters of text or a specific claim to verify.');
      return;
    }

    setLoading(true);
    try {
      const report = await verifyTextClaim(trimmed, language, sourceUrls);
      onReportCreated(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete text verification.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-tg-in">
      <div>
        <h1 className="font-display text-2xl font-bold text-navy-900 tracking-tight">
          {t('textModule.title')}
        </h1>
        <p className="mt-1.5 text-sm text-slate-600 max-w-2xl leading-relaxed">
          {t('textModule.subtitle')}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <div>
          <div className="flex items-baseline justify-between gap-4 mb-2">
            <label htmlFor="text-claim-input" className="text-sm font-semibold text-navy-900">
              Statement or article excerpt
            </label>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {wordCount} words · {text.length} / 12,000 chars
            </span>
          </div>
          <textarea
            id="text-claim-input"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError(null);
            }}
            maxLength={12000}
            rows={7}
            disabled={loading}
            placeholder="Paste a claim, news excerpt, or viral message to extract factual claims and verify them against reliable sources..."
            className="w-full rounded-xl border border-slate-300 bg-slate-50/40 px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 leading-relaxed focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15 disabled:opacity-60 resize-y"
          />
        </div>

        <SourceUrlsInput
          urls={sourceUrls}
          onChange={setSourceUrls}
          disabled={loading}
        />

        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500">Try a sample:</span>
            {SAMPLE_CLAIMS.map((sample) => (
              <button
                key={sample.label}
                type="button"
                disabled={loading}
                onClick={() => {
                  setText(sample.text);
                  setError(null);
                }}
                className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 transition-colors whitespace-nowrap disabled:opacity-50"
              >
                {sample.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            { (text.length > 0 || sourceUrls.length > 0) && !loading && (
              <button
                type="button"
                onClick={() => {
                  setText('');
                  setSourceUrls([]);
                  setError(null);
                }}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors whitespace-nowrap"
              >
                Clear
              </button>
            )}
            <button
              type="submit"
              disabled={loading || text.trim().length < 10}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <Search className="w-4 h-4" aria-hidden="true" />
              <span>{loading ? t('textModule.analyzing') : t('textModule.analyze')}</span>
            </button>
          </div>
        </div>
      </form>

      {error && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-xl px-5 py-4 flex items-start gap-3"
        >
          <AlertCircle className="w-4.5 h-4.5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-sm text-red-800">{error}</p>
        </div>
      )}

      {loading && (
        <VerificationProgress
          title={t('textModule.progressTitle')}
          steps={[
            t('textModule.step1'),
            t('textModule.step2'),
            t('textModule.step3'),
          ]}
        />
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-200">
        <div>
          <h2 className="text-xs font-semibold text-navy-900">Claim extraction</h2>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
            Breaks compound paragraphs into discrete, testable factual assertions with individual assessments.
          </p>
        </div>
        <div>
          <h2 className="text-xs font-semibold text-navy-900">Evidence comparison</h2>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
            Separates corroborating facts from contradicting evidence and surfaces omitted context.
          </p>
        </div>
        <div>
          <h2 className="text-xs font-semibold text-navy-900">Conservative verdicts</h2>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
            If credible sources are unavailable or inconclusive, statements are marked Unverified rather than guessed.
          </p>
        </div>
      </div>
    </div>
  );
}
