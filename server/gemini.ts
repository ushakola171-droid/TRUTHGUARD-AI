import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import type {
  AppLanguage,
  ChatMessage,
  EvidenceItem,
  ExtractedClaim,
  ExtractedEntities,
  GeminiTtsVoiceId,
  SourceLink,
  TtsSynthesisResponse,
  Verdict,
  VerificationReport,
} from '../shared/types.ts';
import {
  extractDomain,
  safelyFetchArticle,
  sanitizeHttpUrl,
  validateSafeExternalUrl,
  type FetchedArticleResult,
} from './security.ts';
import {
  buildFreeNewsPromptBlock,
  computeEvidenceConfidenceCeiling,
  getFreeNewsProvidersSummary,
  searchFreeNews,
} from './newsSearch.ts';

// Use fast, high-availability Free Tier model first (avoids 32s+ hangs on daily-limited models)
const PRIMARY_MODEL = 'gemini-3.5-flash-lite';
const SECONDARY_MODEL = 'gemini-helium';
const TTS_MODEL = 'gemini-3.8-flash-lite-tts';

// Quota guard, timeout & caching constants (free-tier friendly)
const SOFT_RPM_LIMIT = 15;
const RPM_WINDOW_MS = 60_000;
const GEMINI_CALL_TIMEOUT_MS = 15_000;             // Hard timeout per text Gemini API call
const GEMINI_MULTIMODAL_TIMEOUT_MS = 20_000;       // Extra breathing room for image/video vision calls
const DEFAULT_MODEL_COOLDOWN_MS = 30 * 60 * 1000;  // 30 min cooldown on daily/hard quota 429
const MAX_MODEL_COOLDOWN_MS = 60 * 60 * 1000;      // Cap parsed retry windows at 1 hr
const HARD_TTS_COOLDOWN_MS = 5 * 60 * 1000;        // 5 min before re-probing Gemini TTS
const CACHE_TTL_MS = 30 * 60 * 1000;               // 30 min cache TTL
const MAX_VERIFICATION_CACHE = 60;
const MAX_TTS_CACHE = 40;

type ReportDraft = Omit<VerificationReport, 'id' | 'createdAt'>;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const verificationCache = new Map<string, CacheEntry<ReportDraft>>();
const ttsCache = new Map<string, CacheEntry<TtsSynthesisResponse>>();
const inFlightVerifications = new Map<string, Promise<ReportDraft>>();
const recentApiCallTimestamps: number[] = [];
const modelCooldownUntil = new Map<string, number>();

let ttsCooldownUntil = 0;

function isModelOnCooldown(model: string, now = Date.now()): boolean {
  const until = modelCooldownUntil.get(model);
  if (!until) return false;
  if (now >= until) {
    modelCooldownUntil.delete(model);
    return false;
  }
  return true;
}

function parseCooldownDurationMs(error: unknown): number {
  const msg = error instanceof Error ? error.message : String(error);
  const hmsMatch = msg.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const hours = Number.parseInt(hmsMatch[1] || '0', 10);
    const mins = Number.parseInt(hmsMatch[2] || '0', 10);
    const secs = Number.parseFloat(hmsMatch[3] || '0');
    const totalMs = Math.round((hours * 3600 + mins * 60 + secs) * 1000);
    if (Number.isFinite(totalMs) && totalMs > 0) {
      return Math.min(MAX_MODEL_COOLDOWN_MS, Math.max(60_000, totalMs));
    }
  }
  return DEFAULT_MODEL_COOLDOWN_MS;
}

function recordModelCooldown(model: string, error: unknown): void {
  const durationMs = parseCooldownDurationMs(error);
  modelCooldownUntil.set(model, Date.now() + durationMs);
  console.warn(
    `[GEMINI_GUARD] Model "${model}" placed on cooldown for ${Math.round(durationMs / 1000)}s after quota limit.`
  );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${timeoutMs}ms`);
      err.name = 'AbortError';
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function pruneRollingRpmWindow(now = Date.now()): void {
  const cutoff = now - RPM_WINDOW_MS;
  while (recentApiCallTimestamps.length > 0 && recentApiCallTimestamps[0] < cutoff) {
    recentApiCallTimestamps.shift();
  }
}

function recordOutgoingApiCall(): void {
  const now = Date.now();
  pruneRollingRpmWindow(now);
  recentApiCallTimestamps.push(now);
}

export function getQuotaGuardStatus() {
  const now = Date.now();
  pruneRollingRpmWindow(now);
  const modelCooldowns: Record<string, number> = {};
  for (const [model, until] of modelCooldownUntil.entries()) {
    if (until > now) {
      modelCooldowns[model] = Math.ceil((until - now) / 1000);
    }
  }
  return {
    callsInLastMinute: recentApiCallTimestamps.length,
    softRpmLimit: SOFT_RPM_LIMIT,
    primaryModel: PRIMARY_MODEL,
    secondaryModel: SECONDARY_MODEL,
    modelCooldowns,
    groundingRemoved: true,
    groundingAvailable: false,
    groundingCooldownRemainingSec: 0,
    groundingLastReason: 'Paid Google Search Grounding disabled in favor of Free News Search',
    freeNewsSearch: getFreeNewsProvidersSummary(),
    ttsAvailable: now >= ttsCooldownUntil,
  };
}

function setBoundedCache<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, maxSize: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function getBoundedCache<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function hashCacheKey(parts: Array<string | number | undefined>): string {
  return crypto
    .createHash('sha256')
    .update(parts.map((p) => (p === undefined ? '' : String(p))).join('\u001f'))
    .digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorStatus(error: unknown): number | undefined {
  return (
    (error as { status?: number; statusCode?: number })?.status ??
    (error as { status?: number; statusCode?: number })?.statusCode
  );
}

function isRateLimitOrQuotaError(error: unknown): boolean {
  const status = getErrorStatus(error);
  const msg = error instanceof Error ? error.message : String(error);
  return (
    status === 429 ||
    /RESOURCE_EXHAUSTED|quota|rate limit|too many requests/i.test(msg)
  );
}

function isHardQuotaExhausted(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /exceeded your current quota|plan and billing|limit:\s*0|daily quota|billing details|per day|requests per day|retry in\s+\d+h/i.test(
    msg
  );
}

function isTimeoutOrAbortError(error: unknown): boolean {
  const status = getErrorStatus(error);
  const msg = error instanceof Error ? error.message : String(error);
  return (
    status === 504 ||
    (error instanceof Error && error.name === 'AbortError') ||
    /HTTP 504|timed out|ETIMEDOUT|aborted|deadline exceeded/i.test(msg)
  );
}

function isTransientError(error: unknown): boolean {
  if (isTimeoutOrAbortError(error)) return false; // Never retry HTTP 504 or timeouts indefinitely
  const status = getErrorStatus(error);
  const msg = error instanceof Error ? error.message : String(error);
  return (
    status === 503 ||
    status === 500 ||
    status === 502 ||
    /UNAVAILABLE|overloaded|ECONNRESET|fetch failed/i.test(msg)
  );
}

function extractRetryDelayMs(error: unknown, defaultMs: number): number {
  const msg = error instanceof Error ? error.message : String(error);
  const retrySecMatch = msg.match(/retry(?:\s*after|\s*in|\s*delay["']?\s*[:=]\s*["']?)?\s*(\d+(?:\.\d+)?)\s*s/i);
  if (retrySecMatch?.[1]) {
    const parsedMs = Math.round(Number.parseFloat(retrySecMatch[1]) * 1000);
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      return Math.min(8000, Math.max(500, parsedMs));
    }
  }
  return defaultMs;
}

async function waitForSoftRpmSlot(): Promise<void> {
  pruneRollingRpmWindow();
  if (recentApiCallTimestamps.length >= SOFT_RPM_LIMIT) {
    // Brief gentle pause to respect free-tier per-minute burst limits
    const oldest = recentApiCallTimestamps[0];
    const waitMs = Math.min(3500, Math.max(400, oldest + RPM_WINDOW_MS - Date.now() + 100));
    await sleep(waitMs);
  }
}

async function executeWithRetry<T>(
  operation: () => Promise<T>,
  options: {
    maxRetries?: number;
    baseDelayMs?: number;
    skipRetryOnHardQuota?: boolean;
  } = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? 2;
  const baseDelayMs = options.baseDelayMs ?? 1200;
  const skipRetryOnHardQuota = options.skipRetryOnHardQuota ?? true;

  let attempt = 0;
  while (true) {
    await waitForSoftRpmSlot();
    recordOutgoingApiCall();
    try {
      return await operation();
    } catch (error) {
      const rateLimited = isRateLimitOrQuotaError(error);
      const hardQuota = rateLimited && isHardQuotaExhausted(error);
      const timedOut = isTimeoutOrAbortError(error);
      const transient = isTransientError(error);

      // Never retry HTTP 504 / timeouts or hard daily quota exhaustion
      if (timedOut || (hardQuota && skipRetryOnHardQuota)) {
        throw error;
      }

      if (attempt >= maxRetries || (!rateLimited && !transient)) {
        throw error;
      }

      const expDelay = baseDelayMs * Math.pow(2, attempt);
      const jitter = Math.floor(Math.random() * 350);
      const delayMs = rateLimited
        ? extractRetryDelayMs(error, Math.min(4000, expDelay + jitter))
        : Math.min(3500, expDelay + jitter);

      attempt += 1;
      await sleep(delayMs);
    }
  }
}

async function withVerificationCache(
  cacheKey: string,
  producer: () => Promise<ReportDraft>
): Promise<ReportDraft> {
  const cached = getBoundedCache(verificationCache, cacheKey);
  if (cached) {
    // Re-run fresh if the previous cached result suffered a temporary failure across all search providers
    const shouldRefresh = cached.freeSearchMeta?.allProvidersFailed === true;
    if (!shouldRefresh) {
      return {
        ...cached,
        fromCache: true,
      };
    }
  }

  const inFlight = inFlightVerifications.get(cacheKey);
  if (inFlight) {
    const result = await inFlight;
    return {
      ...result,
      fromCache: true,
    };
  }

  const promise = producer()
    .then((result) => {
      setBoundedCache(verificationCache, cacheKey, result, MAX_VERIFICATION_CACHE);
      return result;
    })
    .finally(() => {
      inFlightVerifications.delete(cacheKey);
    });

  inFlightVerifications.set(cacheKey, promise);
  return promise;
}

export const ALL_FREE_PROVIDERS_FAILED_MESSAGE =
  'Free source search is temporarily unavailable. This claim could not be independently verified.';

const NO_EVIDENCE_CONFIDENCE_LABEL: Record<AppLanguage, string> = {
  en: 'No external sources · Unverified',
  te: 'బాహ్య ఆధారాలు లేవు · ధృవీకరించబడలేదు',
  hi: 'कोई बाहरी स्रोत नहीं · असत्यापित',
};

const ALL_FAILED_CONFIDENCE_LABEL: Record<AppLanguage, string> = {
  en: 'Free search unavailable · Unverified',
  te: 'ఉచిత శోధన అందుబాటులో లేదు · ధృవీకరించబడలేదు',
  hi: 'मुफ़्त खोज अनुपलब्ध · असत्यापित',
};

const FREE_SEARCH_SYSTEM_ADDENDUM = `
FREE NEWS SEARCH EVIDENCE RULES (NO PAID SEARCH GROUNDING):
- Evaluate claims strictly using ONLY the REAL retrieved articles from Free News Search (GDELT DOC API, Google News RSS, Trusted Publisher RSS Feeds, Wikipedia Reference) and any real fetched user-provided source excerpts included in the prompt.
- NEVER fabricate, invent, or cite any URL, article title, publisher, quote, or publication date that is not explicitly present in the provided prompt context.
- If no matching external articles or user-provided excerpts corroborate or refute a claim, classify it strictly as "UNVERIFIED" (NEVER mark a claim "FALSE" simply because no matching article was found).
- For every evidence item referencing a real source, copy the exact URL from the prompt context verbatim.`;

const NO_EXTERNAL_EVIDENCE_ADDENDUM = `
IMPORTANT — NO EXTERNAL ARTICLES RETRIEVED:
- External free news search returned no matching articles and no accessible user-provided source excerpts were supplied.
- Do NOT fabricate, invent, or guess any URLs, headlines, quotes, statistics, or citations.
- Set verdict strictly to "UNVERIFIED" (NEVER mark false just because no matching article was found).
- Set every extracted claim's assessment to "UNVERIFIED".
- Leave sourceUrl omitted on supportingEvidence and contradictingEvidence items.
- Keep confidence conservative (between 5 and 25).`;

export interface UserProvidedSource {
  url: string;
  finalUrl?: string;
  title: string;
  domain: string;
  textContent: string;
  excerpt: string;
  status: FetchedArticleResult['status'];
}

export async function fetchUserProvidedSources(
  rawUrls: string[] | undefined,
  excludeUrl?: string
): Promise<{
  normalizedUrls: string[];
  safeUrlsForContext: string[];
  sources: UserProvidedSource[];
  sourceLinks: SourceLink[];
  notes: string[];
}> {
  if (!rawUrls || rawUrls.length === 0) {
    return { normalizedUrls: [], safeUrlsForContext: [], sources: [], sourceLinks: [], notes: [] };
  }

  const excludedNorm = excludeUrl ? sanitizeHttpUrl(excludeUrl)?.toLowerCase() : null;
  const seen = new Set<string>();
  const candidates: string[] = [];

  for (const raw of rawUrls) {
    const clean = sanitizeHttpUrl(raw);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    if (excludedNorm && lower === excludedNorm) continue;
    seen.add(lower);
    candidates.push(clean);
    if (candidates.length >= 5) break;
  }

  const safeUrlsForContext: string[] = [];
  const sources: UserProvidedSource[] = [];
  const sourceLinks: SourceLink[] = [];
  const notes: string[] = [];

  await Promise.all(
    candidates.map(async (url) => {
      const check = await validateSafeExternalUrl(url);
      if (!check.ok) {
        notes.push(`Skipped source URL (${extractDomain(url)}): ${check.reason}`);
        return;
      }

      const safeUrl = check.url.toString();
      try {
        const fetched = await safelyFetchArticle(safeUrl);
        if (fetched.status === 'inaccessible' || !fetched.textContent.trim()) {
          // Track safe public URLs so Gemini's url_context fallback can try reading them natively
          safeUrlsForContext.push(safeUrl);
          notes.push(
            `Direct fetch could not read ${fetched.domain}${fetched.message ? ` — ${fetched.message}` : ''}`
          );
          return;
        }
        const finalUrl = fetched.finalUrl || safeUrl;
        const title = fetched.title?.trim() || `Source (${fetched.domain})`;
        sources.push({
          url: safeUrl,
          finalUrl,
          title,
          domain: fetched.domain,
          textContent: fetched.textContent.slice(0, 4500),
          excerpt: fetched.excerpt,
          status: fetched.status,
        });
        sourceLinks.push({
          title,
          url: finalUrl,
          domain: fetched.domain,
          origin: 'user_provided',
          accessType: 'user_provided',
        });
      } catch (err) {
        safeUrlsForContext.push(safeUrl);
        notes.push(
          `Direct fetch could not read ${extractDomain(url)}: ${err instanceof Error ? err.message : 'Unable to fetch page.'}`
        );
      }
    })
  );

  return { normalizedUrls: candidates, safeUrlsForContext, sources, sourceLinks, notes };
}

function buildUserSourcesPromptBlock(sources: UserProvidedSource[]): string {
  if (sources.length === 0) return '';
  const blocks = sources.map(
    (s, idx) =>
      `USER-PROVIDED SOURCE ${idx + 1}:\nTitle: ${s.title}\nURL: ${s.finalUrl || s.url}\nDomain: ${s.domain}\nExtracted Content:\n"""\n${s.textContent}\n"""`
  );
  return `\n\nUSER-PROVIDED REFERENCE SOURCES (REAL FETCHED CONTENT):\n${blocks.join('\n\n')}`.slice(
    0,
    18000
  );
}

function mergeSourceLinks(primary: SourceLink[], extra: SourceLink[]): SourceLink[] {
  const byUrl = new Map<string, SourceLink>();
  for (const s of [...primary, ...extra]) {
    if (!s?.url) continue;
    if (!byUrl.has(s.url)) {
      byUrl.set(s.url, s);
    }
  }
  return Array.from(byUrl.values()).slice(0, 20);
}

/**
 * Free-tier compatible structured JSON call — NEVER attaches paid Google Search Grounding.
 * Uses fast PRIMARY_MODEL (gemini-3.5-flash-lite) first, skips models on daily-quota cooldown,
 * enforces a strict per-call timeout, and never retries HTTP 504/timeouts.
 */
async function runFreeTierJsonInteraction(params: {
  systemInstruction: string;
  input: Parameters<typeof ai.interactions.create>[0]['input'];
  schema: Record<string, unknown>;
  required: string[];
  thinkingLevel?: 'minimal' | 'low' | 'medium';
  timeoutMs?: number;
  allowModelFallback?: boolean;
}): Promise<{ output_text?: string }> {
  const responseFormat = {
    type: 'text' as const,
    mime_type: 'application/json' as const,
    schema: {
      type: 'object' as const,
      properties: params.schema,
      required: params.required,
    },
  };

  const allowFallback = params.allowModelFallback ?? true;
  const modelPool = allowFallback ? [PRIMARY_MODEL, SECONDARY_MODEL] : [PRIMARY_MODEL];
  const candidates = modelPool.filter((m) => !isModelOnCooldown(m));
  if (candidates.length === 0) {
    throw new VerificationApiError(
      'Free-tier AI models are temporarily on quota cooldown (HTTP 429). Please wait a few minutes and try again.',
      429
    );
  }

  const effectiveTimeoutMs = params.timeoutMs ?? GEMINI_CALL_TIMEOUT_MS;
  let lastErr: unknown = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const model = candidates[i];
    const thinkingLevel = model === PRIMARY_MODEL ? (params.thinkingLevel ?? 'minimal') : 'low';
    try {
      return await executeWithRetry(
        () =>
          withTimeout(
            ai.interactions.create({
              model,
              system_instruction: params.systemInstruction,
              input: params.input,
              generation_config: { thinking_level: thinkingLevel },
              response_format: responseFormat,
              stream: false,
              store: false,
            }),
            effectiveTimeoutMs,
            `Gemini (${model})`
          ),
        { maxRetries: 1, baseDelayMs: 650, skipRetryOnHardQuota: true }
      );
    } catch (err) {
      lastErr = err;
      if (isRateLimitOrQuotaError(err) && isHardQuotaExhausted(err)) {
        recordModelCooldown(model, err);
      }
      const canFallback =
        i < candidates.length - 1 &&
        (isRateLimitOrQuotaError(err) || isTransientError(err) || isTimeoutOrAbortError(err));
      if (!canFallback) {
        throw err;
      }
    }
  }

  throw lastErr ?? new Error('Gemini request failed.');
}

function buildDeterministicStage1(fallbackText: string): {
  extractedClaims: string[];
  extractedEntities: ExtractedEntities;
  searchQueries: string[];
} {
  const cleaned = fallbackText.replace(/\s+/g, ' ').trim();
  const stopWords = new Set([
    'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'has', 'have',
    'this', 'that', 'with', 'from', 'they', 'been', 'were', 'said', 'will', 'what',
    'when', 'where', 'who', 'which', 'their', 'about', 'into', 'more', 'than',
    'video', 'image', 'shows', 'claim', 'claims', 'news', 'breaking', 'viral',
  ]);
  const keywords = Array.from(
    new Set(
      cleaned
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !stopWords.has(w.toLowerCase()))
    )
  ).slice(0, 8);
  const query = keywords.slice(0, 6).join(' ').slice(0, 120) || cleaned.slice(0, 100);
  return {
    extractedClaims: cleaned ? [cleaned.slice(0, 240)] : [],
    extractedEntities: {
      events: [],
      names: [],
      dates: [],
      locations: [],
      keywords,
    },
    searchQueries: query ? [query] : [],
  };
}

function buildSearchOnlyFallbackReport(params: {
  inputType: 'text' | 'image' | 'video' | 'url';
  title: string;
  inputSummary: string;
  originalInput: ReportDraft['originalInput'];
  sources: SourceLink[];
  freeSearchMeta: ReportDraft['freeSearchMeta'];
  sourceFetchNotes?: string[];
  modalityDetails: ReportDraft['modalityDetails'];
  extractedClaims: string[];
  extractedEntities?: ExtractedEntities;
  reason: string;
}): ReportDraft {
  const hasRealSources = params.sources.length > 0;
  return {
    inputType: params.inputType,
    title: params.title,
    inputSummary: params.inputSummary,
    originalInput: params.originalInput,
    verdict: 'UNVERIFIED',
    confidence: hasRealSources ? 30 : 10,
    confidenceLabel: 'Unverified — AI Analysis Unavailable',
    summary: hasRealSources
      ? `External news search returned ${params.sources.length} real article(s), but the AI comparison step could not finish (${params.reason}). The claim is marked UNVERIFIED.`
      : `Could not complete verification (${params.reason}). No fabricated evidence was generated; the claim is marked UNVERIFIED.`,
    explanation: hasRealSources
      ? `TRUTHGUARD AI retrieved real references from free news search providers, but automated AI comparison was interrupted (${params.reason}). Please review the linked sources directly or retry shortly.`
      : `Automated verification could not complete (${params.reason}) and no corroborating external articles were available. Rather than guessing or inventing sources, this result is safely marked UNVERIFIED.`,
    extractedClaims: params.extractedClaims.slice(0, 5).map((claim) => ({
      claim,
      assessment: 'UNVERIFIED' as const,
      reasoning: 'Automated AI comparison was temporarily unavailable.',
    })),
    extractedEntities: params.extractedEntities,
    misleadingStatements: [],
    supportingEvidence: [],
    contradictingEvidence: [],
    sources: params.sources,
    groundingUsed: hasRealSources,
    groundingUnavailableReason: `Partial result: ${params.reason}`,
    verificationMode: 'free_news_search',
    freeSearchMeta: params.freeSearchMeta,
    sourceFetchNotes: params.sourceFetchNotes,
    modalityDetails: params.modalityDetails,
  };
}

function buildSearchQueriesFromExtraction(params: {
  modelQueries?: string[];
  entities?: ExtractedEntities;
  claims?: string[];
  fallbackText?: string;
}): string[] {
  const out: string[] = [];
  const push = (raw: string | undefined) => {
    const clean = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (clean.length >= 3 && clean.length <= 140) {
      out.push(clean);
    }
  };

  for (const q of params.modelQueries ?? []) push(q);

  if (out.length === 0 && params.entities) {
    const parts = [
      ...params.entities.names.slice(0, 2),
      ...params.entities.events.slice(0, 2),
      ...params.entities.keywords.slice(0, 3),
    ];
    if (parts.length > 0) push(parts.join(' ').slice(0, 120));
  }

  if (out.length === 0 && params.claims && params.claims.length > 0) {
    push(params.claims[0].slice(0, 120));
  }

  if (out.length === 0 && params.fallbackText) {
    push(params.fallbackText.slice(0, 110));
  }

  return Array.from(new Set(out)).slice(0, 3);
}

const extractionQueriesSchema = z.array(z.string()).default([]);

function applyFreeSearchEvidenceGuard(params: {
  language: AppLanguage;
  verdict: Verdict;
  confidence: number;
  confidenceLabel?: string;
  explanation: string;
  extractedClaims: ExtractedClaim[];
  allProvidersFailed: boolean;
  externalSourcesCount: number;
  maxEvidenceConfidence: number;
  hasNoExternalEvidence: boolean;
}): {
  verdict: Verdict;
  confidence: number;
  confidenceLabel: string;
  explanation: string;
  extractedClaims: ExtractedClaim[];
  groundingUsed: boolean;
  groundingUnavailableReason?: string;
} {
  const trimmedExpl = params.explanation.trim();

  if (params.allProvidersFailed && params.externalSourcesCount === 0) {
    const explanation = trimmedExpl.includes(ALL_FREE_PROVIDERS_FAILED_MESSAGE)
      ? trimmedExpl
      : `${trimmedExpl}\n\n${ALL_FREE_PROVIDERS_FAILED_MESSAGE}`;
    return {
      verdict: 'UNVERIFIED',
      confidence: Math.min(Math.max(5, Math.round(params.confidence)), 25),
      confidenceLabel:
        ALL_FAILED_CONFIDENCE_LABEL[params.language] ?? ALL_FAILED_CONFIDENCE_LABEL.en,
      explanation,
      extractedClaims: params.extractedClaims.map((c) => ({ ...c, assessment: 'UNVERIFIED' })),
      groundingUsed: false,
      groundingUnavailableReason: 'free_search_unavailable',
    };
  }

  if (params.hasNoExternalEvidence || params.externalSourcesCount === 0) {
    const note =
      params.language === 'te'
        ? 'ఉచిత వార్తా శోధనలో ఈ వాదనకు సరిపోయే బాహ్య కథనాలు లభించలేదు. అందువల్ల దీనిని అబద్ధంగా గుర్తించకుండా "ధృవీకరించబడలేదు" (Unverified) గా ఉంచాము.'
        : params.language === 'hi'
          ? 'मुफ़्त समाचार खोज में इस दावे से मेल खाने वाले बाहरी लेख नहीं मिले। इसलिए इसे गलत मानने के बजाय "असत्यापित" (Unverified) चिह्नित किया गया है।'
          : 'No matching external articles were returned by free news search providers for this claim. Per verification standards, the claim is marked Unverified rather than False.';
    const explanation = trimmedExpl.includes('Unverified rather than False')
      ? trimmedExpl
      : `${trimmedExpl}\n\n${note}`;
    return {
      verdict: 'UNVERIFIED',
      confidence: Math.min(Math.max(5, Math.round(params.confidence)), Math.min(30, params.maxEvidenceConfidence)),
      confidenceLabel:
        NO_EVIDENCE_CONFIDENCE_LABEL[params.language] ?? NO_EVIDENCE_CONFIDENCE_LABEL.en,
      explanation,
      extractedClaims: params.extractedClaims.map((c) => ({ ...c, assessment: 'UNVERIFIED' })),
      groundingUsed: true,
    };
  }

  const capped = Math.min(Math.max(5, Math.round(params.confidence)), params.maxEvidenceConfidence);
  return {
    verdict: params.verdict,
    confidence: capped,
    confidenceLabel: normalizeConfidenceLabel(capped, params.confidenceLabel),
    explanation: trimmedExpl,
    extractedClaims: params.extractedClaims,
    groundingUsed: true,
  };
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Dedicated v1beta client for Gemini 3.8 TTS models
export const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const LANGUAGE_NAMES: Record<AppLanguage, string> = {
  en: 'English',
  te: 'Telugu (తెలుగు)',
  hi: 'Hindi (हिन्दी)',
};

const LANGUAGE_BCP47: Record<AppLanguage, string> = {
  en: 'en-US',
  te: 'te-IN',
  hi: 'hi-IN',
};

function buildLanguageInstruction(language: AppLanguage = 'en'): string {
  if (language === 'en') return 'Write all explanations, summaries, and reasoning in clear English.';
  return `Write the title, summary, explanation, confidenceLabel, misleadingStatements, evidence points, reasoning, and context notes in clear, natural ${LANGUAGE_NAMES[language]}. IMPORTANT: Preserve each original extracted claim text (extractedClaims[].claim) verbatim in its original submitted language, and NEVER translate URLs or source titles.`;
}

const verdictSchema = z.enum(['SUPPORTED', 'MISLEADING', 'FALSE', 'UNVERIFIED']);

const claimSchema = z.object({
  claim: z.string(),
  assessment: verdictSchema,
  reasoning: z.string(),
  contextNote: z.string().optional(),
});

const evidenceSchema = z.object({
  point: z.string(),
  sourceTitle: z.string().optional(),
  sourceUrl: z.string().optional(),
});

const entitiesSchema = z
  .object({
    events: z.array(z.string()).default([]),
    names: z.array(z.string()).default([]),
    dates: z.array(z.string()).default([]),
    locations: z.array(z.string()).default([]),
    keywords: z.array(z.string()).default([]),
  })
  .optional();

function normalizeEntities(raw?: ExtractedEntities): ExtractedEntities | undefined {
  if (!raw) return undefined;
  const clean = (arr: string[]) =>
    Array.from(new Set(arr.map((s) => s.trim()).filter(Boolean))).slice(0, 12);
  const result: ExtractedEntities = {
    events: clean(raw.events),
    names: clean(raw.names),
    dates: clean(raw.dates),
    locations: clean(raw.locations),
    keywords: clean(raw.keywords),
  };
  const total =
    result.events.length +
    result.names.length +
    result.dates.length +
    result.locations.length +
    result.keywords.length;
  return total > 0 ? result : undefined;
}

const baseResultSchema = z.object({
  title: z.string(),
  verdict: verdictSchema,
  confidence: z.number().min(0).max(100),
  confidenceLabel: z.string(),
  summary: z.string(),
  explanation: z.string(),
  extractedClaims: z.array(claimSchema).default([]),
  extractedEntities: entitiesSchema,
  misleadingStatements: z.array(z.string()).default([]),
  supportingEvidence: z.array(evidenceSchema).default([]),
  contradictingEvidence: z.array(evidenceSchema).default([]),
});

const imageAnalysisSchema = baseResultSchema.extend({
  visualDescription: z.string(),
  extractedText: z.array(z.string()).default([]),
  captionComparison: z.string(),
  misleadingContextIndicators: z.array(z.string()).default([]),
  forensicNote: z.string(),
});

const videoAnalysisSchema = baseResultSchema.extend({
  visibleObjectsAndEvents: z.array(z.string()).default([]),
  audioAndSpeechSummary: z.string(),
  contextComparison: z.string(),
  forensicNote: z.string(),
});

const urlAnalysisSchema = baseResultSchema.extend({
  articleTitle: z.string().optional(),
  authorOrOutlet: z.string().optional(),
  publishedDate: z.string().optional(),
});

const BASE_SYSTEM_INSTRUCTION = `You are TRUTHGUARD AI, an evidence-based fact verification and misinformation analysis engine.

Your core verification standards:
1. Classify claims strictly into one of four verdicts:
   - SUPPORTED (displayed as Verified): Credible, corroborated evidence directly substantiates the claim.
   - MISLEADING (displayed as Partially Verified): Contains accurate elements mixed with missing context, framing distortion, cherry-picked facts, outdated details presented as current, or exaggerated conclusions.
   - FALSE: Credible, authoritative evidence directly contradicts the core claim.
   - UNVERIFIED: Available reliable evidence is insufficient, ambiguous, or inaccessible to confirm or refute the claim.
2. NEVER invent, fabricate, or hallucinate sources, citations, statistics, quotes, URLs, or evidence.
3. Rely strictly on real retrieved Free News Search results (GDELT, Google News RSS, Trusted Publisher RSS, Wikipedia) and real fetched user-provided source excerpts before assigning SUPPORTED, MISLEADING, or FALSE.
4. If external evidence is insufficient or the claim cannot be reliably verified, you MUST return UNVERIFIED and explain what evidence is missing. Never mark a claim FALSE merely because no matching article was found.
5. Keep confidence estimates honest and calibrated to evidence strength (independent sources, credibility, relevance, and recency).
6. Maintain a neutral, analytical, journalistic tone—never sensational, partisan, or dismissive.
7. Return ONLY valid JSON matching the requested schema (no markdown prose outside the JSON object).`;

export class VerificationApiError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = 'VerificationApiError';
    this.statusCode = statusCode;
  }
}

function ensureApiKey(): void {
  if (!process.env.GEMINI_API_KEY || !process.env.GEMINI_API_KEY.trim()) {
    throw new VerificationApiError(
      'Gemini API key is not configured. Please verify your API key in Settings > Secrets.',
      503
    );
  }
}

function handleGeminiError(error: unknown): never {
  if (error instanceof VerificationApiError) {
    throw error;
  }

  const rawMessage = error instanceof Error ? error.message : String(error);
  const status = (error as { status?: number; statusCode?: number })?.status ??
    (error as { status?: number; statusCode?: number })?.statusCode;

  if (
    status === 403 ||
    /PERMISSION_DENIED|API_KEY_INVALID|invalid api key/i.test(rawMessage)
  ) {
    throw new VerificationApiError(
      'The Gemini API rejected the configured key. Please check your key in Settings > Secrets.',
      403
    );
  }

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMessage)) {
    const hardQuota = isHardQuotaExhausted(error);
    throw new VerificationApiError(
      hardQuota
        ? 'Free-tier API quota is temporarily reached (HTTP 429). Please wait a few minutes and try again. Basic features continue to work without paid billing.'
        : 'The AI service is temporarily busy due to a short-term rate limit (HTTP 429). Please wait about 30 seconds and try again.',
      429
    );
  }

  if (status === 404 || /NOT_FOUND/i.test(rawMessage)) {
    throw new VerificationApiError(
      'The requested Gemini model endpoint could not be reached. Please try again shortly.',
      502
    );
  }

  if (/timeout|aborted|ETIMEDOUT|ECONNRESET/i.test(rawMessage)) {
    throw new VerificationApiError(
      'Verification timed out while querying evidence sources. Please retry with a shorter input.',
      504
    );
  }

  throw new VerificationApiError(
    `Verification failed: ${rawMessage.slice(0, 260)}`,
    502
  );
}

// Paid Google Search Grounding step extraction removed — all citations now originate strictly
// from verified Free News Search providers (GDELT, RSS, Google News RSS, Wikipedia) and user-supplied URLs.

function parseJsonObjectFromOutput(rawText: string | undefined): unknown {
  if (!rawText || !rawText.trim()) {
    throw new VerificationApiError('Gemini returned an empty response. Please try again.', 502);
  }
  const trimmed = rawText.trim();
  const candidates: string[] = [trimmed];

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch?.[1]) candidates.unshift(fenceMatch[1].trim());

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try next candidate
    }
  }

  throw new VerificationApiError(
    'Unable to parse structured verification output from Gemini. Please try again.',
    502
  );
}

function reconcileEvidenceUrls(
  items: EvidenceItem[],
  groundedSources: SourceLink[]
): EvidenceItem[] {
  const allowedUrls = new Set(groundedSources.map((s) => s.url));
  return items.map((item) => {
    const clean = sanitizeHttpUrl(item.sourceUrl);
    if (clean && allowedUrls.has(clean)) {
      return { ...item, sourceUrl: clean };
    }
    // Never keep unverified/hallucinated URLs that did not come from real tool results
    return {
      point: item.point,
      sourceTitle: item.sourceTitle,
    };
  });
}

function normalizeConfidenceLabel(confidence: number, modelLabel?: string): string {
  if (modelLabel && modelLabel.trim().length >= 3 && modelLabel.trim().length <= 40) {
    return modelLabel.trim();
  }
  if (confidence >= 85) return 'High evidence certainty';
  if (confidence >= 60) return 'Moderate evidence certainty';
  if (confidence >= 35) return 'Limited evidence certainty';
  return 'Low evidence certainty';
}

const BASE_JSON_SCHEMA = {
  title: { type: 'string', description: 'Concise 4-10 word descriptive title summarizing the verified item.' },
  verdict: {
    type: 'string',
    enum: ['SUPPORTED', 'MISLEADING', 'FALSE', 'UNVERIFIED'],
  },
  confidence: {
    type: 'integer',
    description: 'Calibrated confidence percentage from 0 to 100 based on strength of grounded evidence.',
  },
  confidenceLabel: {
    type: 'string',
    description: 'Short label like High certainty, Moderate certainty, or Limited evidence.',
  },
  summary: {
    type: 'string',
    description: 'One concise paragraph (2-3 sentences) summarizing the overall verification finding.',
  },
  explanation: {
    type: 'string',
    description: 'Detailed neutral reasoning explaining why this verdict was assigned, comparing evidence across sources and noting gaps.',
  },
  extractedClaims: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        claim: { type: 'string' },
        assessment: { type: 'string', enum: ['SUPPORTED', 'MISLEADING', 'FALSE', 'UNVERIFIED'] },
        reasoning: { type: 'string' },
        contextNote: { type: 'string' },
      },
      required: ['claim', 'assessment', 'reasoning'],
    },
  },
  extractedEntities: {
    type: 'object',
    description: 'Key factual entities and search keywords extracted from the content.',
    properties: {
      events: { type: 'array', items: { type: 'string' }, description: 'Key events or incidents mentioned or shown.' },
      names: { type: 'array', items: { type: 'string' }, description: 'People, organizations, or official bodies mentioned.' },
      dates: { type: 'array', items: { type: 'string' }, description: 'Specific dates, years, or timeframes.' },
      locations: { type: 'array', items: { type: 'string' }, description: 'Cities, countries, landmarks, or places.' },
      keywords: { type: 'array', items: { type: 'string' }, description: 'Concise search keywords useful for verifying the claims.' },
    },
  },
  misleadingStatements: {
    type: 'array',
    items: { type: 'string' },
    description: 'Specific phrases or framing choices that omit context, exaggerate, or distort facts. Empty array if none.',
  },
  supportingEvidence: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        point: { type: 'string' },
        sourceTitle: { type: 'string' },
        sourceUrl: { type: 'string' },
      },
      required: ['point'],
    },
  },
  contradictingEvidence: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        point: { type: 'string' },
        sourceTitle: { type: 'string' },
        sourceUrl: { type: 'string' },
      },
      required: ['point'],
    },
  },
};

const stage1BaseSchema = z.object({
  extractedClaims: z.array(z.string()).default([]),
  extractedEntities: entitiesSchema,
  searchQueries: extractionQueriesSchema,
});

const stage1ImageSchema = stage1BaseSchema.extend({
  visualDescription: z.string(),
  extractedText: z.array(z.string()).default([]),
  captionComparison: z.string(),
  misleadingContextIndicators: z.array(z.string()).default([]),
  forensicNote: z.string(),
});

const stage1VideoSchema = stage1BaseSchema.extend({
  visibleObjectsAndEvents: z.array(z.string()).default([]),
  audioAndSpeechSummary: z.string(),
  contextComparison: z.string(),
  forensicNote: z.string(),
});

const ENTITIES_JSON_SCHEMA = {
  type: 'object',
  properties: {
    events: { type: 'array', items: { type: 'string' } },
    names: { type: 'array', items: { type: 'string' } },
    dates: { type: 'array', items: { type: 'string' } },
    locations: { type: 'array', items: { type: 'string' } },
    keywords: { type: 'array', items: { type: 'string' } },
  },
};

const STAGE1_BASE_JSON_SCHEMA = {
  extractedClaims: {
    type: 'array',
    items: { type: 'string' },
    description: 'Concise checkable factual claims identified in the content.',
  },
  extractedEntities: ENTITIES_JSON_SCHEMA,
  searchQueries: {
    type: 'array',
    items: { type: 'string' },
    description: '1 to 3 concise English news search queries (4-9 words each) to verify the core claims on free news APIs.',
  },
};

const BASE_REQUIRED_FIELDS = [
  'title',
  'verdict',
  'confidence',
  'confidenceLabel',
  'summary',
  'explanation',
  'extractedClaims',
  'extractedEntities',
  'misleadingStatements',
  'supportingEvidence',
  'contradictingEvidence',
];

function appendUserSourceProviderStatus(
  meta: VerificationReport['freeSearchMeta'],
  userSourceBundle: { sourceLinks: SourceLink[]; notes: string[] }
): VerificationReport['freeSearchMeta'] {
  if (!meta) return meta;
  if (userSourceBundle.sourceLinks.length === 0 && userSourceBundle.notes.length === 0) {
    return meta;
  }
  return {
    ...meta,
    providers: [
      ...meta.providers,
      {
        provider: 'user_provided',
        label: 'User-Provided Source URLs',
        status: userSourceBundle.sourceLinks.length > 0 ? 'ok' : 'empty',
        resultCount: userSourceBundle.sourceLinks.length,
        message: userSourceBundle.notes[0],
      },
    ],
  };
}

export async function verifyText(
  text: string,
  language: AppLanguage = 'en',
  sourceUrls?: string[]
): Promise<ReportDraft> {
  ensureApiKey();
  const cleanText = text.trim();
  const wordCount = cleanText.split(/\s+/).filter(Boolean).length;
  const normalizedKeyUrls = (sourceUrls ?? []).map((u) => u.trim().toLowerCase()).filter(Boolean).sort().join('|');
  const cacheKey = hashCacheKey(['text-v2', language, cleanText.toLowerCase(), normalizedKeyUrls]);

  return withVerificationCache(cacheKey, async () => {
    try {
      // Stage 1: Extract checkable claims, entities, and search queries (Free Tier Gemini, no search tool)
      const [stage1Outcome, userSourceBundle] = await Promise.all([
        runFreeTierJsonInteraction({
          systemInstruction: `You extract factual claims, entities (events, names, dates, locations, keywords), and concise news search queries for fact verification. Return ONLY valid JSON.`,
          input: `Analyze the following text and produce 1-3 concise English news search queries to verify its factual claims:\n\n"""\n${cleanText.slice(0, 6000)}\n"""`,
          schema: STAGE1_BASE_JSON_SCHEMA,
          required: ['extractedClaims', 'extractedEntities', 'searchQueries'],
          thinkingLevel: 'minimal',
        }).catch((err) => {
          console.warn(`[VERIFY_TEXT] Stage 1 fallback activated: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }),
        fetchUserProvidedSources(sourceUrls),
      ]);

      const stage1 = stage1Outcome
        ? stage1BaseSchema.parse(parseJsonObjectFromOutput(stage1Outcome.output_text))
        : buildDeterministicStage1(cleanText);
      const stage1Entities = normalizeEntities(stage1.extractedEntities);
      const queries = buildSearchQueriesFromExtraction({
        modelQueries: stage1.searchQueries,
        entities: stage1Entities,
        claims: stage1.extractedClaims,
        fallbackText: cleanText,
      });

      // Stage 2: Free External News Search (GDELT, Google News RSS, Trusted RSS Feeds, Wikipedia)
      const freeSearch = await searchFreeNews(queries, { language });
      const mergedSources = mergeSourceLinks(freeSearch.sourceLinks, userSourceBundle.sourceLinks);
      const externalEvidenceCount = mergedSources.length;
      const confidenceFactors = computeEvidenceConfidenceCeiling(
        mergedSources,
        freeSearch.articles,
        userSourceBundle.sourceLinks.length
      );
      const newsBlock = buildFreeNewsPromptBlock(freeSearch.articles);
      const userSourcesBlock = buildUserSourcesPromptBlock(userSourceBundle.sources);
      const hasExternalEvidence = externalEvidenceCount > 0;
      const freeSearchMeta = appendUserSourceProviderStatus(
        { ...freeSearch.meta, confidenceFactors },
        userSourceBundle
      );

      // Stage 3: Compare claims strictly against real retrieved evidence
      let finalInteraction: { output_text?: string };
      try {
        finalInteraction = await runFreeTierJsonInteraction({
          systemInstruction: `${BASE_SYSTEM_INSTRUCTION}

${buildLanguageInstruction(language)}

${hasExternalEvidence ? FREE_SEARCH_SYSTEM_ADDENDUM : NO_EXTERNAL_EVIDENCE_ADDENDUM}

Task: Analyze the submitted text for misinformation using ONLY the retrieved evidence excerpts below.
- Evidence strength ceiling: maximum confidence is ${confidenceFactors.maxEvidenceConfidence}%.`,
          input: `SUBMITTED TEXT:\n"""\n${cleanText}\n"""\n\nEXTRACTED CLAIMS:\n${stage1.extractedClaims.map((c, i) => `${i + 1}. ${c}`).join('\n') || 'None extracted'}${newsBlock}${userSourcesBlock}`,
          schema: BASE_JSON_SCHEMA,
          required: BASE_REQUIRED_FIELDS,
          thinkingLevel: 'low',
        });
      } catch (stage3Err) {
        const reason = stage3Err instanceof Error ? stage3Err.message : 'AI comparison unavailable';
        console.warn(`[VERIFY_TEXT] Stage 3 fallback to UNVERIFIED partial report: ${reason}`);
        return buildSearchOnlyFallbackReport({
          inputType: 'text',
          title: cleanText.slice(0, 72),
          inputSummary: cleanText.slice(0, 260),
          originalInput: {
            type: 'text',
            text: cleanText,
            sourceUrls: userSourceBundle.normalizedUrls.length ? userSourceBundle.normalizedUrls : undefined,
          },
          sources: mergedSources,
          freeSearchMeta,
          sourceFetchNotes: userSourceBundle.notes.length ? userSourceBundle.notes : undefined,
          modalityDetails: {
            kind: 'text',
            characterCount: cleanText.length,
            wordCount,
          },
          extractedClaims: stage1.extractedClaims,
          extractedEntities: stage1Entities,
          reason,
        });
      }

      const parsed = baseResultSchema.parse(parseJsonObjectFromOutput(finalInteraction.output_text));
      const extractedEntities = normalizeEntities(parsed.extractedEntities) ?? stage1Entities;
      const guarded = applyFreeSearchEvidenceGuard({
        language,
        verdict: parsed.verdict,
        confidence: parsed.confidence,
        confidenceLabel: parsed.confidenceLabel,
        explanation: parsed.explanation,
        extractedClaims: parsed.extractedClaims as ExtractedClaim[],
        allProvidersFailed: freeSearch.meta.allProvidersFailed,
        externalSourcesCount: externalEvidenceCount,
        maxEvidenceConfidence: confidenceFactors.maxEvidenceConfidence,
        hasNoExternalEvidence: !hasExternalEvidence,
      });

      return {
        inputType: 'text',
        title: parsed.title,
        inputSummary: cleanText.slice(0, 260),
        originalInput: {
          type: 'text',
          text: cleanText,
          sourceUrls: userSourceBundle.normalizedUrls.length ? userSourceBundle.normalizedUrls : undefined,
        },
        verdict: guarded.verdict,
        confidence: guarded.confidence,
        confidenceLabel: guarded.confidenceLabel,
        summary: parsed.summary,
        explanation: guarded.explanation,
        extractedClaims: guarded.extractedClaims,
        extractedEntities,
        misleadingStatements: parsed.misleadingStatements,
        supportingEvidence: reconcileEvidenceUrls(parsed.supportingEvidence, mergedSources),
        contradictingEvidence: reconcileEvidenceUrls(parsed.contradictingEvidence, mergedSources),
        sources: mergedSources,
        groundingUsed: guarded.groundingUsed,
        groundingUnavailableReason: guarded.groundingUnavailableReason,
        verificationMode: 'free_news_search',
        freeSearchMeta,
        sourceFetchNotes: userSourceBundle.notes.length ? userSourceBundle.notes : undefined,
        modalityDetails: {
          kind: 'text',
          characterCount: cleanText.length,
          wordCount,
        },
      };
    } catch (error) {
      handleGeminiError(error);
    }
  });
}

export async function verifyImage(params: {
  base64Data: string;
  mimeType: 'image/jpeg' | 'image/png';
  caption?: string;
  fileName: string;
  fileSize: number;
  width?: number;
  height?: number;
  language?: AppLanguage;
  sourceUrls?: string[];
}): Promise<ReportDraft> {
  ensureApiKey();
  const captionText = params.caption?.trim() || '';
  const language: AppLanguage = params.language ?? 'en';
  const normalizedKeyUrls = (params.sourceUrls ?? []).map((u) => u.trim().toLowerCase()).filter(Boolean).sort().join('|');
  const cacheKey = hashCacheKey([
    'image-v2',
    language,
    params.mimeType,
    captionText.toLowerCase(),
    normalizedKeyUrls,
    crypto.createHash('sha256').update(params.base64Data).digest('hex'),
  ]);

  return withVerificationCache(cacheKey, async () => {
    try {
      // Stage 1: Inspect uploaded image once + extract OCR, caption comparison, entities, and search queries
      const [stage1Outcome, userSourceBundle] = await Promise.all([
        runFreeTierJsonInteraction({
          systemInstruction: `You analyze uploaded images for visual content, OCR text, context mismatches, entities, and search queries.
CRITICAL IMAGE FORENSICS RULE:
- Do NOT claim an image is AI-generated, deepfaked, or digitally manipulated unless there is clear, verifiable forensic evidence. State this limitation explicitly in forensicNote.
- Return ONLY valid JSON.`,
          input: [
            { type: 'image', mime_type: params.mimeType, data: params.base64Data },
            {
              type: 'text',
              text: captionText
                ? `Filename: "${params.fileName}".\nSubmitted caption / claim:\n"""\n${captionText}\n"""\nDescribe the image, transcribe legible text, compare with the caption, note context mismatches, extract entities, and create 1-3 concise English news search queries to verify checkable claims.`
                : `Filename: "${params.fileName}".\nNo caption provided. Describe the image objectively, transcribe legible text, extract identifiable entities/landmarks/claims, and create 1-3 concise English news search queries if factual verification is applicable.`,
            },
          ],
          schema: {
            ...STAGE1_BASE_JSON_SCHEMA,
            visualDescription: { type: 'string' },
            extractedText: { type: 'array', items: { type: 'string' } },
            captionComparison: { type: 'string' },
            misleadingContextIndicators: { type: 'array', items: { type: 'string' } },
            forensicNote: { type: 'string' },
          },
          required: [
            'extractedClaims',
            'extractedEntities',
            'searchQueries',
            'visualDescription',
            'extractedText',
            'captionComparison',
            'misleadingContextIndicators',
            'forensicNote',
          ],
          thinkingLevel: 'minimal',
          timeoutMs: GEMINI_MULTIMODAL_TIMEOUT_MS,
        }).catch((err) => {
          console.warn(`[VERIFY_IMAGE] Stage 1 fallback activated: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }),
        fetchUserProvidedSources(params.sourceUrls),
      ]);

      const isGenericFilename = /^(img|dsc|pxl|screenshot|photo|image|pic|whatsapp[_\s-]*image|uploaded-image|unnamed)[\s_\-0-9()]*\.(jpe?g|png)$/i.test(
        params.fileName.trim()
      );
      const fallbackFileText = isGenericFilename
        ? ''
        : params.fileName.replace(/\.(jpe?g|png)$/i, '').replace(/[-_]+/g, ' ').trim();

      const stage1 = stage1Outcome
        ? stage1ImageSchema.parse(parseJsonObjectFromOutput(stage1Outcome.output_text))
        : {
            ...buildDeterministicStage1(captionText || fallbackFileText),
            visualDescription: 'Automated visual inspection was temporarily unavailable.',
            extractedText: [],
            captionComparison: 'Could not compare visual content against caption during fallback.',
            misleadingContextIndicators: [],
            forensicNote: 'AI image analysis was interrupted; no forensic conclusion was made.',
          };
      const stage1Entities = normalizeEntities(stage1.extractedEntities);
      const queries = buildSearchQueriesFromExtraction({
        modelQueries: stage1.searchQueries,
        entities: stage1Entities,
        claims: stage1.extractedClaims,
        fallbackText: captionText || stage1.extractedText.join(' ') || fallbackFileText,
      });

      // Stage 2: Free News Search
      const freeSearch = await searchFreeNews(queries, { language });
      const mergedSources = mergeSourceLinks(freeSearch.sourceLinks, userSourceBundle.sourceLinks);
      const externalEvidenceCount = mergedSources.length;
      const confidenceFactors = computeEvidenceConfidenceCeiling(
        mergedSources,
        freeSearch.articles,
        userSourceBundle.sourceLinks.length
      );
      const newsBlock = buildFreeNewsPromptBlock(freeSearch.articles);
      const userSourcesBlock = buildUserSourcesPromptBlock(userSourceBundle.sources);
      const hasExternalEvidence = externalEvidenceCount > 0;
      const freeSearchMeta = appendUserSourceProviderStatus(
        { ...freeSearch.meta, confidenceFactors },
        userSourceBundle
      );
      const imageModalityDetails: ReportDraft['modalityDetails'] = {
        kind: 'image',
        fileName: params.fileName,
        mimeType: params.mimeType,
        fileSize: params.fileSize,
        width: params.width,
        height: params.height,
        captionProvided: captionText || undefined,
        visualDescription: stage1.visualDescription,
        extractedText: stage1.extractedText,
        captionComparison: stage1.captionComparison,
        misleadingContextIndicators: stage1.misleadingContextIndicators,
        forensicNote: stage1.forensicNote,
      };

      // Stage 3: Evidence comparison and report generation
      let finalInteraction: { output_text?: string };
      try {
        finalInteraction = await runFreeTierJsonInteraction({
          systemInstruction: `${BASE_SYSTEM_INSTRUCTION}

${buildLanguageInstruction(language)}

${hasExternalEvidence ? FREE_SEARCH_SYSTEM_ADDENDUM : NO_EXTERNAL_EVIDENCE_ADDENDUM}

Task: Produce the final image misinformation verification report by comparing the observed visual summary, OCR text, and submitted caption strictly against the real retrieved sources below.
- Evidence strength ceiling: maximum confidence is ${confidenceFactors.maxEvidenceConfidence}%.`,
          input: `IMAGE FILE: ${params.fileName}
SUBMITTED CAPTION / CLAIM: ${captionText || 'None provided'}
VISUAL DESCRIPTION: ${stage1.visualDescription}
VISIBLE TEXT (OCR): ${stage1.extractedText.join(' | ') || 'None'}
CAPTION COMPARISON: ${stage1.captionComparison}
CONTEXT INDICATORS: ${stage1.misleadingContextIndicators.join(' | ') || 'None'}
EXTRACTED CLAIMS: ${stage1.extractedClaims.join(' | ') || 'None'}${newsBlock}${userSourcesBlock}`,
          schema: BASE_JSON_SCHEMA,
          required: BASE_REQUIRED_FIELDS,
          thinkingLevel: 'low',
        });
      } catch (stage3Err) {
        const reason = stage3Err instanceof Error ? stage3Err.message : 'AI comparison unavailable';
        console.warn(`[VERIFY_IMAGE] Stage 3 fallback to UNVERIFIED partial report: ${reason}`);
        return buildSearchOnlyFallbackReport({
          inputType: 'image',
          title: captionText ? captionText.slice(0, 72) : params.fileName,
          inputSummary: captionText ? `${params.fileName} — ${captionText.slice(0, 180)}` : params.fileName,
          originalInput: {
            type: 'image',
            fileName: params.fileName,
            fileSize: params.fileSize,
            mimeType: params.mimeType,
            caption: captionText || undefined,
            sourceUrls: userSourceBundle.normalizedUrls.length ? userSourceBundle.normalizedUrls : undefined,
          },
          sources: mergedSources,
          freeSearchMeta,
          sourceFetchNotes: userSourceBundle.notes.length ? userSourceBundle.notes : undefined,
          modalityDetails: imageModalityDetails,
          extractedClaims: stage1.extractedClaims,
          extractedEntities: stage1Entities,
          reason,
        });
      }

      const parsed = baseResultSchema.parse(parseJsonObjectFromOutput(finalInteraction.output_text));
      const extractedEntities = normalizeEntities(parsed.extractedEntities) ?? stage1Entities;
      const guarded = applyFreeSearchEvidenceGuard({
        language,
        verdict: parsed.verdict,
        confidence: parsed.confidence,
        confidenceLabel: parsed.confidenceLabel,
        explanation: parsed.explanation,
        extractedClaims: parsed.extractedClaims as ExtractedClaim[],
        allProvidersFailed: freeSearch.meta.allProvidersFailed,
        externalSourcesCount: externalEvidenceCount,
        maxEvidenceConfidence: confidenceFactors.maxEvidenceConfidence,
        hasNoExternalEvidence: !hasExternalEvidence,
      });

      return {
        inputType: 'image',
        title: parsed.title,
        inputSummary: captionText ? `${params.fileName} — ${captionText.slice(0, 180)}` : params.fileName,
        originalInput: {
          type: 'image',
          fileName: params.fileName,
          fileSize: params.fileSize,
          mimeType: params.mimeType,
          caption: captionText || undefined,
          sourceUrls: userSourceBundle.normalizedUrls.length ? userSourceBundle.normalizedUrls : undefined,
        },
        verdict: guarded.verdict,
        confidence: guarded.confidence,
        confidenceLabel: guarded.confidenceLabel,
        summary: parsed.summary,
        explanation: guarded.explanation,
        extractedClaims: guarded.extractedClaims,
        extractedEntities,
        misleadingStatements: parsed.misleadingStatements,
        supportingEvidence: reconcileEvidenceUrls(parsed.supportingEvidence, mergedSources),
        contradictingEvidence: reconcileEvidenceUrls(parsed.contradictingEvidence, mergedSources),
        sources: mergedSources,
        groundingUsed: guarded.groundingUsed,
        groundingUnavailableReason: guarded.groundingUnavailableReason,
        verificationMode: 'free_news_search',
        freeSearchMeta,
        sourceFetchNotes: userSourceBundle.notes.length ? userSourceBundle.notes : undefined,
        modalityDetails: imageModalityDetails,
      };
    } catch (error) {
      handleGeminiError(error);
    }
  });
}

function isGenericVideoFileName(fileName: string): boolean {
  const base = fileName.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  if (!base || base.length < 4) return true;
  return /^(vid|img|mov|clip|video|screen[\s_-]?record(?:ing)?|recording|uploaded[\s_-]?video|capture|whatsapp[\s_-]?video|pxl|dji|dsc|mov\d+|file)[\s_-]?\d*[\s_-]?\d*$/i.test(
    base
  );
}

export async function verifyVideo(params: {
  frames: Array<{ base64Data: string; mimeType: 'image/jpeg' | 'image/png'; timestampSec: number }>;
  videoBase64?: string;
  videoMimeType?: 'video/mp4' | 'video/webm' | 'video/quicktime';
  claim?: string;
  fileName: string;
  fileSize: number;
  durationSec: number;
  resolution?: string;
  language?: AppLanguage;
  sourceUrls?: string[];
}): Promise<ReportDraft> {
  ensureApiKey();
  const claimText = params.claim?.trim() || '';
  const language: AppLanguage = params.language ?? 'en';
  const hasFullVideo = Boolean(params.videoBase64 && params.videoMimeType);
  const meaningfulFileName = isGenericVideoFileName(params.fileName) ? '' : params.fileName;
  const normalizedKeyUrls = (params.sourceUrls ?? []).map((u) => u.trim().toLowerCase()).filter(Boolean).sort().join('|');
  const firstFrameHash = crypto
    .createHash('sha256')
    .update(params.frames[0]?.base64Data ?? params.videoBase64 ?? params.fileName)
    .digest('hex');
  const cacheKey = hashCacheKey([
    'video-v3',
    language,
    params.fileSize,
    params.durationSec.toFixed(1),
    claimText.toLowerCase(),
    normalizedKeyUrls,
    firstFrameHash,
  ]);

  return withVerificationCache(cacheKey, async () => {
    try {
      const timestampsText = params.frames
        .map((f, idx) => `Frame ${idx + 1} at ${f.timestampSec.toFixed(1)}s`)
        .join(', ');

      const buildStage1PromptText = (useFullVideo: boolean) =>
        [
          `Video file: "${params.fileName}" (${params.durationSec.toFixed(1)}s${params.resolution ? `, ${params.resolution}` : ''}).`,
          useFullVideo
            ? 'Analysis input includes the full video and audio stream.'
            : `Analysis input consists of ${params.frames.length} representative keyframes (${timestampsText}). Full audio track was not attached; state clearly in audioAndSpeechSummary that audio/speech could not be transcribed from keyframes alone.`,
          claimText
            ? `Submitted claim / context to verify:\n"""\n${claimText}\n"""`
            : 'No accompanying claim submitted. Describe observable content, scenes, overlaid text, and any identifiable events.',
          'Extract visibleObjectsAndEvents, audioAndSpeechSummary, contextComparison, forensicNote, extractedClaims, extractedEntities (events, names, dates, locations, keywords), and 1-3 concise English searchQueries for free news verification.',
        ].join('\n\n');

      const keyframeInputBlocks: Array<
        | { type: 'image'; mime_type: string; data: string }
        | { type: 'text'; text: string }
      > = [
        ...params.frames.map((frame) => ({
          type: 'image' as const,
          mime_type: frame.mimeType,
          data: frame.base64Data,
        })),
        { type: 'text' as const, text: buildStage1PromptText(false) },
      ];

      const fullVideoInputBlocks: Array<
        | { type: 'video'; mime_type: string; data: string }
        | { type: 'text'; text: string }
      > = hasFullVideo && params.videoBase64 && params.videoMimeType
        ? [
            {
              type: 'video',
              mime_type: params.videoMimeType,
              data: params.videoBase64,
            },
            { type: 'text', text: buildStage1PromptText(true) },
          ]
        : [];

      const stage1SystemInstruction = `You inspect videos and keyframes for factual verification.
CRITICAL VIDEO FORENSICS RULES:
- Never assume a video is genuine simply because it looks realistic, and never claim it is a deepfake/AI-generated without verifiable forensic evidence. State inspection limitations in forensicNote.
- In keyframe-only mode, state clearly that audio/speech could not be analyzed.
- Return ONLY valid JSON.`;

      const stage1SchemaProps = {
        ...STAGE1_BASE_JSON_SCHEMA,
        visibleObjectsAndEvents: { type: 'array', items: { type: 'string' } },
        audioAndSpeechSummary: { type: 'string' },
        contextComparison: { type: 'string' },
        forensicNote: { type: 'string' },
      };

      const stage1Required = [
        'extractedClaims',
        'extractedEntities',
        'searchQueries',
        'visibleObjectsAndEvents',
        'audioAndSpeechSummary',
        'contextComparison',
        'forensicNote',
      ];

      let effectiveAnalysisMode: 'full_video_and_audio' | 'keyframes_only' = hasFullVideo
        ? 'full_video_and_audio'
        : 'keyframes_only';
      let fellBackToKeyframes = false;

      // Stage 1: Video frame/audio analysis + claim/entity/query extraction (run in parallel with optional user URLs)
      const runStage1 = async () => {
        if (hasFullVideo && fullVideoInputBlocks.length > 0) {
          try {
            return await runFreeTierJsonInteraction({
              systemInstruction: stage1SystemInstruction,
              input: fullVideoInputBlocks,
              schema: stage1SchemaProps,
              required: stage1Required,
              thinkingLevel: 'minimal',
              timeoutMs: 16_000,
              allowModelFallback: false,
            });
          } catch (fullErr) {
            console.warn(
              `[VERIFY_VIDEO] Inline video Stage 1 failed/timed out, retrying fast keyframes mode: ${
                fullErr instanceof Error ? fullErr.message : String(fullErr)
              }`
            );
            effectiveAnalysisMode = 'keyframes_only';
            fellBackToKeyframes = true;
          }
        }

        return runFreeTierJsonInteraction({
          systemInstruction: stage1SystemInstruction,
          input: keyframeInputBlocks,
          schema: stage1SchemaProps,
          required: stage1Required,
          thinkingLevel: 'minimal',
          timeoutMs: GEMINI_MULTIMODAL_TIMEOUT_MS,
        });
      };

      const [stage1Outcome, userSourceBundle] = await Promise.all([
        runStage1().catch((err) => {
          console.warn(`[VERIFY_VIDEO] Stage 1 fallback activated: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }),
        fetchUserProvidedSources(params.sourceUrls),
      ]);

      const stage1 = stage1Outcome
        ? stage1VideoSchema.parse(parseJsonObjectFromOutput(stage1Outcome.output_text))
        : {
            ...buildDeterministicStage1(claimText || meaningfulFileName),
            visibleObjectsAndEvents: [],
            audioAndSpeechSummary:
              effectiveAnalysisMode === 'full_video_and_audio'
                ? 'Automated audio analysis was temporarily unavailable.'
                : 'Keyframe-only mode; audio track was not attached.',
            contextComparison: 'Could not complete visual-to-claim comparison during fallback.',
            forensicNote: 'AI video analysis was interrupted; no authenticity verdict was assumed.',
          };

      if (fellBackToKeyframes) {
        stage1.audioAndSpeechSummary =
          stage1.audioAndSpeechSummary ||
          'Full inline video exceeded the fast timeout window; switched automatically to keyframe-only analysis (audio not transcribed).';
        stage1.forensicNote = `${stage1.forensicNote} (Analyzed using extracted keyframes after inline video fallback.)`.trim();
      }

      const stage1Entities = normalizeEntities(stage1.extractedEntities);
      const queries = buildSearchQueriesFromExtraction({
        modelQueries: stage1.searchQueries,
        entities: stage1Entities,
        claims: stage1.extractedClaims,
        fallbackText: claimText || stage1.visibleObjectsAndEvents.join(' ') || meaningfulFileName,
      });

      // Stage 2: Free External News Search across GDELT, Google News RSS, Publisher RSS, Wikipedia
      const freeSearch =
        queries.length > 0
          ? await searchFreeNews(queries, { language })
          : {
              articles: [],
              sourceLinks: [],
              meta: {
                mode: 'free_news_search' as const,
                queries: [] as string[],
                providers: [],
                totalUniqueArticles: 0,
                allProvidersFailed: false,
              },
            };
      const mergedSources = mergeSourceLinks(freeSearch.sourceLinks, userSourceBundle.sourceLinks);
      const externalEvidenceCount = mergedSources.length;
      const confidenceFactors = computeEvidenceConfidenceCeiling(
        mergedSources,
        freeSearch.articles,
        userSourceBundle.sourceLinks.length
      );
      const newsBlock = buildFreeNewsPromptBlock(freeSearch.articles);
      const userSourcesBlock = buildUserSourcesPromptBlock(userSourceBundle.sources);
      const hasExternalEvidence = externalEvidenceCount > 0;
      const freeSearchMeta = appendUserSourceProviderStatus(
        { ...freeSearch.meta, confidenceFactors },
        userSourceBundle
      );
      const videoModalityDetails: ReportDraft['modalityDetails'] = {
        kind: 'video',
        fileName: params.fileName,
        mimeType: params.videoMimeType || 'video/mp4',
        fileSize: params.fileSize,
        durationSec: params.durationSec,
        resolution: params.resolution,
        claimProvided: claimText || undefined,
        analysisMode: effectiveAnalysisMode,
        frameCountAnalyzed: params.frames.length,
        frameTimestampsSec: params.frames.map((f) => Number(f.timestampSec.toFixed(2))),
        visibleObjectsAndEvents: stage1.visibleObjectsAndEvents,
        audioAndSpeechSummary: stage1.audioAndSpeechSummary,
        contextComparison: stage1.contextComparison,
        forensicNote: stage1.forensicNote,
      };

      // Stage 3: Compare video claims against real retrieved evidence
      let finalInteraction: { output_text?: string };
      try {
        finalInteraction = await runFreeTierJsonInteraction({
          systemInstruction: `${BASE_SYSTEM_INSTRUCTION}

${buildLanguageInstruction(language)}

${hasExternalEvidence ? FREE_SEARCH_SYSTEM_ADDENDUM : NO_EXTERNAL_EVIDENCE_ADDENDUM}

Task: Produce the final video verification report comparing the observed video findings and submitted claim strictly against the real retrieved news articles and user sources below.
- Never assume the video is authentic simply because it looks realistic.
- Evidence strength ceiling: maximum confidence is ${confidenceFactors.maxEvidenceConfidence}%.`,
          input: `VIDEO FILE: ${params.fileName} (${params.durationSec.toFixed(1)}s, ${effectiveAnalysisMode === 'full_video_and_audio' ? 'full video + audio' : `${params.frames.length} keyframes only`})
SUBMITTED CLAIM / CONTEXT: ${claimText || 'None provided'}
VISIBLE OBJECTS & EVENTS: ${stage1.visibleObjectsAndEvents.join(' | ') || 'None noted'}
AUDIO & SPEECH SUMMARY: ${stage1.audioAndSpeechSummary}
CONTEXT COMPARISON: ${stage1.contextComparison}
EXTRACTED CLAIMS: ${stage1.extractedClaims.join(' | ') || 'None'}${newsBlock}${userSourcesBlock}`,
          schema: BASE_JSON_SCHEMA,
          required: BASE_REQUIRED_FIELDS,
          thinkingLevel: 'low',
          timeoutMs: GEMINI_CALL_TIMEOUT_MS,
        });
      } catch (stage3Err) {
        const reason = stage3Err instanceof Error ? stage3Err.message : 'AI comparison unavailable';
        console.warn(`[VERIFY_VIDEO] Stage 3 fallback to UNVERIFIED partial report: ${reason}`);
        return buildSearchOnlyFallbackReport({
          inputType: 'video',
          title: claimText ? claimText.slice(0, 72) : params.fileName,
          inputSummary: claimText
            ? `${params.fileName} — ${claimText.slice(0, 180)}`
            : `${params.fileName} (${params.durationSec.toFixed(1)}s)`,
          originalInput: {
            type: 'video',
            fileName: params.fileName,
            fileSize: params.fileSize,
            mimeType: params.videoMimeType,
            durationSec: params.durationSec,
            frameCount: params.frames.length,
            claim: claimText || undefined,
            sourceUrls: userSourceBundle.normalizedUrls.length ? userSourceBundle.normalizedUrls : undefined,
          },
          sources: mergedSources,
          freeSearchMeta,
          sourceFetchNotes: userSourceBundle.notes.length ? userSourceBundle.notes : undefined,
          modalityDetails: videoModalityDetails,
          extractedClaims: stage1.extractedClaims,
          extractedEntities: stage1Entities,
          reason,
        });
      }

      const parsed = baseResultSchema.parse(parseJsonObjectFromOutput(finalInteraction.output_text));
      const extractedEntities = normalizeEntities(parsed.extractedEntities) ?? stage1Entities;
      const guarded = applyFreeSearchEvidenceGuard({
        language,
        verdict: parsed.verdict,
        confidence: parsed.confidence,
        confidenceLabel: parsed.confidenceLabel,
        explanation: parsed.explanation,
        extractedClaims: parsed.extractedClaims as ExtractedClaim[],
        allProvidersFailed: freeSearch.meta.allProvidersFailed,
        externalSourcesCount: externalEvidenceCount,
        maxEvidenceConfidence: confidenceFactors.maxEvidenceConfidence,
        hasNoExternalEvidence: !hasExternalEvidence,
      });

      return {
        inputType: 'video',
        title: parsed.title,
        inputSummary: claimText
          ? `${params.fileName} — ${claimText.slice(0, 180)}`
          : `${params.fileName} (${params.durationSec.toFixed(1)}s)`,
        originalInput: {
          type: 'video',
          fileName: params.fileName,
          fileSize: params.fileSize,
          mimeType: params.videoMimeType,
          durationSec: params.durationSec,
          frameCount: params.frames.length,
          claim: claimText || undefined,
          sourceUrls: userSourceBundle.normalizedUrls.length ? userSourceBundle.normalizedUrls : undefined,
        },
        verdict: guarded.verdict,
        confidence: guarded.confidence,
        confidenceLabel: guarded.confidenceLabel,
        summary: parsed.summary,
        explanation: guarded.explanation,
        extractedClaims: guarded.extractedClaims,
        extractedEntities,
        misleadingStatements: parsed.misleadingStatements,
        supportingEvidence: reconcileEvidenceUrls(parsed.supportingEvidence, mergedSources),
        contradictingEvidence: reconcileEvidenceUrls(parsed.contradictingEvidence, mergedSources),
        sources: mergedSources,
        groundingUsed: guarded.groundingUsed,
        groundingUnavailableReason: guarded.groundingUnavailableReason,
        verificationMode: 'free_news_search',
        freeSearchMeta,
        sourceFetchNotes: userSourceBundle.notes.length ? userSourceBundle.notes : undefined,
        modalityDetails: videoModalityDetails,
      };
    } catch (error) {
      handleGeminiError(error);
    }
  });
}

export async function verifyUrl(params: {
  url: string;
  claim?: string;
  fetchedArticle: FetchedArticleResult;
  language?: AppLanguage;
  sourceUrls?: string[];
}): Promise<ReportDraft> {
  ensureApiKey();
  const { fetchedArticle } = params;
  const claimText = params.claim?.trim() || '';
  const language: AppLanguage = params.language ?? 'en';
  const normalizedKeyUrls = (params.sourceUrls ?? []).map((u) => u.trim().toLowerCase()).filter(Boolean).sort().join('|');
  const cacheKey = hashCacheKey([
    'url-v5',
    language,
    params.url.toLowerCase(),
    claimText.toLowerCase(),
    fetchedArticle.status,
    fetchedArticle.httpStatus ?? '',
    normalizedKeyUrls,
  ]);

  const isDirectBlocked = fetchedArticle.status === 'inaccessible';
  const fallbackTriggered = fetchedArticle.status !== 'fetched';
  const searchSeedText = [
    claimText,
    fetchedArticle.title,
    fetchedArticle.inferredTitleFromUrl,
    fetchedArticle.inferredDateFromUrl,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  const articleSummaryLines = [
    `News Article URL to verify: ${params.url}`,
    `Domain: ${fetchedArticle.domain}`,
    `Direct fetch status: ${fetchedArticle.status}${fetchedArticle.httpStatus ? ` (HTTP ${fetchedArticle.httpStatus})` : ''}${fetchedArticle.message ? ` — ${fetchedArticle.message}` : ''}`,
    fetchedArticle.title ? `Detected Headline: ${fetchedArticle.title}` : '',
    !fetchedArticle.title && fetchedArticle.inferredTitleFromUrl
      ? `URL slug keywords (NOT fetched article text — use ONLY to build search queries): ${fetchedArticle.inferredTitleFromUrl}`
      : '',
    fetchedArticle.authorOrOutlet ? `Outlet / Author metadata: ${fetchedArticle.authorOrOutlet}` : '',
    fetchedArticle.publishedDate
      ? `Published date metadata: ${fetchedArticle.publishedDate}`
      : fetchedArticle.inferredDateFromUrl
        ? `Date hint from URL path (NOT verified publication date): ${fetchedArticle.inferredDateFromUrl}`
        : '',
    claimText ? `Specific claim/focus submitted by user:\n"""\n${claimText}\n"""` : '',
    fetchedArticle.textContent
      ? `Extracted accessible article text:\n"""\n${fetchedArticle.textContent.slice(0, 10000)}\n"""`
      : `CRITICAL ACCESS NOTE: Direct fetching of ${fetchedArticle.domain} was NOT successful${fetchedArticle.httpStatus ? ` (HTTP ${fetchedArticle.httpStatus})` : ''}. The article body was NOT retrieved. Do NOT claim the article was fetched, do NOT quote it, and do NOT invent its contents. Rely strictly on accessible independent search results, official sources, and user-provided URLs.`,
  ].filter(Boolean);

  return withVerificationCache(cacheKey, async () => {
    try {
      const submittedUrlClean = sanitizeHttpUrl(fetchedArticle.finalUrl || params.url) || params.url;

      // Stage 1: Extract checkable claims, entities, and search queries from accessible metadata / URL slug / claim
      const [stage1Outcome, userSourceBundle] = await Promise.all([
        runFreeTierJsonInteraction({
          systemInstruction: `You extract factual claims, entities (events, names, dates, locations, keywords), and 1-3 concise English news search queries to find independent, publicly accessible reports covering the same story/event.
${isDirectBlocked ? 'IMPORTANT: The submitted URL blocked direct access. Use any URL slug keywords, date hint, domain, and user-provided claim to build accurate search queries (title, keywords, location, event date). NEVER fabricate unseen article text.' : ''}
Return ONLY valid JSON.`,
          input: articleSummaryLines.join('\n\n'),
          schema: STAGE1_BASE_JSON_SCHEMA,
          required: ['extractedClaims', 'extractedEntities', 'searchQueries'],
          thinkingLevel: 'minimal',
        }).catch((err) => {
          console.warn(`[VERIFY_URL] Stage 1 fallback activated: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }),
        fetchUserProvidedSources(params.sourceUrls, submittedUrlClean),
      ]);

      const stage1 = stage1Outcome
        ? stage1BaseSchema.parse(parseJsonObjectFromOutput(stage1Outcome.output_text))
        : buildDeterministicStage1(
            searchSeedText || fetchedArticle.excerpt || fetchedArticle.domain
          );
      const stage1Entities = normalizeEntities(stage1.extractedEntities);
      const queries = buildSearchQueriesFromExtraction({
        modelQueries: stage1.searchQueries,
        entities: stage1Entities,
        claims: stage1.extractedClaims,
        fallbackText:
          claimText ||
          fetchedArticle.title ||
          fetchedArticle.inferredTitleFromUrl ||
          fetchedArticle.domain,
      });

      // Include a date/topic enriched secondary query when fallback search runs on a blocked article
      if (isDirectBlocked && fetchedArticle.inferredTitleFromUrl && queries.length < 3) {
        const slugQuery = [
          fetchedArticle.inferredTitleFromUrl,
          fetchedArticle.inferredDateFromUrl?.slice(0, 4),
        ]
          .filter(Boolean)
          .join(' ')
          .slice(0, 120);
        if (slugQuery && !queries.some((q) => q.toLowerCase() === slugQuery.toLowerCase())) {
          queries.push(slugQuery);
        }
      }

      // Stage 2: Free External News Search (excluding the submitted URL AND blocked publisher domain to prevent self-verification!)
      const freeSearch = await searchFreeNews(queries, {
        language,
        excludeUrl: submittedUrlClean,
        excludeDomain: isDirectBlocked ? fetchedArticle.domain : undefined,
      });

      const submittedLink: SourceLink = {
        url: submittedUrlClean,
        title:
          fetchedArticle.title ||
          (isDirectBlocked
            ? `Submitted article (${fetchedArticle.domain} — not directly read)`
            : `Submitted Article (${fetchedArticle.domain})`),
        domain: fetchedArticle.domain,
        publisher: fetchedArticle.authorOrOutlet || fetchedArticle.domain,
        publishedDate: fetchedArticle.publishedDate || fetchedArticle.inferredDateFromUrl,
        origin: 'submitted_url',
        provider: 'submitted_url',
        accessType: isDirectBlocked ? 'blocked_submitted_url' : 'direct_article',
      };

      const independentSources = mergeSourceLinks(freeSearch.sourceLinks, userSourceBundle.sourceLinks);
      const mergedSources = mergeSourceLinks([submittedLink], independentSources);
      const externalEvidenceCount = independentSources.length;
      const confidenceFactors = computeEvidenceConfidenceCeiling(
        independentSources,
        freeSearch.articles,
        userSourceBundle.sourceLinks.length
      );
      const newsBlock = buildFreeNewsPromptBlock(freeSearch.articles);
      const userSourcesBlock = buildUserSourcesPromptBlock(userSourceBundle.sources);
      const hasIndependentEvidence = externalEvidenceCount > 0;
      const evidenceBasis: 'direct_and_search' | 'search_only_fallback' | 'direct_only' | 'no_evidence' =
        !isDirectBlocked && hasIndependentEvidence
          ? 'direct_and_search'
          : isDirectBlocked && hasIndependentEvidence
            ? 'search_only_fallback'
            : !isDirectBlocked && !hasIndependentEvidence
              ? 'direct_only'
              : 'no_evidence';

      const freeSearchMeta = appendUserSourceProviderStatus(
        { ...freeSearch.meta, confidenceFactors },
        userSourceBundle
      );

      const urlModalityDetails: ReportDraft['modalityDetails'] = {
        kind: 'url',
        submittedUrl: params.url,
        finalUrl: fetchedArticle.finalUrl,
        domain: fetchedArticle.domain,
        articleTitle: fetchedArticle.title,
        authorOrOutlet: fetchedArticle.authorOrOutlet,
        publishedDate: fetchedArticle.publishedDate,
        fetchStatus: fetchedArticle.status,
        httpStatus: fetchedArticle.httpStatus,
        fetchMessage: fetchedArticle.message,
        fallbackTriggered,
        fallbackReason: fetchedArticle.fallbackReason,
        fallbackSourceCount: externalEvidenceCount,
        evidenceBasis,
        inferredTitleFromUrl: fetchedArticle.inferredTitleFromUrl,
        inferredDateFromUrl: fetchedArticle.inferredDateFromUrl,
        contentExcerpt: fetchedArticle.excerpt || undefined,
        claimProvided: claimText || undefined,
      };

      // Stage 3: Cross-check submitted article claims strictly against independent sources
      let finalInteraction: { output_text?: string };
      try {
        finalInteraction = await runFreeTierJsonInteraction({
          systemInstruction: `${BASE_SYSTEM_INSTRUCTION}

${buildLanguageInstruction(language)}

${hasIndependentEvidence ? FREE_SEARCH_SYSTEM_ADDENDUM : NO_EXTERNAL_EVIDENCE_ADDENDUM}

Task: Cross-check the submitted news article against INDEPENDENT external sources below. Do NOT treat the submitted article itself as independent corroboration.
${isDirectBlocked ? `CRITICAL HTTP ${fetchedArticle.httpStatus ?? 'BLOCKED'} FALLBACK RULES:
- Direct access to ${fetchedArticle.domain} was blocked (${fetchedArticle.fallbackReason || 'access restricted'}) and the article body was NOT fetched or bypassed.
- Extract concrete, checkable factual claims directly from the accessible INDEPENDENT sources below (citing who, what, when, and where) and compare them to identify supporting vs. contradicting evidence.
- NEVER mark a claim SUPPORTED/VERIFIED merely because search results exist on the same topic. Only assign SUPPORTED/VERIFIED when at least two credible or official independent sources directly corroborate the core claim/event. Assign MISLEADING when facts are partially accurate with missing/changed context, dates, or framing; FALSE when credible independent evidence directly contradicts the core claim; and UNVERIFIED when evidence is insufficient, indirect, or conflicting.
- State clearly in your explanation that direct fetching was blocked (${fetchedArticle.fallbackReason || 'access restricted'}) and that this evaluation relies strictly on accessible independent sources.` : ''}
- Evidence strength ceiling: maximum confidence is ${confidenceFactors.maxEvidenceConfidence}%.`,
          input: `${articleSummaryLines.join('\n\n')}\n\nEXTRACTED CLAIMS:\n${stage1.extractedClaims.map((c, i) => `${i + 1}. ${c}`).join('\n') || 'None extracted'}${newsBlock}${userSourcesBlock}`,
          schema: {
            ...BASE_JSON_SCHEMA,
            articleTitle: { type: 'string' },
            authorOrOutlet: { type: 'string' },
            publishedDate: { type: 'string' },
          },
          required: BASE_REQUIRED_FIELDS,
          thinkingLevel: 'low',
        });
      } catch (stage3Err) {
        const reason = stage3Err instanceof Error ? stage3Err.message : 'AI comparison unavailable';
        console.warn(`[VERIFY_URL] Stage 3 fallback to UNVERIFIED partial report: ${reason}`);
        return buildSearchOnlyFallbackReport({
          inputType: 'url',
          title: fetchedArticle.title || fetchedArticle.inferredTitleFromUrl || fetchedArticle.domain,
          inputSummary: `${fetchedArticle.title || fetchedArticle.inferredTitleFromUrl || fetchedArticle.domain} — ${params.url}`,
          originalInput: {
            type: 'url',
            url: params.url,
            claim: claimText || undefined,
            sourceUrls: userSourceBundle.normalizedUrls.length ? userSourceBundle.normalizedUrls : undefined,
          },
          sources: mergedSources,
          freeSearchMeta,
          sourceFetchNotes: userSourceBundle.notes.length ? userSourceBundle.notes : undefined,
          modalityDetails: urlModalityDetails,
          extractedClaims: stage1.extractedClaims,
          extractedEntities: stage1Entities,
          reason,
        });
      }

      const parsed = urlAnalysisSchema.parse(parseJsonObjectFromOutput(finalInteraction.output_text));
      const extractedEntities = normalizeEntities(parsed.extractedEntities) ?? stage1Entities;
      const guarded = applyFreeSearchEvidenceGuard({
        language,
        verdict: parsed.verdict,
        confidence: parsed.confidence,
        confidenceLabel: parsed.confidenceLabel,
        explanation: parsed.explanation,
        extractedClaims: parsed.extractedClaims as ExtractedClaim[],
        allProvidersFailed: freeSearch.meta.allProvidersFailed,
        externalSourcesCount: externalEvidenceCount,
        maxEvidenceConfidence: confidenceFactors.maxEvidenceConfidence,
        hasNoExternalEvidence: !hasIndependentEvidence,
      });

      // Extra safety invariant:
      // 1) Blocked article + zero independent evidence MUST be UNVERIFIED.
      // 2) Never mark a blocked article VERIFIED/SUPPORTED merely because a single non-credible search result exists.
      const lacksCorroborationForVerified =
        isDirectBlocked &&
        guarded.verdict === 'SUPPORTED' &&
        confidenceFactors.independentDomains < 2 &&
        confidenceFactors.highCredibilityCount === 0 &&
        confidenceFactors.userSourcesCount === 0;

      const finalVerdict: Verdict =
        (isDirectBlocked && !hasIndependentEvidence) || lacksCorroborationForVerified
          ? 'UNVERIFIED'
          : guarded.verdict;
      const finalConfidence =
        isDirectBlocked && !hasIndependentEvidence
          ? Math.min(guarded.confidence, 20)
          : lacksCorroborationForVerified
            ? Math.min(guarded.confidence, 40)
            : guarded.confidence;

      const accessNote = isDirectBlocked
        ? `Note: Direct fetching of ${fetchedArticle.domain} was blocked (${fetchedArticle.fallbackReason || `HTTP ${fetchedArticle.httpStatus ?? 'restricted'}`}). The article body was NOT retrieved or bypassed. ${
            hasIndependentEvidence
              ? lacksCorroborationForVerified
                ? `Fallback search found ${externalEvidenceCount} source(s), but without at least two independent sources or an official/credible publisher corroborating the core claim, it cannot be marked Verified and is classified as UNVERIFIED.`
                : `This report is based on ${externalEvidenceCount} accessible independent source(s) found via fallback search.`
              : 'No reliable alternative independent reports were found, so sufficient evidence is unavailable and the verdict is UNVERIFIED.'
          }`
        : '';

      const finalExplanation =
        accessNote && (!guarded.explanation.includes('blocked') || lacksCorroborationForVerified)
          ? `${accessNote}\n\n${guarded.explanation}`
          : guarded.explanation;

      return {
        inputType: 'url',
        title: parsed.title || fetchedArticle.title || fetchedArticle.inferredTitleFromUrl || fetchedArticle.domain,
        inputSummary: `${fetchedArticle.title || fetchedArticle.inferredTitleFromUrl || fetchedArticle.domain} — ${params.url}`,
        originalInput: {
          type: 'url',
          url: params.url,
          claim: claimText || undefined,
          sourceUrls: userSourceBundle.normalizedUrls.length ? userSourceBundle.normalizedUrls : undefined,
        },
        verdict: finalVerdict,
        confidence: finalConfidence,
        confidenceLabel:
          isDirectBlocked && !hasIndependentEvidence
            ? 'Unverified — Publisher Restricted Access & No Independent Evidence'
            : lacksCorroborationForVerified
              ? 'Unverified — Insufficient Independent Corroboration'
              : guarded.confidenceLabel,
        summary: parsed.summary,
        explanation: finalExplanation,
        extractedClaims: guarded.extractedClaims,
        extractedEntities,
        misleadingStatements: parsed.misleadingStatements,
        supportingEvidence: reconcileEvidenceUrls(parsed.supportingEvidence, mergedSources),
        contradictingEvidence: reconcileEvidenceUrls(parsed.contradictingEvidence, mergedSources),
        sources: mergedSources,
        groundingUsed: guarded.groundingUsed,
        groundingUnavailableReason: guarded.groundingUnavailableReason,
        verificationMode: 'free_news_search',
        freeSearchMeta,
        sourceFetchNotes: userSourceBundle.notes.length ? userSourceBundle.notes : undefined,
        modalityDetails: {
          ...urlModalityDetails,
          articleTitle: fetchedArticle.title || undefined,
          authorOrOutlet: parsed.authorOrOutlet || fetchedArticle.authorOrOutlet,
          publishedDate: fetchedArticle.publishedDate || parsed.publishedDate || undefined,
        },
      };
    } catch (error) {
      handleGeminiError(error);
    }
  });
}

export async function chatWithAssistant(params: {
  userMessage: string;
  history: ChatMessage[];
  language: AppLanguage;
  activeReport?: VerificationReport | null;
  recentReportsSummary?: Array<{
    title: string;
    verdict: Verdict;
    inputType: string;
    confidence: number;
  }>;
}): Promise<string> {
  ensureApiKey();
  const langName = LANGUAGE_NAMES[params.language] ?? 'English';

  const contextLines: string[] = [];
  if (params.activeReport) {
    const r = params.activeReport;
    contextLines.push(
      `CURRENTLY OPEN VERIFICATION REPORT:`,
      `- Title: ${r.title}`,
      `- Type: ${r.inputType}`,
      `- Verdict: ${r.verdict} (${r.confidence}% — ${r.confidenceLabel})`,
      `- Summary: ${r.summary}`,
      `- Explanation: ${r.explanation.slice(0, 1600)}`,
      `- Extracted Claims: ${r.extractedClaims.map((c) => `[${c.assessment}] ${c.claim}`).join(' | ') || 'None'}`,
      `- Supporting Evidence: ${r.supportingEvidence.map((e) => e.point).join(' | ') || 'None'}`,
      `- Contradicting Evidence: ${r.contradictingEvidence.map((e) => e.point).join(' | ') || 'None'}`,
      `- Recorded Sources: ${r.sources.map((s) => `${s.title} (${s.url})`).join(', ') || 'None recorded'}`
    );
  } else if (params.recentReportsSummary && params.recentReportsSummary.length > 0) {
    contextLines.push(
      `USER'S RECENT VERIFICATION REPORTS:`,
      ...params.recentReportsSummary.map(
        (r) => `- ${r.title} (${r.inputType}, ${r.verdict}, ${r.confidence}%)`
      )
    );
  }

  const historySnippet = params.history
    .slice(-10)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
    .join('\n\n');

  const prompt = [
    contextLines.length > 0 ? contextLines.join('\n') : 'No verification report is currently open.',
    historySnippet ? `Conversation so far:\n${historySnippet}` : '',
    `User question:\n${params.userMessage.trim()}`,
  ]
    .filter(Boolean)
    .join('\n\n---\n\n');

  const systemInstruction = `You are the TRUTHGUARD AI Assistant, a calm, accurate fact-checking guide embedded inside the TRUTHGUARD AI misinformation detection platform.

Guidelines:
1. Respond clearly, helpfully, and concisely in ${langName}.
2. Help users understand misinformation, explain verification reports (using only the real report context provided), and guide them on using Text Check, Image Check, Video Check, URL Check, Voice Assistant, and Verification History.
3. NEVER invent facts, fake statistics, fabricated quotes, citations, or source URLs.
4. If the user asks you to confirm whether a current/breaking claim is true and there is insufficient verified evidence in the provided report context, clearly state that the claim is UNVERIFIED until checked with credible live sources, and recommend running Text Check or URL Check.
5. Keep answers concise (usually 2-5 short sentences or a brief bullet list) so they read naturally both as chat text and when read aloud via Text-to-Speech. Do not use complex markdown tables.`;

  try {
    const candidates = [PRIMARY_MODEL, SECONDARY_MODEL].filter((m) => !isModelOnCooldown(m));
    if (candidates.length === 0) {
      throw new VerificationApiError(
        'Free-tier AI models are temporarily on quota cooldown (HTTP 429). Please wait a few minutes and try again.',
        429
      );
    }

    let interaction;
    let lastErr: unknown = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const model = candidates[i];
      try {
        interaction = await executeWithRetry(
          () =>
            withTimeout(
              ai.interactions.create({
                model,
                system_instruction: systemInstruction,
                input: prompt,
                generation_config: { thinking_level: model === PRIMARY_MODEL ? 'minimal' : 'low' },
                store: false,
              }),
              GEMINI_CALL_TIMEOUT_MS,
              `Gemini chat (${model})`
            ),
          { maxRetries: 1, baseDelayMs: 650, skipRetryOnHardQuota: true }
        );
        break;
      } catch (err) {
        lastErr = err;
        if (isRateLimitOrQuotaError(err) && isHardQuotaExhausted(err)) {
          recordModelCooldown(model, err);
        }
        const canFallback =
          i < candidates.length - 1 &&
          (isRateLimitOrQuotaError(err) || isTransientError(err) || isTimeoutOrAbortError(err));
        if (!canFallback) throw err;
      }
    }

    if (!interaction) {
      throw lastErr ?? new Error('Assistant failed to respond.');
    }

    const reply = interaction.output_text?.trim();
    if (!reply) {
      throw new VerificationApiError('Assistant returned an empty response. Please try again.', 502);
    }
    return reply;
  } catch (error) {
    handleGeminiError(error);
  }
}

export async function synthesizeSpeech(params: {
  text: string;
  language: AppLanguage;
  voice?: GeminiTtsVoiceId;
  speakingRate?: number;
}): Promise<TtsSynthesisResponse> {
  const cleanText = params.text.trim().slice(0, 2200);
  if (!cleanText) {
    throw new VerificationApiError('No text provided for speech synthesis.', 400);
  }

  const languageCode = LANGUAGE_BCP47[params.language] ?? 'en-US';
  const speakingRate = Math.max(0.7, Math.min(1.6, params.speakingRate ?? 1.0));
  const voiceName: GeminiTtsVoiceId = params.voice ?? 'Kore';
  const ttsCacheKey = hashCacheKey([languageCode, voiceName, speakingRate.toFixed(2), cleanText]);

  const cachedAudio = getBoundedCache(ttsCache, ttsCacheKey);
  if (cachedAudio) {
    return cachedAudio;
  }

  // Pre-check TTS cooldown so browser SpeechSynthesis takes over immediately on quota exhaustion
  if (Date.now() < ttsCooldownUntil) {
    throw new VerificationApiError(
      'AI speech synthesis quota is temporarily paused (HTTP 429). Browser speech playback is used automatically.',
      429
    );
  }

  // Gemini 3.8 Flash Lite TTS via dedicated v1beta audioAi client
  ensureApiKey();

  try {
    const interaction = await executeWithRetry(
      () =>
        withTimeout(
          audioAi.interactions.create({
            model: TTS_MODEL,
            input: [
              {
                type: 'text',
                text: cleanText,
                annotations: [
                  {
                    type: 'speech_metadata',
                    style: 'Clear, calm, articulate fact-checking assistant',
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [
                {
                  language: languageCode,
                  voice: voiceName,
                },
              ],
            },
            store: false,
          }),
          GEMINI_CALL_TIMEOUT_MS,
          'Gemini TTS'
        ),
      { maxRetries: 1, baseDelayMs: 650, skipRetryOnHardQuota: true }
    );

    const audio = interaction.output_audio;
    if (!audio?.data) {
      throw new VerificationApiError(
        'Gemini TTS did not return audio data. Browser speech synthesis will be used instead.',
        502
      );
    }

    ttsCooldownUntil = 0;
    const result: TtsSynthesisResponse = {
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
      provider: 'gemini_tts',
    };
    setBoundedCache(ttsCache, ttsCacheKey, result, MAX_TTS_CACHE);
    return result;
  } catch (error) {
    if (isRateLimitOrQuotaError(error)) {
      ttsCooldownUntil = Date.now() + HARD_TTS_COOLDOWN_MS;
    }
    handleGeminiError(error);
  }
}

