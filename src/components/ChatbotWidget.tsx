import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Globe,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Plus,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import {
  LANGUAGE_OPTIONS,
  type AppLanguage,
  type ChatConversation,
  type ChatMessage,
  type GeminiTtsVoiceId,
  type VerificationReport,
} from '../../shared/types.ts';
import {
  clearConversationMessages,
  createConversation,
  fetchConversationMessages,
  fetchConversations,
  sendChatMessage,
} from '../lib/api.ts';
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

interface ChatbotWidgetProps {
  isOpen: boolean;
  language: AppLanguage;
  defaultVoice: GeminiTtsVoiceId;
  defaultSpeed: number;
  activeReport: VerificationReport | null;
  onToggle: (open: boolean) => void;
  onChangeLanguage: (lang: AppLanguage) => void;
}

export function ChatbotWidget({
  isOpen,
  language,
  defaultVoice,
  defaultSpeed,
  activeReport,
  onToggle,
  onChangeLanguage,
}: ChatbotWidgetProps) {
  const { t } = useTranslation();
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [loadingInit, setLoadingInit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);

  const endRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const tts = useTextToSpeech(defaultVoice, defaultSpeed);

  const suggestions = t('chat.suggestions', { returnObjects: true }) as string[];

  const ensureConversationLoaded = useCallback(async () => {
    setLoadingInit(true);
    setError(null);
    try {
      const list = await fetchConversations();
      setConversations(list.items);
      if (list.items.length > 0) {
        const targetId = activeConvId && list.items.some((c) => c.id === activeConvId)
          ? activeConvId
          : list.items[0].id;
        setActiveConvId(targetId);
        const msgs = await fetchConversationMessages(targetId);
        setMessages(msgs.items);
      } else {
        setActiveConvId(null);
        setMessages([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load chat history.');
    } finally {
      setLoadingInit(false);
    }
  }, [activeConvId]);

  useEffect(() => {
    if (isOpen) {
      void ensureConversationLoaded();
    } else {
      tts.stop();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
    }
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  async function handleNewChat() {
    setError(null);
    tts.stop();
    try {
      const created = await createConversation({
        title: 'New conversation',
        reportId: activeReport?.id ?? null,
        language,
      });
      setConversations((prev) => [created, ...prev]);
      setActiveConvId(created.id);
      setMessages([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start a new chat.');
    }
  }

  async function handleSelectConversation(id: string) {
    setError(null);
    tts.stop();
    setActiveConvId(id);
    try {
      const res = await fetchConversationMessages(id);
      setMessages(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load conversation.');
    }
  }

  async function handleClearChat() {
    if (!activeConvId) return;
    setError(null);
    tts.stop();
    try {
      await clearConversationMessages(activeConvId);
      setMessages([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear chat.');
    }
  }

  async function submitText(textToSend: string) {
    const clean = textToSend.trim();
    if (!clean || sending) return;
    setError(null);
    setSending(true);
    setDraft('');

    try {
      let convId = activeConvId;
      if (!convId) {
        const created = await createConversation({
          title: clean.slice(0, 60),
          reportId: activeReport?.id ?? null,
          language,
        });
        convId = created.id;
        setActiveConvId(convId);
        setConversations((prev) => [created, ...prev]);
      }

      const tempId = `temp-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: tempId,
          conversationId: convId!,
          role: 'user',
          content: clean,
          language,
          createdAt: new Date().toISOString(),
        },
      ]);

      const { userMessage, assistantMessage } = await sendChatMessage(convId, {
        content: clean,
        language,
        reportId: activeReport?.id ?? null,
      });

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== tempId),
        userMessage,
        assistantMessage,
      ]);

      const updatedList = await fetchConversations();
      setConversations(updatedList.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send message.');
    } finally {
      setSending(false);
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    void submitText(draft);
  }

  function toggleVoiceInput() {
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

    setError(null);
    const recognition = new Ctor();
    const bcp47 = LANGUAGE_OPTIONS.find((l) => l.code === language)?.bcp47 ?? 'en-US';
    recognition.lang = bcp47;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript?.trim() ?? '';
      if (transcript) {
        setDraft((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };
    recognition.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'permission-denied') {
        setError(t('voice.micDenied'));
      }
      setListening(false);
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
    };

    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      setListening(false);
    }
  }

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => onToggle(true)}
        aria-label={t('chat.openAria')}
        className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 px-4 py-3 rounded-full bg-navy-900 hover:bg-navy-800 text-white shadow-lg border border-white/10 transition-transform hover:scale-[1.02] active:scale-[0.98]"
      >
        <MessageSquare className="w-5 h-5 text-blue-300" aria-hidden="true" />
        <span className="text-xs font-semibold whitespace-nowrap hidden sm:inline">
          {t('chat.title')}
        </span>
      </button>
    );
  }

  return (
    <section
      aria-label={t('chat.title')}
      className="fixed bottom-4 right-4 z-50 w-[calc(100vw-2rem)] sm:w-[420px] h-[min(620px,calc(100vh-5rem))] bg-white border border-slate-200 rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-tg-in"
    >
      {/* Navy header */}
      <div className="bg-navy-900 text-white px-4 py-3.5 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <h2 className="font-display text-sm font-bold truncate">{t('chat.title')}</h2>
          <p className="text-[11px] text-slate-300 truncate">{t('chat.subtitle')}</p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <div className="inline-flex items-center gap-1 bg-white/10 rounded-md px-1.5 py-1 mr-1">
            <Globe className="w-3 h-3 text-slate-300" aria-hidden="true" />
            <select
              value={language}
              onChange={(e) => onChangeLanguage(e.target.value as AppLanguage)}
              aria-label="Chat language"
              className="bg-transparent text-[11px] font-medium text-white focus:outline-none cursor-pointer"
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code} className="text-slate-900">
                  {opt.nativeLabel}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() => void handleNewChat()}
            title={t('chat.newChat')}
            aria-label={t('chat.newChat')}
            className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void handleClearChat()}
            disabled={messages.length === 0}
            title={t('chat.clearChat')}
            aria-label={t('chat.clearChat')}
            className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-40 transition-colors"
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onToggle(false)}
            aria-label={t('chat.closeAria')}
            className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Conversation switcher + active report context */}
      {(conversations.length > 1 || activeReport) && (
        <div className="bg-slate-50 border-b border-slate-200 px-3 py-2 flex items-center justify-between gap-2 text-[11px] shrink-0">
          {activeReport ? (
            <span className="text-navy-800 font-medium truncate">
              {t('chat.explainingContext', { title: activeReport.title })}
            </span>
          ) : (
            <span className="text-slate-500">History</span>
          )}
          {conversations.length > 1 && (
            <select
              value={activeConvId ?? ''}
              onChange={(e) => void handleSelectConversation(e.target.value)}
              aria-label="Switch conversation"
              className="max-w-[170px] truncate rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-700"
            >
              {conversations.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* Message area */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 bg-slate-50/40">
        {loadingInit ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-500 gap-2">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Loading…</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="space-y-4">
            <p className="text-xs text-slate-600 leading-relaxed">{t('chat.emptyWelcome')}</p>
            <div className="space-y-1.5">
              {Array.isArray(suggestions) &&
                suggestions.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={sending}
                    onClick={() => void submitText(q)}
                    className="w-full text-left px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 hover:border-navy-600 text-xs text-slate-800 transition-colors"
                  >
                    {q}
                  </button>
                ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap ${
                  msg.role === 'user'
                    ? 'bg-navy-900 text-white rounded-br-sm'
                    : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm'
                }`}
              >
                {msg.content}
              </div>
              {msg.role === 'assistant' && (
                <div className="mt-1.5 pl-1">
                  <TtsControls
                    compact
                    text={msg.content}
                    language={msg.language || language}
                    controlId={`chat-${msg.id}`}
                    state={tts.state}
                    activeId={tts.activeId}
                    provider={tts.provider}
                    voice={tts.voice}
                    speed={tts.speed}
                    error={tts.error}
                    onSpeak={(text, lang, id) => void tts.speak(text, lang, id)}
                    onPause={tts.pause}
                    onResume={() => void tts.resume()}
                    onStop={tts.stop}
                  />
                </div>
              )}
            </div>
          ))
        )}

        {sending && (
          <div className="flex items-center gap-2 text-xs text-slate-500 pl-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-navy-700" aria-hidden="true" />
            <span>{t('chat.thinking')}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800"
          >
            {error}
          </div>
        )}

        <div ref={endRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={handleFormSubmit}
        className="border-t border-slate-200 bg-white px-3 py-2.5 flex items-center gap-2 shrink-0"
      >
        <button
          type="button"
          onClick={toggleVoiceInput}
          title={listening ? t('chat.stopListening') : t('chat.voiceInput')}
          aria-label={listening ? t('chat.stopListening') : t('chat.voiceInput')}
          className={`p-2 rounded-lg border transition-colors shrink-0 ${
            listening
              ? 'bg-red-50 border-red-300 text-red-700'
              : 'bg-slate-50 border-slate-200 text-slate-600 hover:text-navy-900 hover:bg-slate-100'
          }`}
        >
          {listening ? (
            <MicOff className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Mic className="w-4 h-4" aria-hidden="true" />
          )}
        </button>

        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={sending}
          placeholder={t('chat.placeholder')}
          className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-navy-700 focus:outline-none"
        />

        <button
          type="submit"
          disabled={sending || !draft.trim()}
          aria-label={t('chat.send')}
          className="p-2 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-300 text-white transition-colors shrink-0"
        >
          <Send className="w-4 h-4" aria-hidden="true" />
        </button>
      </form>
    </section>
  );
}
