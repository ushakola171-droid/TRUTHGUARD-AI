import { useTranslation } from 'react-i18next';
import { Loader2, Pause, Play, Square, Volume2 } from 'lucide-react';
import { GEMINI_TTS_VOICES, type AppLanguage, type GeminiTtsVoiceId } from '../../shared/types.ts';
import type { TtsProvider, TtsState } from '../lib/tts.ts';

interface TtsControlsProps {
  text: string;
  language: AppLanguage;
  controlId: string;
  state: TtsState;
  activeId: string | null;
  provider: TtsProvider | null;
  voice: GeminiTtsVoiceId;
  speed: number;
  error?: string | null;
  compact?: boolean;
  onVoiceChange?: (voice: GeminiTtsVoiceId) => void;
  onSpeedChange?: (speed: number) => void;
  onSpeak: (text: string, language: AppLanguage, id: string) => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
}

const SPEED_OPTIONS = [0.75, 0.9, 1.0, 1.15, 1.3, 1.5];

export function TtsControls({
  text,
  language,
  controlId,
  state,
  activeId,
  provider,
  voice,
  speed,
  error,
  compact = false,
  onVoiceChange,
  onSpeedChange,
  onSpeak,
  onPause,
  onResume,
  onStop,
}: TtsControlsProps) {
  const { t } = useTranslation();
  const isThisActive = activeId === controlId;
  const isLoading = isThisActive && state === 'loading';
  const isPlaying = isThisActive && state === 'playing';
  const isPaused = isThisActive && state === 'paused';

  const providerLabel =
    isThisActive && provider
      ? provider === 'gemini_tts'
        ? t('tts.geminiVoice')
        : t('tts.browserFallback')
      : null;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {!isPlaying && !isPaused && (
          <button
            type="button"
            disabled={isLoading || !text.trim()}
            onClick={() => onSpeak(text, language, controlId)}
            className={`inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-navy-900 font-semibold transition-colors whitespace-nowrap disabled:opacity-60 ${
              compact ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs'
            }`}
          >
            {isLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Volume2 className="w-3.5 h-3.5 text-navy-700" aria-hidden="true" />
            )}
            <span>{isLoading ? t('tts.loading') : t('tts.play')}</span>
          </button>
        )}

        {isPlaying && (
          <button
            type="button"
            onClick={onPause}
            className={`inline-flex items-center gap-1.5 rounded-lg border border-navy-700 bg-navy-900 hover:bg-navy-800 text-white font-semibold transition-colors whitespace-nowrap ${
              compact ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs'
            }`}
          >
            <Pause className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t('tts.pause')}</span>
          </button>
        )}

        {isPaused && (
          <button
            type="button"
            onClick={onResume}
            className={`inline-flex items-center gap-1.5 rounded-lg border border-navy-700 bg-navy-900 hover:bg-navy-800 text-white font-semibold transition-colors whitespace-nowrap ${
              compact ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs'
            }`}
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t('tts.resume')}</span>
          </button>
        )}

        {(isPlaying || isPaused || isLoading) && (
          <button
            type="button"
            onClick={onStop}
            className={`inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-slate-700 font-medium transition-colors whitespace-nowrap ${
              compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs'
            }`}
          >
            <Square className="w-3 h-3 fill-current" aria-hidden="true" />
            <span>{t('tts.stop')}</span>
          </button>
        )}

        {!compact && onVoiceChange && (
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <span className="hidden sm:inline">{t('tts.voice')}:</span>
            <select
              value={voice}
              onChange={(e) => onVoiceChange(e.target.value as GeminiTtsVoiceId)}
              aria-label={t('tts.voice')}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-navy-700 focus:outline-none"
            >
              {GEMINI_TTS_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id}
                </option>
              ))}
            </select>
          </label>
        )}

        {!compact && onSpeedChange && (
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <span className="hidden sm:inline">{t('tts.speed')}:</span>
            <select
              value={speed}
              onChange={(e) => onSpeedChange(Number(e.target.value))}
              aria-label={t('tts.speed')}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-mono text-slate-800 focus:border-navy-700 focus:outline-none tabular-nums"
            >
              {SPEED_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s.toFixed(2).replace(/\.00$/, '')}x
                </option>
              ))}
            </select>
          </label>
        )}

        {providerLabel && (
          <span className="text-[11px] text-slate-500 whitespace-nowrap">{providerLabel}</span>
        )}
      </div>

      {isThisActive && error && <p className="text-[11px] text-red-700">{error}</p>}
    </div>
  );
}
