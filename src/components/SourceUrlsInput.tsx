import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link2, Plus, X } from 'lucide-react';

interface SourceUrlsInputProps {
  urls: string[];
  onChange: (urls: string[]) => void;
  disabled?: boolean;
  excludeUrl?: string;
  label?: string;
  helperText?: string;
  maxUrls?: number;
}

const DEFAULT_MAX_URLS = 5;

function normalizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function SourceUrlsInput({
  urls,
  onChange,
  disabled = false,
  excludeUrl,
  label,
  helperText,
  maxUrls = DEFAULT_MAX_URLS,
}: SourceUrlsInputProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);

  const atLimit = urls.length >= maxUrls;

  function handleAdd() {
    setInputError(null);
    const trimmed = draft.trim();
    if (!trimmed) return;

    if (atLimit) {
      setInputError(t('sourceUrls.maxReached', { max: maxUrls }));
      return;
    }

    const normalized = normalizeHttpUrl(trimmed);
    if (!normalized) {
      setInputError(t('sourceUrls.invalidUrl'));
      return;
    }

    const normalizedExclude = excludeUrl ? normalizeHttpUrl(excludeUrl) : null;
    if (normalizedExclude && normalized === normalizedExclude) {
      setInputError(t('sourceUrls.sameAsArticle'));
      return;
    }

    if (urls.includes(normalized)) {
      setInputError(t('sourceUrls.duplicate'));
      return;
    }

    onChange([...urls, normalized]);
    setDraft('');
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAdd();
    }
  }

  function handleRemove(target: string) {
    onChange(urls.filter((u) => u !== target));
    if (inputError) setInputError(null);
  }

  return (
    <div className="space-y-2.5 pt-2 border-t border-slate-100">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <label
          htmlFor="reference-source-url-input"
          className="text-sm font-semibold text-navy-900"
        >
          {label ?? t('sourceUrls.label')}{' '}
          <span className="font-normal text-slate-500">({t('sourceUrls.optional')})</span>
        </label>
        <span className="text-[11px] font-mono text-slate-500 tabular-nums">
          {urls.length} / {maxUrls}
        </span>
      </div>

      <p className="text-xs text-slate-500 leading-relaxed">
        {helperText ?? t('sourceUrls.helper')}
      </p>

      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Link2
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            id="reference-source-url-input"
            type="text"
            inputMode="url"
            autoComplete="off"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (inputError) setInputError(null);
            }}
            onKeyDown={handleKeyDown}
            disabled={disabled || atLimit}
            placeholder={t('sourceUrls.placeholder')}
            className="w-full rounded-lg border border-slate-300 bg-slate-50/40 pl-9 pr-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15 disabled:opacity-60"
          />
        </div>
        <button
          type="button"
          onClick={handleAdd}
          disabled={disabled || atLimit || !draft.trim()}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed text-xs font-semibold text-navy-900 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{t('sourceUrls.addButton')}</span>
        </button>
      </div>

      {inputError && (
        <p role="alert" className="text-xs text-red-700">
          {inputError}
        </p>
      )}

      {urls.length > 0 && (
        <ul className="space-y-1.5" aria-label={t('sourceUrls.addedListLabel')}>
          {urls.map((item) => (
            <li
              key={item}
              className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
            >
              <span className="text-xs font-mono text-slate-700 truncate">{item}</span>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => handleRemove(item)}
                  aria-label={t('sourceUrls.removeAria', { url: item })}
                  className="p-0.5 rounded text-slate-400 hover:text-red-700 hover:bg-red-50 transition-colors shrink-0"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
