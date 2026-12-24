import { useCallback, useEffect, useRef, useState } from 'react';
import { LANGUAGE_OPTIONS, type AppLanguage, type GeminiTtsVoiceId } from '../../shared/types.ts';
import { requestTtsAudio } from './api.ts';

export type TtsState = 'idle' | 'loading' | 'playing' | 'paused';
export type TtsProvider = 'gemini_tts' | 'browser';

function getBcp47(language: AppLanguage): string {
  return LANGUAGE_OPTIONS.find((l) => l.code === language)?.bcp47 ?? 'en-US';
}

export function useTextToSpeech(defaultVoice: GeminiTtsVoiceId = 'Kore', defaultSpeed = 1.0) {
  const [state, setState] = useState<TtsState>('idle');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [provider, setProvider] = useState<TtsProvider | null>(null);
  const [voice, setVoice] = useState<GeminiTtsVoiceId>(defaultVoice);
  const [speed, setSpeed] = useState<number>(defaultSpeed);
  const [error, setError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);

  useEffect(() => {
    setVoice(defaultVoice);
  }, [defaultVoice]);

  useEffect(() => {
    setSpeed(defaultSpeed);
    if (audioRef.current) {
      audioRef.current.playbackRate = defaultSpeed;
    }
  }, [defaultSpeed]);

  const stop = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.src = '';
      audioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore synthesis cancel errors
      }
    }
    utteranceRef.current = null;
    setState('idle');
    setActiveId(null);
    setProvider(null);
  }, []);

  useEffect(() => {
    return () => stop();
  }, [stop]);

  const speakWithBrowserFallback = useCallback(
    (text: string, language: AppLanguage, id: string, rate: number) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        setError('Text-to-Speech is not supported in this browser.');
        setState('idle');
        setActiveId(null);
        return;
      }

      const synth = window.speechSynthesis;
      synth.cancel();

      const cleanText = text.replace(/\s+/g, ' ').trim().slice(0, 3000);
      const utterance = new SpeechSynthesisUtterance(cleanText);
      const targetTag = getBcp47(language);
      const langPrefix = targetTag.split('-')[0].toLowerCase();
      utterance.lang = targetTag;
      utterance.rate = Math.max(0.7, Math.min(1.6, rate));

      const voices = synth.getVoices();
      const matchedVoice =
        voices.find((v) => v.lang.toLowerCase() === targetTag.toLowerCase()) ||
        voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
      if (matchedVoice) {
        utterance.voice = matchedVoice;
      }

      utterance.onstart = () => {
        setState('playing');
        setProvider('browser');
      };
      utterance.onpause = () => setState('paused');
      utterance.onresume = () => setState('playing');
      utterance.onend = () => {
        setState('idle');
        setActiveId(null);
        utteranceRef.current = null;
      };
      utterance.onerror = () => {
        setError('Browser speech playback failed or the selected language voice is unavailable.');
        setState('idle');
        setActiveId(null);
        utteranceRef.current = null;
      };

      utteranceRef.current = utterance;
      setActiveId(id);
      setProvider('browser');
      setState('playing');
      synth.speak(utterance);
    },
    []
  );

  const speak = useCallback(
    async (text: string, language: AppLanguage, id = 'default', opts?: { voice?: GeminiTtsVoiceId; speed?: number }) => {
      const clean = text.trim();
      if (!clean) return;

      stop();
      setError(null);
      setActiveId(id);
      setState('loading');

      const effectiveVoice = opts?.voice ?? voice;
      const effectiveSpeed = opts?.speed ?? speed;

      try {
        const result = await requestTtsAudio({
          text: clean,
          language,
          voice: effectiveVoice,
          speakingRate: effectiveSpeed,
        });

        const audio = new Audio(`data:${result.mimeType};base64,${result.audioBase64}`);
        audio.playbackRate = Math.max(0.7, Math.min(1.6, effectiveSpeed));
        audio.onended = () => {
          setState('idle');
          setActiveId(null);
          audioRef.current = null;
        };
        audio.onerror = () => {
          audioRef.current = null;
          speakWithBrowserFallback(clean, language, id, effectiveSpeed);
        };

        audioRef.current = audio;
        setProvider(result.provider);
        setState('playing');
        await audio.play();
      } catch {
        // Gracefully fall back to browser SpeechSynthesis when server TTS is unavailable/quota-limited
        speakWithBrowserFallback(clean, language, id, effectiveSpeed);
      }
    },
    [stop, voice, speed, speakWithBrowserFallback]
  );

  const pause = useCallback(() => {
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
      setState('paused');
      return;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.speaking) {
      window.speechSynthesis.pause();
      setState('paused');
    }
  }, []);

  const resume = useCallback(async () => {
    if (audioRef.current && audioRef.current.paused) {
      try {
        await audioRef.current.play();
        setState('playing');
      } catch {
        setState('idle');
      }
      return;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
      setState('playing');
    }
  }, []);

  return {
    state,
    activeId,
    provider,
    voice,
    setVoice,
    speed,
    setSpeed,
    error,
    speak,
    pause,
    resume,
    stop,
  };
}
