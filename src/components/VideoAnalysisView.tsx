import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Film, Search, Trash2, UploadCloud } from 'lucide-react';
import type { AppLanguage, VerificationReport } from '../../shared/types.ts';
import { formatDuration, formatFileSize, verifyVideoClaim } from '../lib/api.ts';
import { SourceUrlsInput } from './SourceUrlsInput.tsx';
import { VerificationProgress } from './VerdictElements.tsx';

interface VideoAnalysisViewProps {
  language: AppLanguage;
  onReportCreated: (report: VerificationReport) => void;
}

const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const VIDEO_EXT_TO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};
const MAX_VIDEO_FILE_BYTES = 50 * 1024 * 1024; // 50 MB max local selection
const MAX_VIDEO_DURATION_SEC = 180; // 3 minutes max video duration
const INLINE_AUDIO_THRESHOLD_BYTES = 4 * 1024 * 1024; // 4 MB fast threshold for inline full video+audio
const MAX_INLINE_VIDEO_DURATION_SEC = 60; // Send full inline video only for clips <= 60s
const TARGET_FRAME_COUNT = 4;
const FRAME_MAX_DIM = 640;
const FRAME_JPEG_QUALITY = 0.72;
const METADATA_TIMEOUT_MS = 10_000;
const SEEK_TIMEOUT_MS = 4_000;
const TOTAL_EXTRACTION_TIMEOUT_MS = 18_000;

interface ExtractedFrame {
  dataUrl: string;
  timestampSec: number;
}

interface PreparedVideo {
  file: File;
  mimeType: string;
  durationSec: number;
  width: number;
  height: number;
  frames: ExtractedFrame[];
  videoDataUrl?: string;
}

function resolveVideoMimeType(file: File): string | null {
  const normalized = (file.type || '').toLowerCase().split(';')[0].trim();
  if (ALLOWED_VIDEO_TYPES.has(normalized)) return normalized;
  const lowerName = file.name.toLowerCase();
  for (const [ext, mime] of Object.entries(VIDEO_EXT_TO_MIME)) {
    if (lowerName.endsWith(ext)) return mime;
  }
  return null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read video data.'));
    };
    reader.onerror = () => reject(new Error('Failed to read video file.'));
    reader.readAsDataURL(file);
  });
}

function extractFramesFromVideo(
  file: File,
  onProgress?: (label: string) => void
): Promise<{
  durationSec: number;
  width: number;
  height: number;
  frames: ExtractedFrame[];
}> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.src = objectUrl;

    let settled = false;
    let metadataTimer: ReturnType<typeof setTimeout> | undefined;
    let totalTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (metadataTimer) clearTimeout(metadataTimer);
      if (totalTimer) clearTimeout(totalTimer);
      video.onerror = null;
      video.onloadedmetadata = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };

    const succeed = (result: {
      durationSec: number;
      width: number;
      height: number;
      frames: ExtractedFrame[];
    }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    metadataTimer = setTimeout(() => {
      fail('Timed out loading video metadata. The file may be corrupted or use an unsupported codec.');
    }, METADATA_TIMEOUT_MS);

    totalTimer = setTimeout(() => {
      fail('Frame extraction timed out. Try a shorter or smaller MP4/WebM clip.');
    }, TOTAL_EXTRACTION_TIMEOUT_MS);

    video.onerror = () =>
      fail('Could not decode this video format in the browser. Try an H.264 MP4 or WebM file.');

    video.onloadedmetadata = async () => {
      if (metadataTimer) clearTimeout(metadataTimer);
      try {
        const rawDuration = video.duration;
        if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
          fail('Could not determine video duration. Please try a different MP4 or WebM file.');
          return;
        }
        if (rawDuration > MAX_VIDEO_DURATION_SEC) {
          fail(
            `Video is ${formatDuration(rawDuration)} long, exceeding the 3-minute (${MAX_VIDEO_DURATION_SEC}s) limit. Please trim the clip and try again.`
          );
          return;
        }

        const durationSec = rawDuration;
        const width = video.videoWidth || 640;
        const height = video.videoHeight || 360;

        const scale = Math.min(1, FRAME_MAX_DIM / Math.max(width, height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          fail('Unable to initialize canvas for video frame extraction.');
          return;
        }

        const count = durationSec < 2.5 ? 2 : durationSec < 6 ? 3 : TARGET_FRAME_COUNT;
        const timestamps: number[] = [];
        for (let i = 0; i < count; i += 1) {
          const frac = 0.08 + (i / (count - 1)) * 0.84;
          timestamps.push(Math.min(Math.max(0, durationSec - 0.05), Math.max(0, durationSec * frac)));
        }

        const frames: ExtractedFrame[] = [];
        for (let i = 0; i < timestamps.length; i += 1) {
          if (settled) return;
          const ts = timestamps[i];
          onProgress?.(`Extracting frame ${i + 1} of ${timestamps.length}…`);

          await new Promise<void>((resSeek, rejSeek) => {
            const seekTimer = setTimeout(() => {
              video.removeEventListener('seeked', onSeeked);
              video.removeEventListener('error', onSeekErr);
              rejSeek(new Error('Seeking video frame timed out.'));
            }, SEEK_TIMEOUT_MS);

            const onSeeked = () => {
              clearTimeout(seekTimer);
              video.removeEventListener('seeked', onSeeked);
              video.removeEventListener('error', onSeekErr);
              resSeek();
            };
            const onSeekErr = () => {
              clearTimeout(seekTimer);
              video.removeEventListener('seeked', onSeeked);
              video.removeEventListener('error', onSeekErr);
              rejSeek(new Error('Failed while seeking video frames.'));
            };
            video.addEventListener('seeked', onSeeked);
            video.addEventListener('error', onSeekErr);
            video.currentTime = ts;
          }).catch(() => {
            // If a single frame seek times out after we already have at least one frame, continue gracefully
            if (frames.length === 0 && i === timestamps.length - 1) {
              throw new Error('Could not extract any playable frames from this video.');
            }
          });

          try {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/jpeg', FRAME_JPEG_QUALITY);
            if (dataUrl.startsWith('data:image/jpeg;base64,')) {
              frames.push({ dataUrl, timestampSec: ts });
            }
          } catch {
            // Skip unreadable frame if others succeed
          }
        }

        if (frames.length === 0) {
          fail('Could not extract any playable frames from this video. Try re-encoding as MP4.');
          return;
        }

        succeed({ durationSec, width, height, frames });
      } catch (err) {
        fail(err instanceof Error ? err.message : 'Unable to extract video frames.');
      }
    };
  });
}

export function VideoAnalysisView({ language, onReportCreated }: VideoAnalysisViewProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [prepared, setPrepared] = useState<PreparedVideo | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState<string>('Reading video metadata…');
  const [claim, setClaim] = useState('');
  const [sourceUrls, setSourceUrls] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!prepared) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(prepared.file);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [prepared]);

  async function handleFileSelect(file: File) {
    setError(null);
    setPrepared(null);

    if (file.size <= 0) {
      setError('The selected video file is empty. Please choose a valid clip.');
      return;
    }

    const mimeType = resolveVideoMimeType(file);
    if (!mimeType) {
      setError('Please upload an MP4, WebM, or MOV video file.');
      return;
    }
    if (file.size > MAX_VIDEO_FILE_BYTES) {
      setError('Video file exceeds the 50 MB limit. Please upload a shorter or compressed clip.');
      return;
    }

    setExtracting(true);
    setExtractProgress('Reading video metadata…');
    try {
      const extracted = await extractFramesFromVideo(file, (label) => setExtractProgress(label));
      let videoDataUrl: string | undefined;
      if (
        file.size <= INLINE_AUDIO_THRESHOLD_BYTES &&
        extracted.durationSec <= MAX_INLINE_VIDEO_DURATION_SEC
      ) {
        setExtractProgress('Preparing compact video + audio clip…');
        videoDataUrl = await readFileAsDataUrl(file);
      }
      setPrepared({
        file,
        mimeType,
        durationSec: extracted.durationSec,
        width: extracted.width,
        height: extracted.height,
        frames: extracted.frames,
        videoDataUrl,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process the uploaded video.');
    } finally {
      setExtracting(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFileSelect(file);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!prepared) {
      setError('Please upload a video file first.');
      return;
    }

    const cleanUrls = sourceUrls.map((u) => u.trim()).filter(Boolean);

    setLoading(true);
    try {
      const report = await verifyVideoClaim({
        frames: prepared.frames,
        videoDataUrl: prepared.videoDataUrl,
        videoMimeType: prepared.videoDataUrl ? prepared.mimeType : undefined,
        fileName: prepared.file.name,
        fileSize: prepared.file.size,
        durationSec: prepared.durationSec,
        resolution: `${prepared.width}×${prepared.height}`,
        claim: claim.trim() || undefined,
        language,
        sourceUrls: cleanUrls.length > 0 ? cleanUrls : undefined,
      });
      onReportCreated(report);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to complete video verification.';
      setError(
        /timed out|504/i.test(msg)
          ? 'Video verification took too long and timed out. Please retry, or try a shorter clip (under 60 seconds) without extra source URLs.'
          : msg
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-tg-in">
      <div>
        <h1 className="font-display text-2xl font-bold text-navy-900 tracking-tight">
          {t('videoModule.title')}
        </h1>
        <p className="mt-1.5 text-sm text-slate-600 max-w-2xl leading-relaxed">
          {t('videoModule.subtitle')}
        </p>
      </div>

      <form
        noValidate
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleFileSelect(file);
            e.target.value = '';
          }}
          className="sr-only"
          aria-label="Upload video file"
        />

        {!prepared && !extracting && (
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
              Drop a video clip here, or click to browse
            </p>
            <p className="mt-1 text-xs text-slate-500">
              MP4, WebM, MOV · Up to 50 MB &amp; 3 minutes · Fast keyframe mode for larger clips; audio included for clips ≤ 4 MB &amp; 60s
            </p>
          </div>
        )}

        {extracting && (
          <div className="border border-slate-200 rounded-xl px-6 py-10 text-center bg-slate-50/60">
            <p className="text-sm font-semibold text-navy-900">{extractProgress}</p>
            <p className="mt-1 text-xs text-slate-500">
              Extracting lightweight keyframes locally in your browser to prevent upload timeouts.
            </p>
            <div className="mt-4 h-1.5 max-w-xs mx-auto bg-slate-200 rounded-full overflow-hidden">
              <div className="h-full w-1/3 bg-navy-700 rounded-full animate-tg-progress" />
            </div>
          </div>
        )}

        {prepared && (
          <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50">
            <div className="px-4 py-3 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Film className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {prepared.file.name}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {formatDuration(prepared.durationSec)} · {prepared.width}×{prepared.height} ·{' '}
                    {formatFileSize(prepared.file.size)} ·{' '}
                    {prepared.videoDataUrl ? 'Full video + audio (≤4 MB)' : 'Fast keyframes mode'}
                  </p>
                </div>
              </div>
              {!loading && (
                <button
                  type="button"
                  onClick={() => {
                    setPrepared(null);
                    setError(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-red-700 hover:bg-red-50 transition-colors whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Remove</span>
                </button>
              )}
            </div>

            {previewUrl && (
              <div className="bg-slate-950 border-b border-slate-200 flex items-center justify-center max-h-72 overflow-hidden">
                <video
                  src={previewUrl}
                  controls
                  playsInline
                  preload="metadata"
                  className="max-h-72 w-full object-contain"
                />
              </div>
            )}

            <div className="p-4">
              <p className="text-xs font-medium text-slate-600 mb-2.5">
                Extracted keyframes ({prepared.frames.length} compressed for fast analysis)
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {prepared.frames.map((frame, index) => (
                  <div
                    key={`${frame.timestampSec}-${index}`}
                    className="relative rounded-lg overflow-hidden border border-slate-200 bg-slate-900 aspect-video"
                  >
                    <img
                      src={frame.dataUrl}
                      alt={`Extracted video frame ${index + 1} at ${formatDuration(frame.timestampSec)}`}
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-navy-950/80 text-[10px] font-mono text-white tabular-nums">
                      {formatDuration(frame.timestampSec)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        <div>
          <label htmlFor="video-claim-input" className="block text-sm font-semibold text-navy-900 mb-1.5">
            Claim or context attached to this video <span className="font-normal text-slate-500">(optional)</span>
          </label>
          <textarea
            id="video-claim-input"
            value={claim}
            onChange={(e) => setClaim(e.target.value)}
            maxLength={4000}
            rows={3}
            disabled={loading}
            placeholder="Describe where/when this video is claimed to be filmed, or paste the accompanying post text..."
            className="w-full rounded-xl border border-slate-300 bg-slate-50/40 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/15 disabled:opacity-60 resize-y"
          />
        </div>

        <SourceUrlsInput
          urls={sourceUrls}
          onChange={setSourceUrls}
          disabled={loading}
          helperText="Completely optional — leave blank to verify this video directly using free news search without entering any URLs."
        />

        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
          <p className="text-xs text-slate-500 max-w-md">
            Videos are analyzed in memory without saving media files to the server. Claims of manipulation are never asserted without clear evidence.
          </p>
          <button
            type="submit"
            disabled={loading || extracting || !prepared}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Search className="w-4 h-4" aria-hidden="true" />
            <span>{loading ? t('videoModule.analyzing') : t('videoModule.analyze')}</span>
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
          title="Running multimodal video verification"
          steps={[
            prepared?.videoDataUrl
              ? 'Inspecting compact video clip, audio track, and keyframes (auto-falling back to keyframes if slow)'
              : 'Inspecting compressed keyframes and extracting claims, entities, and search queries',
            'Searching free news sources (GDELT, Google News RSS, Trusted RSS, Wikipedia)',
            'Comparing retrieved evidence and computing evidence-strength confidence',
          ]}
        />
      )}
    </div>
  );
}
