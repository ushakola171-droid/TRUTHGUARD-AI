import { useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Image as ImageIcon, Search, Trash2, UploadCloud } from 'lucide-react';
import type { AppLanguage, VerificationReport } from '../../shared/types.ts';
import { formatFileSize, verifyImageClaim } from '../lib/api.ts';
import { SourceUrlsInput } from './SourceUrlsInput.tsx';
import { VerificationProgress } from './VerdictElements.tsx';

interface ImageAnalysisViewProps {
  language: AppLanguage;
  onReportCreated: (report: VerificationReport) => void;
}

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png']);
const ALLOWED_EXT_RE = /\.(jpe?g|png)$/i;
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB upload limit
const MAX_UPLOAD_DIMENSION = 1600;
const OPTIMIZE_BYTES_THRESHOLD = 1.5 * 1024 * 1024; // Resize/compress > 1.5 MB for fast AI analysis

interface SelectedImage {
  file: File;
  dataUrl: string;
  mimeType: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  optimizedSize: number;
}

function resolveDeclaredMime(file: File): 'image/jpeg' | 'image/png' | null {
  const lower = (file.type || '').toLowerCase();
  if (lower === 'image/png') return 'image/png';
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'image/jpeg';
  // Fallback to extension when browser omits file.type (common on drag-and-drop or mobile)
  if (ALLOWED_EXT_RE.test(file.name)) {
    return /\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg';
  }
  return null;
}

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.floor((base64.length * 3) / 4);
}

function optimizeImageForAnalysis(
  img: HTMLImageElement,
  originalDataUrl: string,
  originalSize: number,
  originalMime: 'image/jpeg' | 'image/png'
): { dataUrl: string; mimeType: 'image/jpeg' | 'image/png'; sizeBytes: number } {
  const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
  const needsResize = maxDim > MAX_UPLOAD_DIMENSION || originalSize > OPTIMIZE_BYTES_THRESHOLD;
  if (!needsResize || !img.naturalWidth || !img.naturalHeight) {
    return { dataUrl: originalDataUrl, mimeType: originalMime, sizeBytes: originalSize };
  }

  try {
    const scale = maxDim > MAX_UPLOAD_DIMENSION ? MAX_UPLOAD_DIMENSION / maxDim : 1;
    const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
    const targetH = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { dataUrl: originalDataUrl, mimeType: originalMime, sizeBytes: originalSize };
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Encode oversized images as high-quality JPEG (smaller & faster for Gemini Vision)
    const compressedUrl = canvas.toDataURL('image/jpeg', 0.86);
    const compressedSize = estimateDataUrlBytes(compressedUrl);
    if (compressedSize > 0 && compressedSize < originalSize) {
      return { dataUrl: compressedUrl, mimeType: 'image/jpeg', sizeBytes: compressedSize };
    }
  } catch {
    // Fall back to original image if canvas export fails
  }
  return { dataUrl: originalDataUrl, mimeType: originalMime, sizeBytes: originalSize };
}

export function ImageAnalysisView({ language, onReportCreated }: ImageAnalysisViewProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<SelectedImage | null>(null);
  const [caption, setCaption] = useState('');
  const [sourceUrls, setSourceUrls] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function loadImageFile(file: File) {
    setError(null);
    const resolvedMime = resolveDeclaredMime(file);
    if (!resolvedMime || (file.type && !ALLOWED_TYPES.has(file.type.toLowerCase()))) {
      setError('Please upload a JPG, JPEG, or PNG image file.');
      return;
    }
    if (file.size === 0) {
      setError('The selected image file is empty. Please choose another image.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setError('Image file exceeds the 10 MB limit. Please choose a smaller file.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        setError('Could not read the selected image file.');
        return;
      }
      const img = new window.Image();
      img.onload = () => {
        const optimized = optimizeImageForAnalysis(img, dataUrl, file.size, resolvedMime);
        setSelected({
          file,
          dataUrl: optimized.dataUrl,
          mimeType: optimized.mimeType,
          width: img.naturalWidth,
          height: img.naturalHeight,
          optimizedSize: optimized.sizeBytes,
        });
      };
      img.onerror = () => {
        setError('The selected file does not appear to be a valid image.');
      };
      img.src = dataUrl;
    };
    reader.onerror = () => {
      setError('Failed to read the image file.');
    };
    reader.readAsDataURL(file);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) loadImageFile(file);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!selected) {
      setError('Please select a JPG, JPEG, or PNG image first.');
      return;
    }

    setLoading(true);
    try {
      const validSourceUrls = sourceUrls.map((u) => u.trim()).filter(Boolean);
      const report = await verifyImageClaim({
        imageDataUrl: selected.dataUrl,
        fileName: selected.file.name || 'uploaded-image.jpg',
        mimeType: selected.mimeType,
        caption: caption.trim() || undefined,
        width: selected.width > 0 ? selected.width : undefined,
        height: selected.height > 0 ? selected.height : undefined,
        language,
        sourceUrls: validSourceUrls.length > 0 ? validSourceUrls : undefined,
      });
      onReportCreated(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete image verification.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-tg-in">
      <div>
        <h1 className="font-display text-2xl font-bold text-navy-900 tracking-tight">
          {t('imageModule.title')}
        </h1>
        <p className="mt-1.5 text-sm text-slate-600 max-w-2xl leading-relaxed">
          {t('imageModule.subtitle')}
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,.jpg,.jpeg,.png"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) loadImageFile(file);
            e.target.value = '';
          }}
          className="sr-only"
          aria-label="Upload image file"
        />

        {!selected ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`border-2 border-dashed rounded-xl px-6 py-12 text-center cursor-pointer transition-colors ${
              dragging
                ? 'border-navy-700 bg-navy-900/5'
                : 'border-slate-300 hover:border-navy-600 bg-slate-50/50'
            }`}
          >
            <UploadCloud className="w-9 h-9 text-slate-400 mx-auto mb-3" aria-hidden="true" />
            <p className="text-sm font-semibold text-navy-900">
              Drop an image here, or click to browse
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Supports JPG, JPEG, and PNG · Maximum 10 MB · Files are analyzed in memory and not stored on disk
            </p>
          </div>
        ) : (
          <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50">
            <div className="relative bg-slate-900/95 flex items-center justify-center max-h-96 overflow-hidden">
              <img
                src={selected.dataUrl}
                alt="Preview of uploaded image for verification"
                className="max-h-96 w-auto object-contain"
              />
            </div>
            <div className="px-4 py-3 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <ImageIcon className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {selected.file.name}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {selected.width}×{selected.height}px · {formatFileSize(selected.file.size)} ·{' '}
                    {selected.mimeType.replace('image/', '').toUpperCase()}
                    {selected.optimizedSize < selected.file.size * 0.9
                      ? ` (optimized to ${formatFileSize(selected.optimizedSize)})`
                      : ''}
                  </p>
                </div>
              </div>
              {!loading && (
                <button
                  type="button"
                  onClick={() => {
                    setSelected(null);
                    setError(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-red-700 hover:bg-red-50 transition-colors whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Remove</span>
                </button>
              )}
            </div>
          </div>
        )}

        <div>
          <label htmlFor="image-caption-input" className="block text-sm font-semibold text-navy-900 mb-1.5">
            Accompanying caption or claim <span className="font-normal text-slate-500">(optional)</span>
          </label>
          <textarea
            id="image-caption-input"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            maxLength={4000}
            rows={3}
            disabled={loading}
            placeholder="Paste the caption, headline, or claim shared alongside this image to test for context mismatches..."
            className="w-full rounded-xl border border-slate-300 bg-slate-50/40 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15 disabled:opacity-60 resize-y"
          />
        </div>

        <SourceUrlsInput
          urls={sourceUrls}
          onChange={setSourceUrls}
          disabled={loading}
          helperText="Optional: leave blank to analyze the image directly. Add up to 5 public article or official URLs only if you want extra reference sources checked alongside free news search."
        />

        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
          <p className="text-xs text-slate-500 max-w-md">
            Visual analysis does not claim an image is AI-generated or digitally manipulated without sufficient forensic evidence.
          </p>
          <button
            type="submit"
            disabled={loading || !selected}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Search className="w-4 h-4" aria-hidden="true" />
            <span>{loading ? t('imageModule.analyzing') : t('imageModule.analyze')}</span>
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
          title="Running multimodal image verification"
          steps={[
            'Examining visible scene contents, landmarks, and legible text (OCR)',
            'Searching free news sources (GDELT, Google News RSS, Trusted RSS, Wikipedia)',
            'Comparing observed image details and caption against retrieved evidence',
          ]}
        />
      )}
    </div>
  );
}
