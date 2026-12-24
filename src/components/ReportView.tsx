import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Info,
  MessageSquare,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  VERDICT_META,
  type AppLanguage,
  type GeminiTtsVoiceId,
  type VerificationReport,
} from '../../shared/types.ts';
import { formatDateTime, formatDuration, formatFileSize } from '../lib/api.ts';
import { useTextToSpeech } from '../lib/tts.ts';
import { TtsControls } from './TtsControls.tsx';
import { InputTypeMark, VerdictIcon, VerdictMark } from './VerdictElements.tsx';

interface ReportViewProps {
  report: VerificationReport;
  language: AppLanguage;
  defaultVoice: GeminiTtsVoiceId;
  defaultSpeed: number;
  onBack: () => void;
  onDelete: (id: string) => Promise<void>;
  onAskAiAboutReport: () => void;
}

function safeExternalHref(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function ReportView({
  report,
  language,
  defaultVoice,
  defaultSpeed,
  onBack,
  onDelete,
  onAskAiAboutReport,
}: ReportViewProps) {
  const { t } = useTranslation();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const tts = useTextToSpeech(defaultVoice, defaultSpeed);

  const meta = VERDICT_META[report.verdict];
  const spokenExplanation = `${report.title}. Verdict: ${t(`verdict.${report.verdict}`)}. Confidence ${report.confidence} percent. ${report.summary} ${report.explanation}`;

  async function handleConfirmDelete() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDelete(report.id);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete report.');
      setDeleting(false);
    }
  }

  async function handleCopySummary() {
    const text = [
      `TRUTHGUARD AI Verification Report`,
      `Title: ${report.title}`,
      `Verdict: ${report.verdict} (${report.confidence}% — ${report.confidenceLabel})`,
      `Date: ${formatDateTime(report.createdAt)}`,
      '',
      `Summary: ${report.summary}`,
      '',
      `Sources: ${report.sources.map((s) => `${s.title} (${s.url})`).join('; ') || 'None'}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard API unavailable in restricted iframe
    }
  }

  const submittedHref = safeExternalHref(report.originalInput.url);

  return (
    <div className="max-w-5xl mx-auto space-y-6 animate-tg-in">
      {/* Action bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-navy-900 transition-colors whitespace-nowrap"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopySummary}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 transition-colors whitespace-nowrap"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            )}
            <span>{copied ? 'Copied' : 'Copy summary'}</span>
          </button>

          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-xs font-medium text-red-700 transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delete</span>
            </button>
          ) : (
            <div className="inline-flex items-center gap-2 pl-3 pr-1.5 py-1 rounded-lg border border-red-200 bg-red-50">
              <span className="text-xs font-medium text-red-800 whitespace-nowrap">Delete report?</span>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="px-2.5 py-1 rounded bg-red-700 hover:bg-red-800 text-white text-xs font-semibold transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                {deleting ? 'Deleting…' : 'Confirm'}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDelete(false)}
                className="px-2 py-1 rounded text-xs font-medium text-slate-700 hover:bg-white transition-colors whitespace-nowrap"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {deleteError && (
        <div role="alert" className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-800">
          {deleteError}
        </div>
      )}

      {/* Verdict hero summary card */}
      <section className={`rounded-2xl border ${meta.borderClass} ${meta.bgClass} p-6 sm:p-7`}>
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-6">
          <div className="space-y-2.5 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-600">
              <InputTypeMark type={report.inputType} />
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{formatDateTime(report.createdAt)}</span>
              {report.verificationMode === 'free_news_search' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-navy-900 text-white text-[10px] font-bold tracking-wider uppercase">
                    <span>{t('report.freeSearchBadge')}</span>
                  </span>
                </>
              )}
              {report.groundingUsed === false && report.verificationMode !== 'free_news_search' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{t('report.liveSearchUnavailableBadge')}</span>
                  </span>
                </>
              )}
            </div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-navy-900 tracking-tight">
              {report.title}
            </h1>
            <p className="text-sm text-slate-700 leading-relaxed">{report.summary}</p>

            {report.verificationMode === 'free_news_search' &&
              report.freeSearchMeta?.allProvidersFailed &&
              report.sources.filter((s) => s.origin !== 'submitted_url').length === 0 && (
                <div
                  role="status"
                  className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 flex items-start gap-2.5 text-amber-950"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <p className="text-xs font-medium leading-relaxed">
                    {t('report.freeSearchAllFailed')}
                  </p>
                </div>
              )}

            {report.verdict === 'UNVERIFIED' &&
              !(
                report.verificationMode === 'free_news_search' &&
                report.freeSearchMeta?.allProvidersFailed &&
                report.sources.filter((s) => s.origin !== 'submitted_url').length === 0
              ) && (
                <div
                  role="status"
                  className="mt-3 rounded-xl border border-slate-300 bg-white/80 px-4 py-3 flex items-start gap-2.5 text-slate-800"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <p className="text-xs font-medium leading-relaxed">
                    Sufficient reliable independent evidence is currently unavailable to confirm or refute this submission as Verified, False, or Misleading.
                  </p>
                </div>
              )}

            {report.verificationMode !== 'free_news_search' && report.groundingUsed === false && (
              <div
                role="status"
                className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 flex items-start gap-2.5 text-amber-950"
              >
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-xs font-semibold">
                    {report.verificationMode === 'user_sources'
                      ? t('report.userSourcesTitle')
                      : t('report.ungroundedTitle')}
                  </p>
                  <p className="text-xs text-amber-900 leading-relaxed">
                    {report.verificationMode === 'user_sources'
                      ? t('report.userSourcesBody')
                      : t('report.ungroundedBody')}
                  </p>
                  <p className="text-[11px] font-medium text-amber-800">
                    {report.groundingUnavailableReason === 'grounding_permission_denied'
                      ? t('report.reasonPermissionDenied')
                      : report.groundingUnavailableReason === 'grounding_network_error'
                        ? t('report.reasonNetworkError')
                        : report.groundingUnavailableReason === 'grounding_rate_limited'
                          ? t('report.reasonRateLimited')
                          : t('report.reasonQuotaExceeded')}
                  </p>
                </div>
              </div>
            )}

            <div className="pt-3 flex flex-wrap items-center gap-3">
              <TtsControls
                text={spokenExplanation}
                language={language}
                controlId={`report-${report.id}`}
                state={tts.state}
                activeId={tts.activeId}
                provider={tts.provider}
                voice={tts.voice}
                speed={tts.speed}
                error={tts.error}
                onVoiceChange={tts.setVoice}
                onSpeedChange={tts.setSpeed}
                onSpeak={(text, lang, id) => void tts.speak(text, lang, id)}
                onPause={tts.pause}
                onResume={() => void tts.resume()}
                onStop={tts.stop}
              />
              <button
                type="button"
                onClick={onAskAiAboutReport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold transition-colors whitespace-nowrap"
              >
                <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t('report.askAboutReport')}</span>
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200/80 rounded-xl p-5 min-w-[230px] shrink-0">
            <p className="text-xs font-medium text-slate-500">Final classification</p>
            <div className="mt-1.5 flex items-center gap-2">
              <VerdictIcon verdict={report.verdict} className={`w-6 h-6 ${meta.textClass} shrink-0`} />
              <span className={`font-display text-xl font-bold tracking-tight ${meta.textClass}`}>
                {t(`verdict.${report.verdict}`)}
              </span>
            </div>

            <div className="mt-4 pt-3.5 border-t border-slate-100">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="text-slate-500">Confidence estimate</span>
                <span className="font-mono font-semibold text-navy-900 tabular-nums">
                  {report.confidence}%
                </span>
              </div>
              <div className="mt-1.5 h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(2, Math.min(100, report.confidence))}%`,
                    backgroundColor: meta.chartColor,
                  }}
                />
              </div>
              <p className="mt-1.5 text-[11px] text-slate-600 leading-snug">{report.confidenceLabel}</p>
              {report.freeSearchMeta?.confidenceFactors && (
                <p className="mt-1.5 text-[11px] text-slate-500 leading-snug">
                  Based on {report.freeSearchMeta.confidenceFactors.independentDomains} independent{' '}
                  {report.freeSearchMeta.confidenceFactors.independentDomains === 1 ? 'source' : 'sources'}
                  {report.freeSearchMeta.confidenceFactors.highCredibilityCount > 0
                    ? ` (${report.freeSearchMeta.confidenceFactors.highCredibilityCount} high-credibility/official)`
                    : ''}
                  {report.modalityDetails.kind === 'url' && report.modalityDetails.fetchStatus === 'inaccessible'
                    ? ' via fallback search'
                    : ''}
                  . Capped at {report.freeSearchMeta.confidenceFactors.maxEvidenceConfidence}%.
                </p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Original Input */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
        <h2 className="font-display text-base font-semibold text-navy-900">Original input</h2>

        {report.inputType === 'text' && (
          <blockquote className="text-sm text-slate-800 leading-relaxed whitespace-pre-wrap bg-slate-50 border border-slate-200/80 rounded-lg p-4">
            {report.originalInput.text}
          </blockquote>
        )}

        {report.inputType === 'image' && report.modalityDetails.kind === 'image' && (
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-slate-600 tabular-nums">
              <span>{report.modalityDetails.fileName}</span>
              <span>{report.modalityDetails.mimeType}</span>
              <span>{formatFileSize(report.modalityDetails.fileSize)}</span>
              {report.modalityDetails.width && report.modalityDetails.height && (
                <span>
                  {report.modalityDetails.width}×{report.modalityDetails.height}px
                </span>
              )}
            </div>
            {report.modalityDetails.captionProvided && (
              <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-3.5">
                <p className="text-xs font-semibold text-slate-600 mb-1">Submitted caption / claim</p>
                <p className="text-sm text-slate-800">{report.modalityDetails.captionProvided}</p>
              </div>
            )}
            <p className="text-xs text-slate-500">
              Uploaded image bytes were analyzed in memory and not retained on disk.
            </p>
          </div>
        )}

        {report.inputType === 'video' && report.modalityDetails.kind === 'video' && (
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-slate-600 tabular-nums">
              <span>{report.modalityDetails.fileName}</span>
              <span>{formatDuration(report.modalityDetails.durationSec)}</span>
              {report.modalityDetails.resolution && <span>{report.modalityDetails.resolution}</span>}
              <span>{formatFileSize(report.modalityDetails.fileSize)}</span>
              <span>
                {report.modalityDetails.analysisMode === 'full_video_and_audio'
                  ? 'Full video + audio'
                  : `${report.modalityDetails.frameCountAnalyzed} keyframes only`}
              </span>
            </div>
            {report.modalityDetails.claimProvided && (
              <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-3.5">
                <p className="text-xs font-semibold text-slate-600 mb-1">Submitted claim / context</p>
                <p className="text-sm text-slate-800">{report.modalityDetails.claimProvided}</p>
              </div>
            )}
          </div>
        )}

        {report.inputType === 'url' && report.modalityDetails.kind === 'url' && (
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              {submittedHref ? (
                <a
                  href={submittedHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                  className="inline-flex items-center gap-1.5 font-mono text-xs text-navy-700 hover:underline break-all"
                >
                  <span>{submittedHref}</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                </a>
              ) : (
                <span className="font-mono text-xs text-slate-700 break-all">
                  {report.modalityDetails.submittedUrl}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
              <span>Outlet: {report.modalityDetails.authorOrOutlet || report.modalityDetails.domain}</span>
              {(report.modalityDetails.publishedDate || report.modalityDetails.inferredDateFromUrl) && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">
                    {report.modalityDetails.publishedDate ||
                      `${report.modalityDetails.inferredDateFromUrl} (URL hint)`}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span
                className={
                  report.modalityDetails.fetchStatus === 'inaccessible'
                    ? 'font-medium text-navy-700'
                    : 'font-medium text-slate-700'
                }
              >
                {report.modalityDetails.fetchStatus === 'fetched'
                  ? 'Direct article content extracted'
                  : report.modalityDetails.fetchStatus === 'partial'
                    ? 'Partial metadata extracted'
                    : (report.modalityDetails.fallbackSourceCount ?? 0) > 0
                      ? 'Verified via independent sources'
                      : 'Independent search mode (site restricts direct fetch)'}
              </span>
              {report.modalityDetails.evidenceBasis && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-navy-800">
                    {t(`report.evidenceBasisLabel.${report.modalityDetails.evidenceBasis}`)}
                  </span>
                </>
              )}
            </div>

            {report.modalityDetails.fetchStatus === 'inaccessible' &&
              (report.modalityDetails.inferredTitleFromUrl || report.modalityDetails.inferredDateFromUrl) && (
                <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2 space-y-0.5">
                  <p className="font-semibold text-slate-700">{t('report.urlMetadataHint')}</p>
                  {report.modalityDetails.inferredTitleFromUrl && (
                    <p>
                      Slug keywords: <span className="font-medium text-slate-800">{report.modalityDetails.inferredTitleFromUrl}</span>
                    </p>
                  )}
                  {report.modalityDetails.inferredDateFromUrl && (
                    <p>
                      Date path hint: <span className="font-mono text-slate-800">{report.modalityDetails.inferredDateFromUrl}</span>
                    </p>
                  )}
                </div>
              )}

            {(report.modalityDetails.fetchMessage || report.modalityDetails.fallbackTriggered) && (
              <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 space-y-1.5">
                {report.modalityDetails.fetchStatus === 'inaccessible' && (
                  <p className="font-semibold text-navy-900 flex items-center gap-1.5">
                    <Info className="w-3.5 h-3.5 shrink-0 text-navy-700" aria-hidden="true" />
                    <span>{t('report.urlBlockedTitle')}</span>
                  </p>
                )}
                {report.modalityDetails.fetchMessage && (
                  <p className="leading-relaxed text-slate-700">{report.modalityDetails.fetchMessage}</p>
                )}
                {typeof report.modalityDetails.fallbackSourceCount === 'number' &&
                  report.modalityDetails.fetchStatus === 'inaccessible' && (
                    <p className="font-medium text-navy-900">
                      {report.modalityDetails.fallbackSourceCount > 0
                        ? t('report.urlFallbackCount', { count: report.modalityDetails.fallbackSourceCount })
                        : t('report.urlFallbackNone')}
                    </p>
                  )}
                {report.modalityDetails.fetchStatus === 'inaccessible' && (
                  <p className="text-[11px] text-slate-500">{t('report.urlNoBypassNote')}</p>
                )}
              </div>
            )}
            {report.modalityDetails.contentExcerpt && (
              <blockquote className="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg p-3.5 leading-relaxed">
                {report.modalityDetails.contentExcerpt}
              </blockquote>
            )}
          </div>
        )}

        {report.originalInput.sourceUrls && report.originalInput.sourceUrls.length > 0 && (
          <div className="pt-3 mt-3 border-t border-slate-100 space-y-1.5">
            <p className="text-xs font-semibold text-slate-600">
              {t('report.submittedSourceUrlsTitle')}
            </p>
            <ul className="space-y-1">
              {report.originalInput.sourceUrls.map((rawUrl) => {
                const href = safeExternalHref(rawUrl);
                return (
                  <li key={rawUrl} className="text-xs font-mono text-slate-700 break-all">
                    {href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        referrerPolicy="no-referrer"
                        className="inline-flex items-center gap-1 text-navy-700 hover:underline"
                      >
                        <span>{href}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                      </a>
                    ) : (
                      <span>{rawUrl}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {report.sourceFetchNotes && report.sourceFetchNotes.length > 0 && (
          <div className="pt-3 mt-3 border-t border-slate-100">
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 space-y-1">
              <p className="text-xs font-semibold text-amber-900">
                {t('report.sourceFetchNotesTitle')}
              </p>
              <ul className="list-disc list-inside space-y-0.5 text-xs text-amber-900">
                {report.sourceFetchNotes.map((note, idx) => (
                  <li key={idx}>{note}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>

      {/* Modality-specific analysis details */}
      {report.modalityDetails.kind === 'image' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <h2 className="font-display text-base font-semibold text-navy-900">
            Visual &amp; context findings
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <h3 className="text-xs font-semibold text-slate-500 mb-1.5">Observed image content</h3>
              <p className="text-sm text-slate-800 leading-relaxed">
                {report.modalityDetails.visualDescription}
              </p>
            </div>
            <div>
              <h3 className="text-xs font-semibold text-slate-500 mb-1.5">Caption comparison</h3>
              <p className="text-sm text-slate-800 leading-relaxed">
                {report.modalityDetails.captionComparison}
              </p>
            </div>
          </div>

          {report.modalityDetails.extractedText.length > 0 && (
            <div className="pt-4 border-t border-slate-100">
              <h3 className="text-xs font-semibold text-slate-500 mb-2">Visible text extracted (OCR)</h3>
              <ul className="space-y-1.5">
                {report.modalityDetails.extractedText.map((line, i) => (
                  <li
                    key={i}
                    className="font-mono text-xs text-slate-800 bg-slate-50 border border-slate-200/70 rounded px-3 py-2"
                  >
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {report.modalityDetails.misleadingContextIndicators.length > 0 && (
            <div className="pt-4 border-t border-slate-100">
              <h3 className="text-xs font-semibold text-amber-800 mb-2">
                Possible misleading context indicators
              </h3>
              <ul className="list-disc list-inside space-y-1 text-sm text-slate-800">
                {report.modalityDetails.misleadingContextIndicators.map((ind, i) => (
                  <li key={i}>{ind}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="pt-4 border-t border-slate-100">
            <h3 className="text-xs font-semibold text-slate-500 mb-1">Forensic caution</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {report.modalityDetails.forensicNote}
            </p>
          </div>
        </section>
      )}

      {report.modalityDetails.kind === 'video' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <h2 className="font-display text-base font-semibold text-navy-900">
            Video &amp; audio findings
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <h3 className="text-xs font-semibold text-slate-500 mb-1.5">Audio &amp; speech summary</h3>
              <p className="text-sm text-slate-800 leading-relaxed">
                {report.modalityDetails.audioAndSpeechSummary}
              </p>
            </div>
            <div>
              <h3 className="text-xs font-semibold text-slate-500 mb-1.5">Context comparison</h3>
              <p className="text-sm text-slate-800 leading-relaxed">
                {report.modalityDetails.contextComparison}
              </p>
            </div>
          </div>

          {report.modalityDetails.visibleObjectsAndEvents.length > 0 && (
            <div className="pt-4 border-t border-slate-100">
              <h3 className="text-xs font-semibold text-slate-500 mb-2">
                Visible objects, scenes &amp; events
              </h3>
              <ul className="list-disc list-inside space-y-1 text-sm text-slate-800">
                {report.modalityDetails.visibleObjectsAndEvents.map((ev, i) => (
                  <li key={i}>{ev}</li>
                ))}
              </ul>
            </div>
          )}

          {report.modalityDetails.frameTimestampsSec.length > 0 && (
            <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="font-medium text-slate-500">Analyzed frame timestamps:</span>
              <span className="font-mono tabular-nums">
                {report.modalityDetails.frameTimestampsSec.map((t) => formatDuration(t)).join(' · ')}
              </span>
            </div>
          )}

          <div className="pt-4 border-t border-slate-100">
            <h3 className="text-xs font-semibold text-slate-500 mb-1">Forensic caution</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {report.modalityDetails.forensicNote}
            </p>
          </div>
        </section>
      )}

      {/* Extracted claims */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="font-display text-base font-semibold text-navy-900">Extracted claims</h2>
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {report.extractedClaims.length} identified
          </span>
        </div>

        {report.extractedClaims.length === 0 ? (
          <p className="text-sm text-slate-500">
            No discrete factual claims were extracted from this submission.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {report.extractedClaims.map((claim, index) => (
              <div key={index} className="py-4 first:pt-1 last:pb-1 space-y-1.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p className="text-sm font-semibold text-navy-900 flex-1 min-w-[220px]">
                    {index + 1}. {claim.claim}
                  </p>
                  <VerdictMark verdict={claim.assessment} />
                </div>
                <p className="text-sm text-slate-700 leading-relaxed">{claim.reasoning}</p>
                {claim.contextNote && (
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Context note: {claim.contextNote}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Extracted events, entities & keywords */}
      {report.extractedEntities && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-base font-semibold text-navy-900">
              {t('report.entitiesTitle')}
            </h2>
            <a
              href={`https://www.google.com/search?q=${encodeURIComponent(
                report.extractedEntities.keywords.slice(0, 5).join(' ') || report.title
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy-700 hover:underline whitespace-nowrap"
            >
              <span>{t('report.searchManuallyOnGoogle')}</span>
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {(
              [
                ['entityEvents', report.extractedEntities.events],
                ['entityNames', report.extractedEntities.names],
                ['entityDates', report.extractedEntities.dates],
                ['entityLocations', report.extractedEntities.locations],
                ['entityKeywords', report.extractedEntities.keywords],
              ] as const
            )
              .filter(([, list]) => list.length > 0)
              .map(([labelKey, list]) => (
                <div key={labelKey} className="space-y-1.5">
                  <p className="text-xs font-semibold text-slate-500">{t(`report.${labelKey}`)}</p>
                  <ul className="flex flex-wrap gap-1.5">
                    {list.map((val) => (
                      <li
                        key={val}
                        className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 text-xs text-slate-800"
                      >
                        {val}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
          </div>
        </section>
      )}

      {/* Misleading statements */}
      {report.misleadingStatements.length > 0 && (
        <section className="bg-amber-50/60 border border-amber-200 rounded-xl p-6 space-y-2.5">
          <h2 className="font-display text-base font-semibold text-amber-900">
            Potentially misleading framing or statements
          </h2>
          <ul className="list-disc list-inside space-y-1.5 text-sm text-amber-950">
            {report.misleadingStatements.map((stmt, idx) => (
              <li key={idx} className="leading-relaxed">
                {stmt}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Supporting vs Contradicting Evidence */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-5 items-stretch">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <div className="flex items-center gap-2 text-emerald-700">
            <CheckCircle2 className="w-4.5 h-4.5" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-navy-900">
              Supporting evidence
            </h2>
          </div>
          {report.supportingEvidence.length === 0 ? (
            <p className="text-sm text-slate-500">
              No reliable supporting evidence was identified for the claim.
            </p>
          ) : (
            <ul className="space-y-3">
              {report.supportingEvidence.map((item, idx) => {
                const href = safeExternalHref(item.sourceUrl);
                const matchedSource = href
                  ? report.sources.find((s) => s.url === item.sourceUrl || safeExternalHref(s.url) === href)
                  : undefined;
                return (
                  <li key={idx} className="text-sm text-slate-800 leading-relaxed border-b border-slate-100 pb-3 last:border-none last:pb-0">
                    <p>{item.point}</p>
                    {(item.sourceTitle || href || matchedSource) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            referrerPolicy="no-referrer"
                            className="inline-flex items-center gap-1 text-navy-700 hover:underline"
                          >
                            <span>{matchedSource?.publisher || item.sourceTitle || href}</span>
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        ) : (
                          <span>Source: {matchedSource?.publisher || item.sourceTitle}</span>
                        )}
                        {matchedSource?.publishedDate && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[11px]">
                              {formatDateTime(matchedSource.publishedDate)}
                            </span>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <div className="flex items-center gap-2 text-red-700">
            <XCircle className="w-4.5 h-4.5" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-navy-900">
              Contradicting evidence
            </h2>
          </div>
          {report.contradictingEvidence.length === 0 ? (
            <p className="text-sm text-slate-500">
              No reliable contradicting evidence was identified.
            </p>
          ) : (
            <ul className="space-y-3">
              {report.contradictingEvidence.map((item, idx) => {
                const href = safeExternalHref(item.sourceUrl);
                const matchedSource = href
                  ? report.sources.find((s) => s.url === item.sourceUrl || safeExternalHref(s.url) === href)
                  : undefined;
                return (
                  <li key={idx} className="text-sm text-slate-800 leading-relaxed border-b border-slate-100 pb-3 last:border-none last:pb-0">
                    <p>{item.point}</p>
                    {(item.sourceTitle || href || matchedSource) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            referrerPolicy="no-referrer"
                            className="inline-flex items-center gap-1 text-navy-700 hover:underline"
                          >
                            <span>{matchedSource?.publisher || item.sourceTitle || href}</span>
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        ) : (
                          <span>Source: {matchedSource?.publisher || item.sourceTitle}</span>
                        )}
                        {matchedSource?.publishedDate && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[11px]">
                              {formatDateTime(matchedSource.publishedDate)}
                            </span>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* AI-generated explanation */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
        <h2 className="font-display text-base font-semibold text-navy-900">
          Verification reasoning &amp; explanation
        </h2>
        <div className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap max-w-[75ch]">
          {report.explanation}
        </div>
      </section>

      {/* Free News Search Breakdown */}
      {report.freeSearchMeta && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-navy-900">
              {t('report.freeSearchTitle')}
            </h2>
            <span className="px-2 py-0.5 rounded bg-navy-900 text-white text-[10px] font-bold tracking-wider uppercase">
              {t('report.freeSearchBadge')}
            </span>
          </div>

          {report.freeSearchMeta.queries.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-slate-500">{t('report.freeSearchQueries')}</p>
              <div className="flex flex-wrap gap-1.5">
                {report.freeSearchMeta.queries.map((q) => (
                  <span
                    key={q}
                    className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-mono text-slate-800"
                  >
                    {q}
                  </span>
                ))}
              </div>
            </div>
          )}

          {report.freeSearchMeta.providers.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {report.freeSearchMeta.providers.map((p, idx) => (
                <div
                  key={`${p.provider}-${idx}`}
                  className="rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-navy-900 truncate">{p.label}</span>
                    <span
                      className={`text-[10px] font-mono uppercase ${
                        p.status === 'ok'
                          ? 'text-emerald-700'
                          : p.status === 'error'
                            ? 'text-amber-700'
                            : 'text-slate-500'
                      }`}
                    >
                      {p.status}
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-slate-600 tabular-nums">
                    {p.resultCount} {p.resultCount === 1 ? 'result' : 'results'}
                    {p.cached ? ` · ${t('report.freeSearchCached')}` : ''}
                    {typeof p.latencyMs === 'number' ? ` · ${p.latencyMs}ms` : ''}
                  </p>
                  {p.message && (
                    <p className="text-[11px] text-amber-800 leading-snug">{p.message}</p>
                  )}
                </div>
              ))}
            </div>
          )}

          {report.freeSearchMeta.confidenceFactors && (
            <p className="text-xs text-slate-600 pt-1 border-t border-slate-100">
              {t('report.freeSearchConfidenceNote', {
                domains: report.freeSearchMeta.confidenceFactors.independentDomains,
                credible: report.freeSearchMeta.confidenceFactors.highCredibilityCount,
                fresh: report.freeSearchMeta.confidenceFactors.freshArticlesCount,
              })}{' '}
              (max {report.freeSearchMeta.confidenceFactors.maxEvidenceConfidence}%)
            </p>
          )}
        </section>
      )}

      {/* Grounded Source Links */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="font-display text-base font-semibold text-navy-900">
            Source references
          </h2>
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {report.sources.length} {report.sources.length === 1 ? 'link' : 'links'}
          </span>
        </div>

        {report.sources.length === 0 ? (
          <p className="text-sm text-slate-500">
            {report.verificationMode === 'free_news_search'
              ? report.freeSearchMeta?.allProvidersFailed
                ? t('report.freeSearchAllFailed')
                : t('report.freeSearchNoMatches')
              : t('report.noSources')}
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {report.sources.map((src, idx) => {
              const href = safeExternalHref(src.url);
              if (!href) return null;
              const providerKey = src.provider ?? src.origin;
              const originText =
                providerKey === 'gdelt'
                  ? t('report.providerLabel.gdelt')
                  : providerKey === 'google_news_rss'
                    ? t('report.providerLabel.google_news_rss')
                    : providerKey === 'rss'
                      ? t('report.providerLabel.rss')
                      : providerKey === 'wikipedia'
                        ? t('report.providerLabel.wikipedia')
                        : src.origin === 'user_provided'
                          ? t('report.sourceOriginUserProvided')
                          : src.origin === 'submitted_url'
                            ? t('report.sourceOriginSubmitted')
                            : src.origin === 'url_context'
                              ? t('report.sourceOriginUrlContext')
                              : t('report.sourceOriginSearch');

              return (
                <li key={`${src.url}-${idx}`} className="py-3.5 first:pt-0 last:pb-0 space-y-1">
                  <div className="flex items-start justify-between gap-4">
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      referrerPolicy="no-referrer"
                      className="text-sm font-medium text-navy-700 hover:underline inline-flex items-center gap-1.5 min-w-0"
                    >
                      <span className="truncate">{src.title}</span>
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    </a>
                    {src.credibilityTier && (
                      <span className="text-[10px] font-mono text-slate-500 whitespace-nowrap shrink-0">
                        {t(`report.credibilityLabel.${src.credibilityTier}`)}
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-mono text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>{src.publisher || src.domain}</span>
                    <span aria-hidden="true">·</span>
                    <span>{originText}</span>
                    {src.accessType && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            src.accessType === 'blocked_submitted_url'
                              ? 'font-medium text-slate-500'
                              : src.accessType === 'direct_article'
                                ? 'font-semibold text-emerald-700'
                                : src.accessType === 'user_provided'
                                  ? 'font-medium text-navy-700'
                                  : 'font-medium text-slate-600'
                          }
                        >
                          {t(`report.accessTypeLabel.${src.accessType}`)}
                        </span>
                      </>
                    )}
                    {src.publishedDate && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('report.freeSearchPublished')}: {formatDateTime(src.publishedDate)}
                        </span>
                      </>
                    )}
                  </p>
                  {src.snippet && (
                    <p className="text-xs text-slate-600 leading-relaxed line-clamp-2">
                      {src.snippet}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
