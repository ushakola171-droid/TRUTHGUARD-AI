import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Square,
} from 'lucide-react';
import {
  LANGUAGE_OPTIONS,
  type AppLanguage,
  type GeminiTtsVoiceId,
  type VerificationReport,
} from '../../shared/types.ts';
import { createConversation, sendChatMessage } from '../lib/api.ts';
import { useTextToSpeech } from '../lib/tts.ts';
import { TtsControls } from './TtsControls.tsx';

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

function getSpeechRecognitionCtor(): (new () => BrowserSpeechRecognition) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface VoiceAssistantViewProps {
  language: AppLanguage;
  defaultVoice: GeminiTtsVoiceId;
  defaultSpeed: number;
  activeReport: VerificationReport | null;
  onChangeLanguage: (lang: AppLanguage) => void;
}

interface VoiceTurn {
  id: string;
  question: string;
  answer: string;
  language: AppLanguage;
}

export function VoiceAssistantView({
  language,
  defaultVoice,
  defaultSpeed,
  activeReport,
  onChangeLanguage,
}: VoiceAssistantViewProps) {
  const { t } = useTranslation();
  const [listening, setListening] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [fallbackInput, setFallbackInput] = useState('');
  const [turns, setTurns] = useState<VoiceTurn[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [speechSupported] = useState(() => getSpeechRecognitionCtor() !== null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const tts = useTextToSpeech(defaultVoice, defaultSpeed);

  const isSpeaking = tts.state === 'playing' || tts.state === 'loading';
  const suggestions = (t('chat.suggestions', { returnObjects: true }) as string[]).slice(0, 4);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
      tts.stop();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const askAssistant = useCallback(
    async (question: string) => {
      const clean = question.trim();
      if (!clean || processing) return;

      setError(null);
      setProcessing(true);
      setLiveTranscript(clean);
      tts.stop();

      try {
        let convId = conversationId;
        if (!convId) {
          const created = await createConversation({
            title: 'Voice assistant session',
            reportId: activeReport?.id ?? null,
            language,
          });
          convId = created.id;
          setConversationId(convId);
        }

        const { assistantMessage } = await sendChatMessage(convId, {
          content: clean,
          language,
          reportId: activeReport?.id ?? null,
        });

        const turn: VoiceTurn = {
          id: assistantMessage.id,
          question: clean,
          answer: assistantMessage.content,
          language,
        };
        setTurns((prev) => [turn, ...prev]);
        setFallbackInput('');
        setProcessing(false);

        // Read response aloud automatically
        await tts.speak(assistantMessage.content, language, `voice-${turn.id}`);
      } catch (err) {
        setProcessing(false);
        setError(err instanceof Error ? err.message : 'Unable to process voice question.');
      }
    },
    [conversationId, activeReport, language, processing, tts]
  );

  function handleStartOrStopMic() {
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError(t('voice.micUnsupported'));
      return;
    }

    tts.stop();
    setError(null);
    setLiveTranscript('');

    const recognition = new Ctor();
    recognition.lang = LANGUAGE_OPTIONS.find((l) => l.code === language)?.bcp47 ?? 'en-US';
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    let finalTranscript = '';

    recognition.onresult = (ev) => {
      let combined = '';
      for (let i = 0; i < ev.results.length; i += 1) {
        combined += ev.results[i][0]?.transcript ?? '';
      }
      setLiveTranscript(combined.trim());
      finalTranscript = combined.trim();
    };

    recognition.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'permission-denied') {
        setError(t('voice.micDenied'));
      } else if (ev.error && ev.error !== 'aborted' && ev.error !== 'no-speech') {
        setError(`Voice recognition error: ${ev.error}.`);
      }
      setListening(false);
    };

    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      if (finalTranscript) {
        void askAssistant(finalTranscript);
      }
    };

    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      setListening(false);
      setError(t('voice.micDenied'));
    }
  }

  function handleFallbackSubmit(e: FormEvent) {
    e.preventDefault();
    void askAssistant(fallbackInput);
  }

  const statusLabel = listening
    ? t('voice.statusListening')
    : processing
      ? t('voice.statusProcessing')
      : isSpeaking
        ? t('voice.statusSpeaking')
        : t('voice.statusIdle');

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-tg-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-navy-900 tracking-tight">
            {t('voice.title')}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 max-w-2xl leading-relaxed">
            {t('voice.subtitle')}
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg shrink-0">
          {LANGUAGE_OPTIONS.map((opt) => (
            <button
              key={opt.code}
              type="button"
              onClick={() => onChangeLanguage(opt.code)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                language === opt.code
                  ? 'bg-white text-navy-900 shadow-xs'
                  : 'text-slate-600 hover:text-navy-900'
              }`}
            >
              {opt.nativeLabel}
            </button>
          ))}
        </div>
      </div>

      {/* Main voice interaction console */}
      <section className="bg-navy-900 text-white rounded-2xl p-8 text-center space-y-6 border border-navy-800">
        <div className="relative inline-flex items-center justify-center">
          {(listening || isSpeaking) && (
            <span
              className={`absolute inset-0 rounded-full animate-ping opacity-25 ${
                listening ? 'bg-red-400' : 'bg-blue-400'
              }`}
              aria-hidden="true"
            />
          )}
          <button
            type="button"
            disabled={processing}
            onClick={handleStartOrStopMic}
            aria-label={listening ? t('voice.stopMic') : t('voice.startMic')}
            className={`relative z-10 w-24 h-24 rounded-full flex items-center justify-center transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-400 disabled:opacity-60 ${
              listening
                ? 'bg-red-600 hover:bg-red-700 text-white'
                : 'bg-white hover:bg-slate-100 text-navy-900'
            }`}
          >
            {processing ? (
              <Loader2 className="w-9 h-9 animate-spin" aria-hidden="true" />
            ) : listening ? (
              <MicOff className="w-9 h-9" aria-hidden="true" />
            ) : (
              <Mic className="w-9 h-9" aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="space-y-2">
          <p className="font-display text-lg font-semibold text-white">{statusLabel}</p>
          {liveTranscript && (
            <p className="text-sm text-blue-200 max-w-xl mx-auto">
              “{liveTranscript}”
            </p>
          )}
          {!speechSupported && (
            <p className="text-xs text-amber-200 max-w-md mx-auto">
              {t('voice.micUnsupported')}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            disabled={processing}
            onClick={handleStartOrStopMic}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white/12 hover:bg-white/20 border border-white/15 text-xs font-semibold text-white transition-colors"
          >
            <Mic className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{listening ? t('voice.stopMic') : t('voice.startMic')}</span>
          </button>

          {isSpeaking && (
            <button
              type="button"
              onClick={tts.stop}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600/90 hover:bg-red-600 text-xs font-semibold text-white transition-colors"
            >
              <Square className="w-3 h-3 fill-current" aria-hidden="true" />
              <span>{t('voice.stopSpeaking')}</span>
            </button>
          )}

          {turns.length > 0 && !isSpeaking && (
            <button
              type="button"
              onClick={() => void tts.speak(turns[0].answer, turns[0].language, `voice-${turns[0].id}`)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white/12 hover:bg-white/20 border border-white/15 text-xs font-semibold text-white transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('voice.replay')}</span>
            </button>
          )}
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-xl px-5 py-4 flex items-start gap-3"
        >
          <AlertCircle className="w-4.5 h-4.5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-sm text-red-800">{error}</p>
        </div>
      )}

      {/* Text fallback input */}
      <form
        onSubmit={handleFallbackSubmit}
        className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3"
      >
        <label htmlFor="voice-fallback-input" className="block text-xs font-semibold text-navy-900">
          {t('voice.fallbackLabel')}
        </label>
        <div className="flex items-center gap-2.5">
          <input
            id="voice-fallback-input"
            type="text"
            value={fallbackInput}
            onChange={(e) => setFallbackInput(e.target.value)}
            disabled={processing}
            placeholder={t('voice.fallbackPlaceholder')}
            className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-slate-50/40 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15"
          />
          <button
            type="submit"
            disabled={processing || !fallbackInput.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-300 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-4 h-4" aria-hidden="true" />
            <span>{t('voice.askButton')}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-xs text-slate-500">{t('voice.quickPrompts')}:</span>
          {suggestions.map((q) => (
            <button
              key={q}
              type="button"
              disabled={processing}
              onClick={() => void askAssistant(q)}
              className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 transition-colors"
            >
              {q}
            </button>
          ))}
        </div>
      </form>

      {/* Spoken session transcript */}
      <section className="space-y-4">
        {turns.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl px-6 py-10 text-center text-sm text-slate-500">
            {t('voice.noSessionYet')}
          </div>
        ) : (
          turns.map((turn) => (
            <div
              key={turn.id}
              className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
            >
              <div>
                <p className="text-xs font-semibold text-slate-500">{t('voice.youSaid')}</p>
                <p className="mt-1 text-sm font-medium text-navy-900">{turn.question}</p>
              </div>
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <p className="text-xs font-semibold text-slate-500">{t('voice.assistantReply')}</p>
                <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">
                  {turn.answer}
                </p>
                <TtsControls
                  text={turn.answer}
                  language={turn.language}
                  controlId={`voice-${turn.id}`}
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
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
