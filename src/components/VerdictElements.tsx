import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Film,
  Globe,
  HelpCircle,
  Image as ImageIcon,
  XCircle,
} from 'lucide-react';
import { VERDICT_META, type InputType, type Verdict } from '../../shared/types.ts';

export function VerdictIcon({
  verdict,
  className = 'w-4 h-4',
}: {
  verdict: Verdict;
  className?: string;
}) {
  switch (verdict) {
    case 'SUPPORTED':
      return <CheckCircle2 className={className} aria-hidden="true" />;
    case 'MISLEADING':
      return <AlertTriangle className={className} aria-hidden="true" />;
    case 'FALSE':
      return <XCircle className={className} aria-hidden="true" />;
    case 'UNVERIFIED':
      return <HelpCircle className={className} aria-hidden="true" />;
  }
}

export function VerdictMark({
  verdict,
  size = 'sm',
}: {
  verdict: Verdict;
  size?: 'sm' | 'md' | 'lg';
}) {
  const { t } = useTranslation();
  const meta = VERDICT_META[verdict];
  const sizeClass =
    size === 'lg'
      ? 'text-lg font-bold gap-2'
      : size === 'md'
        ? 'text-sm font-semibold gap-1.5'
        : 'text-xs font-semibold gap-1.5';
  const iconClass = size === 'lg' ? 'w-5 h-5' : size === 'md' ? 'w-4 h-4' : 'w-3.5 h-3.5';

  return (
    <span className={`inline-flex items-center whitespace-nowrap shrink-0 ${meta.textClass} ${sizeClass}`}>
      <VerdictIcon verdict={verdict} className={iconClass} />
      <span>{t(`verdict.${verdict}`)}</span>
    </span>
  );
}

export function InputTypeIcon({
  type,
  className = 'w-4 h-4',
}: {
  type: InputType;
  className?: string;
}) {
  switch (type) {
    case 'text':
      return <FileText className={className} aria-hidden="true" />;
    case 'image':
      return <ImageIcon className={className} aria-hidden="true" />;
    case 'video':
      return <Film className={className} aria-hidden="true" />;
    case 'url':
      return <Globe className={className} aria-hidden="true" />;
  }
}

export function InputTypeMark({ type }: { type: InputType }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap shrink-0">
      <InputTypeIcon type={type} className="w-3.5 h-3.5 text-slate-500" />
      <span>{t(`inputType.${type}`)}</span>
    </span>
  );
}

export function VerificationProgress({
  title,
  steps,
}: {
  title: string;
  steps: string[];
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-white border border-slate-200 rounded-xl p-6 animate-tg-in"
    >
      <div className="flex items-center justify-between gap-4 mb-3">
        <h3 className="text-sm font-semibold text-navy-900">{title}</h3>
        <span className="text-xs font-mono text-slate-500 whitespace-nowrap shrink-0">
          Analyzing evidence
        </span>
      </div>
      <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden mb-4">
        <div className="h-full w-1/3 bg-navy-700 rounded-full animate-tg-progress" />
      </div>
      <ul className="space-y-1.5">
        {steps.map((step, index) => (
          <li key={step} className="text-xs text-slate-600 flex items-center gap-2">
            <span className="font-mono text-slate-400 tabular-nums">0{index + 1}.</span>
            <span>{step}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BrandLogoMark({ className = 'w-7 h-7' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M16 2.5L4.5 7V15.4C4.5 22.4 9.4 28.4 16 30C22.6 28.4 27.5 22.4 27.5 15.4V7L16 2.5Z"
        fill="#1E3A6D"
        stroke="#60A5FA"
        strokeWidth="1.5"
      />
      <path
        d="M11.2 16.2L14.5 19.5L21 12.6"
        stroke="#FFFFFF"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
