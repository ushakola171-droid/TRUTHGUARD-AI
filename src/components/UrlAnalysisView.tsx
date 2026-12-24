import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Globe, Search } from 'lucide-react';
import type { AppLanguage, VerificationReport } from '../../shared/types.ts';
import { verifyUrlClaim } from '../lib/api.ts';
import { SourceUrlsInput } from './SourceUrlsInput.tsx';
import { VerificationProgress } from './VerdictElements.tsx';

interface UrlAnalysisViewProps {
  language: AppLanguage;
  onReportCreated: (report: VerificationReport) => void;
}

export function UrlAnalysisView({ language, onReportCreated }: UrlAnalysisViewProps) {
  const { t } = useTranslation();
  const [url, setUrl] = useState('');
  const [claim, setClaim] = useState('');
  const [sourceUrls, setSourceUrls] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setError('Please enter a news article URL starting with https:// or http://.');
      return;
    }

    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setError('Only public http:// and https:// URLs are supported.');
        return;
      }
    } catch {
      setError('Please enter a valid web address (for example, https://example.com/article).');
      return;
    }

    setLoading(true);
    try {
      const report = await verifyUrlClaim({
        url: trimmedUrl,
        claim: claim.trim() || undefined,
        language,
        sourceUrls: sourceUrls.length > 0 ? sourceUrls : undefined,
      });
      onReportCreated(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify this news URL.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-tg-in">
      <div>
        <h1 className="font-display text-2xl font-bold text-navy-900 tracking-tight">
          {t('urlModule.title')}
        </h1>
        <p className="mt-1.5 text-sm text-slate-600 max-w-2xl leading-relaxed">
          {t('urlModule.subtitle')}
        </p>
      </div>

      <form noValidate onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <div>
          <label htmlFor="article-url-input" className="block text-sm font-semibold text-navy-900 mb-1.5">
            News article URL
          </label>
          <div className="relative">
            <Globe
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="article-url-input"
              type="url"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (error) setError(null);
              }}
              disabled={loading}
              placeholder="https://example.com/news/story-to-verify"
              className="w-full rounded-xl border border-slate-300 bg-slate-50/40 pl-10 pr-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 font-mono focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15 disabled:opacity-60"
            />
          </div>
        </div>

        <div>
          <label htmlFor="url-claim-input" className="block text-sm font-semibold text-navy-900 mb-1.5">
            Specific claim to focus on <span className="font-normal text-slate-500">(optional)</span>
          </label>
          <textarea
            id="url-claim-input"
            value={claim}
            onChange={(e) => setClaim(e.target.value)}
            maxLength={4000}
            rows={3}
            disabled={loading}
            placeholder="Optional: paste a particular headline or statistic from the article to prioritize verification..."
            className="w-full rounded-xl border border-slate-300 bg-slate-50/40 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15 disabled:opacity-60 resize-y"
          />
        </div>

        <SourceUrlsInput
          urls={sourceUrls}
          onChange={setSourceUrls}
          disabled={loading}
          excludeUrl={url.trim() || undefined}
          label={t('sourceUrls.extraLabel')}
          helperText={t('sourceUrls.extraHelper')}
        />

        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
          <p className="text-xs text-slate-500 max-w-md">
            Security controls, Cloudflare, and paywalls are never bypassed. If a site returns HTTP 403, fallback verification automatically cross-checks independent sources (GDELT, Google News RSS, public RSS feeds, and official agencies).
          </p>
          <button
            type="submit"
            disabled={loading || !url.trim()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Search className="w-4 h-4" aria-hidden="true" />
            <span>{loading ? t('urlModule.analyzing') : t('urlModule.analyze')}</span>
          </button>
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
          title="Verifying news article URL"
          steps={[
            'Validating URL safety and retrieving accessible article content',
            'Extracting factual claims, entities, and search queries',
            'Cross-referencing claims via Free News Search (GDELT, Google News RSS, Trusted RSS, Wikipedia)',
          ]}
        />
      )}
    </div>
  );
}
