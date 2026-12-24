import crypto from 'node:crypto';
import type {
  AppLanguage,
  FreeSearchMetadata,
  SearchProviderId,
  SearchProviderStatus,
  SourceLink,
} from '../shared/types.ts';
import {
  getCachedSearchResults,
  purgeExpiredSearchCache,
  setCachedSearchResults,
} from './db.ts';
import { extractDomain, sanitizeHttpUrl, validateSafeExternalUrl } from './security.ts';

export interface RetrievedNewsArticle {
  title: string;
  url: string;
  domain: string;
  publisher: string;
  publishedDate?: string;
  snippet?: string;
  provider: SearchProviderId;
  credibilityTier: 'high' | 'reference' | 'standard';
  relevanceScore: number;
}

interface FeedConfig {
  name: string;
  url: string;
  credibilityTier: 'high' | 'reference' | 'standard';
}

const DEFAULT_RSS_FEEDS: FeedConfig[] = [
  { name: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml', credibilityTier: 'high' },
  { name: 'BBC Technology', url: 'https://feeds.bbci.co.uk/news/technology/rss.xml', credibilityTier: 'high' },
  { name: 'NPR News', url: 'https://feeds.npr.org/1001/rss.xml', credibilityTier: 'high' },
  { name: 'The Guardian', url: 'https://www.theguardian.com/world/rss', credibilityTier: 'high' },
  { name: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml', credibilityTier: 'standard' },
  { name: 'NASA Breaking News', url: 'https://www.nasa.gov/rss/dyn/breaking_news.rss', credibilityTier: 'reference' },
  { name: 'UN News', url: 'https://news.un.org/feed/subscribe/en/news/all/rss.xml', credibilityTier: 'reference' },
  { name: 'GOV.UK Official News', url: 'https://www.gov.uk/search/news-and-communications.atom', credibilityTier: 'reference' },
  { name: 'The Hindu', url: 'https://www.thehindu.com/news/national/feeder/default.rss', credibilityTier: 'high' },
];

const HIGH_CREDIBILITY_DOMAINS = new Set([
  'reuters.com',
  'apnews.com',
  'bbc.com',
  'bbc.co.uk',
  'npr.org',
  'theguardian.com',
  'nytimes.com',
  'washingtonpost.com',
  'nature.com',
  'science.org',
  'thehindu.com',
  'nasa.gov',
  'esa.int',
  'who.int',
  'cdc.gov',
  'nih.gov',
  'pib.gov.in',
  'isro.gov.in',
  'indianexpress.com',
  'hindustantimes.com',
  'ndtv.com',
  'newscientist.com',
  'un.org',
  'news.un.org',
  'gov.uk',
  'factcheck.org',
  'snopes.com',
  'politifact.com',
  'altnews.in',
  'boomlive.in',
]);

const SOCIAL_MEDIA_EXCLUDED_DOMAINS = new Set([
  'facebook.com',
  'instagram.com',
  'tiktok.com',
  'twitter.com',
  'x.com',
  'reddit.com',
  'pinterest.com',
  'threads.net',
  'linkedin.com',
]);

const REFERENCE_DOMAINS = new Set([
  'wikipedia.org',
  'en.wikipedia.org',
  'britannica.com',
  'nasa.gov',
  'esa.int',
  'who.int',
  'cdc.gov',
  'nih.gov',
]);

const SEARCH_TIMEOUT_MS = 4000;
const GDELT_TIMEOUT_MS = 2500;
const RSS_FEED_TIMEOUT_MS = 3000;
const WIKIPEDIA_TIMEOUT_MS = 3500;
const MAX_ARTICLES_PER_PROVIDER = 5;
const MAX_TOTAL_ARTICLES = 10;
const MAX_RESPONSE_BYTES = 800_000;
const SEARCH_CACHE_TTL_MS = 15 * 60 * 1000; // 15 min
const RSS_CACHE_TTL_MS = 10 * 60 * 1000;    // 10 min
const GDELT_MIN_INTERVAL_MS = 1200;
const GDELT_COOLDOWN_MS = 30 * 60 * 1000;   // 30 min circuit breaker after timeout/unreachable
const GDELT_MAX_COOLDOWN_MS = 2 * 60 * 60 * 1000; // Cap exponential backoff at 2 hr
const GDELT_HEALTH_CACHE_KEY = 'health:gdelt';

interface GdeltHealthState {
  cooldownUntil: number;
  lastError: string | null;
  consecutiveTimeouts: number;
}

let lastGdeltCallAt = 0;
let gdeltCooldownUntil = 0;
let gdeltLastError: string | null = null;
let gdeltConsecutiveTimeouts = 0;
let gdeltHealthHydrated = false;

function getGdeltHealth(): GdeltHealthState {
  if (!gdeltHealthHydrated) {
    gdeltHealthHydrated = true;
    const persisted = getCachedSearchResults<GdeltHealthState>(GDELT_HEALTH_CACHE_KEY);
    if (persisted && persisted.cooldownUntil > Date.now()) {
      gdeltCooldownUntil = persisted.cooldownUntil;
      gdeltLastError = persisted.lastError;
      gdeltConsecutiveTimeouts = persisted.consecutiveTimeouts || 1;
    }
  }
  return {
    cooldownUntil: gdeltCooldownUntil,
    lastError: gdeltLastError,
    consecutiveTimeouts: gdeltConsecutiveTimeouts,
  };
}

function recordGdeltTimeout(message: string): void {
  gdeltConsecutiveTimeouts += 1;
  const durationMs = Math.min(
    GDELT_MAX_COOLDOWN_MS,
    GDELT_COOLDOWN_MS * Math.pow(2, Math.max(0, gdeltConsecutiveTimeouts - 1))
  );
  gdeltCooldownUntil = Date.now() + durationMs;
  gdeltLastError = message;
  setCachedSearchResults(
    GDELT_HEALTH_CACHE_KEY,
    'gdelt',
    'health',
    {
      cooldownUntil: gdeltCooldownUntil,
      lastError: gdeltLastError,
      consecutiveTimeouts: gdeltConsecutiveTimeouts,
    } satisfies GdeltHealthState,
    durationMs
  );
}

function resetGdeltHealth(): void {
  gdeltCooldownUntil = 0;
  gdeltLastError = null;
  gdeltConsecutiveTimeouts = 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getConfiguredRssFeeds(): FeedConfig[] {
  const custom = (process.env.RSS_FEEDS ?? process.env.NEWS_RSS_FEEDS)?.trim();
  if (!custom) return DEFAULT_RSS_FEEDS;
  const parsed: FeedConfig[] = [];
  for (const entry of custom.split(',')) {
    const clean = sanitizeHttpUrl(entry.trim());
    if (!clean) continue;
    parsed.push({
      name: extractDomain(clean),
      url: clean,
      credibilityTier: classifyCredibilityTier(clean),
    });
  }
  return parsed.length > 0 ? parsed : DEFAULT_RSS_FEEDS;
}

export function classifyCredibilityTier(rawUrl: string): 'high' | 'reference' | 'standard' {
  const domain = extractDomain(rawUrl).toLowerCase();
  if (
    domain.endsWith('.gov') ||
    domain.endsWith('.gov.in') ||
    domain.endsWith('.nic.in') ||
    domain.endsWith('.ac.in') ||
    domain.endsWith('.edu') ||
    domain.endsWith('.int')
  ) {
    return 'reference';
  }
  if (REFERENCE_DOMAINS.has(domain)) return 'reference';
  if (HIGH_CREDIBILITY_DOMAINS.has(domain)) return 'high';
  for (const trusted of HIGH_CREDIBILITY_DOMAINS) {
    if (domain.endsWith(`.${trusted}`)) return 'high';
  }
  return 'standard';
}

function isSocialMediaDomain(domain: string): boolean {
  const clean = domain.toLowerCase().replace(/^www\./, '');
  if (SOCIAL_MEDIA_EXCLUDED_DOMAINS.has(clean)) return true;
  for (const social of SOCIAL_MEDIA_EXCLUDED_DOMAINS) {
    if (clean.endsWith(`.${social}`)) return true;
  }
  return false;
}

function matchesDomain(candidateDomain: string, targetDomain: string): boolean {
  const c = candidateDomain.toLowerCase().replace(/^www\./, '');
  const t = targetDomain.toLowerCase().replace(/^www\./, '');
  if (!c || !t) return false;
  return c === t || c.endsWith(`.${t}`) || t.endsWith(`.${c}`);
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 1114112 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number.parseInt(num, 10);
      return Number.isFinite(code) && code > 0 && code < 1114112 ? String.fromCodePoint(code) : '';
    });
}

function stripHtmlTags(raw: string): string {
  return decodeXmlEntities(raw)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractXmlTag(block: string, tagName: string): string | undefined {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = block.match(re);
  if (!match?.[1]) return undefined;
  return decodeXmlEntities(match[1]).trim();
}

function parseGdeltDate(seendate: string | undefined): string | undefined {
  if (!seendate) return undefined;
  const m = seendate.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m) return seendate.slice(0, 20);
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

function normalizeDateIso(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }
  return trimmed.slice(0, 40);
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was',
  'one', 'our', 'out', 'has', 'have', 'this', 'that', 'with', 'from', 'they', 'been',
  'were', 'said', 'will', 'what', 'when', 'where', 'who', 'which', 'their', 'about',
  'into', 'more', 'than', 'then', 'them', 'very', 'just', 'after', 'over', 'also',
  'does', 'video', 'image', 'shows', 'footage', 'claim', 'claims', 'news', 'breaking',
  'viral', 'post', 'photo', 'clip', 'according', 'report', 'reports', 'people',
]);

function tokenize(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .split(/\s+/)
        .filter((tok) => tok.length >= 3 && !STOP_WORDS.has(tok))
    )
  );
}

function computeRelevanceScore(articleText: string, queryTokens: string[]): number {
  if (queryTokens.length === 0) return 0;
  const haystack = articleText.toLowerCase();
  let matched = 0;
  for (const tok of queryTokens) {
    if (haystack.includes(tok)) matched += 1;
  }
  return Number((matched / queryTokens.length).toFixed(3));
}

function hashKey(prefix: string, raw: string): string {
  return `${prefix}:${crypto.createHash('sha256').update(raw.toLowerCase().trim()).digest('hex').slice(0, 24)}`;
}

async function fetchTextWithSafety(
  rawUrl: string,
  timeoutMs: number,
  maxRetries = 1
): Promise<{ status: number; text: string; contentType: string }> {
  const check = await validateSafeExternalUrl(rawUrl);
  if (!check.ok) {
    throw new Error(`Unsafe URL blocked: ${check.reason}`);
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'TRUTHGUARD-AI/1.0 (Free News Verification)',
          Accept: 'application/json,application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.1',
        },
      });

      // Never retry HTTP 504 Gateway Timeout or 4xx client errors (except brief 429 backoff)
      if (response.status === 504) {
        throw new Error('HTTP 504 Gateway Timeout');
      }

      if (response.status === 429 || (response.status >= 500 && response.status !== 504)) {
        lastErr = new Error(`HTTP ${response.status}`);
        if (attempt < maxRetries) {
          await sleep(450 * Math.pow(2, attempt) + Math.floor(Math.random() * 200));
          continue;
        }
        throw lastErr;
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > MAX_RESPONSE_BYTES) {
              chunks.push(value.subarray(0, Math.max(0, value.byteLength - (total - MAX_RESPONSE_BYTES))));
              await reader.cancel();
              break;
            }
            chunks.push(value);
          }
        }
      }
      const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
      return { status: response.status, text, contentType };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isAbortOrTimeout =
        (err instanceof Error && err.name === 'AbortError') ||
        /HTTP 504|timed out|ETIMEDOUT|aborted/i.test(msg);
      const isHttpClientErr = /HTTP 40[0-9]|Unsafe URL blocked/i.test(msg);
      // Do not retry HTTP 504, timeouts, or 4xx errors
      if (isAbortOrTimeout || isHttpClientErr || attempt >= maxRetries) {
        throw err;
      }
      await sleep(450 * Math.pow(2, attempt));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastErr ?? new Error('Request failed');
}

function parseRssOrAtomXml(
  xmlText: string,
  defaultPublisher: string,
  provider: 'rss' | 'google_news_rss',
  credibilityTierOverride?: 'high' | 'reference' | 'standard'
): Array<Omit<RetrievedNewsArticle, 'relevanceScore'>> {
  const trimmed = xmlText.trim();
  if (!trimmed || trimmed.startsWith('<!DOCTYPE html') || trimmed.startsWith('<html')) {
    return [];
  }

  const items: Array<Omit<RetrievedNewsArticle, 'relevanceScore'>> = [];

  // RSS 2.0 <item> blocks
  const itemMatches = trimmed.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) ?? [];
  for (const block of itemMatches.slice(0, 40)) {
    const rawTitle = extractXmlTag(block, 'title');
    const rawLink = extractXmlTag(block, 'link');
    const cleanUrl = sanitizeHttpUrl(rawLink);
    if (!rawTitle || !cleanUrl) continue;

    const sourceTagMatch = block.match(/<source\b([^>]*)>([\s\S]*?)<\/source>/i);
    const sourceTag = sourceTagMatch?.[2] ? decodeXmlEntities(sourceTagMatch[2]).trim() : undefined;
    const sourceUrlAttrMatch = sourceTagMatch?.[1]?.match(/\burl=["']([^"']+)["']/i);
    const sourceUrlAttr = sourceUrlAttrMatch?.[1] ? sanitizeHttpUrl(decodeXmlEntities(sourceUrlAttrMatch[1])) : null;
    const rawDesc = extractXmlTag(block, 'description') ?? extractXmlTag(block, 'content:encoded');
    const rawDate = extractXmlTag(block, 'pubDate') ?? extractXmlTag(block, 'dc:date');

    let title = stripHtmlTags(rawTitle);
    let publisher = sourceTag ? stripHtmlTags(sourceTag) : defaultPublisher;
    if (provider === 'google_news_rss' && !sourceTag && title.includes(' - ')) {
      const idx = title.lastIndexOf(' - ');
      publisher = title.slice(idx + 3).trim() || defaultPublisher;
      title = title.slice(0, idx).trim();
    }

    const domain = sourceUrlAttr ? extractDomain(sourceUrlAttr) : extractDomain(cleanUrl);
    const snippet = rawDesc ? stripHtmlTags(rawDesc).slice(0, 320) : undefined;
    items.push({
      title,
      url: cleanUrl,
      domain,
      publisher: publisher || domain,
      publishedDate: normalizeDateIso(rawDate),
      snippet: snippet && snippet.length > 10 ? snippet : undefined,
      provider,
      credibilityTier: credibilityTierOverride ?? classifyCredibilityTier(sourceUrlAttr || cleanUrl),
    });
  }

  // Atom <entry> fallback
  if (items.length === 0) {
    const entryMatches = trimmed.match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) ?? [];
    for (const block of entryMatches.slice(0, 30)) {
      const rawTitle = extractXmlTag(block, 'title');
      const hrefMatch = block.match(/<link[^>]*href=["']([^"']+)["']/i);
      const cleanUrl = sanitizeHttpUrl(hrefMatch?.[1] ?? extractXmlTag(block, 'link'));
      if (!rawTitle || !cleanUrl) continue;
      const rawDate = extractXmlTag(block, 'published') ?? extractXmlTag(block, 'updated');
      const rawSummary = extractXmlTag(block, 'summary') ?? extractXmlTag(block, 'content');
      const domain = extractDomain(cleanUrl);
      items.push({
        title: stripHtmlTags(rawTitle),
        url: cleanUrl,
        domain,
        publisher: defaultPublisher || domain,
        publishedDate: normalizeDateIso(rawDate),
        snippet: rawSummary ? stripHtmlTags(rawSummary).slice(0, 320) : undefined,
        provider,
        credibilityTier: credibilityTierOverride ?? classifyCredibilityTier(cleanUrl),
      });
    }
  }

  return items;
}

// ==========================================
// PROVIDER A: GDELT DOC 2.0 API (FREE)
// ==========================================
async function searchGdelt(
  query: string,
  queryTokens: string[]
): Promise<{ articles: RetrievedNewsArticle[]; status: SearchProviderStatus }> {
  const started = Date.now();
  const cleanQuery = query.trim().slice(0, 180);
  if (!cleanQuery) {
    return {
      articles: [],
      status: { provider: 'gdelt', label: 'GDELT DOC API', status: 'skipped', resultCount: 0 },
    };
  }

  const cacheKey = hashKey('gdelt', cleanQuery);
  const cached = getCachedSearchResults<RetrievedNewsArticle[]>(cacheKey);
  if (cached) {
    return {
      articles: cached,
      status: {
        provider: 'gdelt',
        label: 'GDELT DOC API',
        status: cached.length > 0 ? 'ok' : 'empty',
        resultCount: cached.length,
        cached: true,
        latencyMs: Date.now() - started,
      },
    };
  }

  // Circuit breaker: skip GDELT immediately while on cooldown after timeout/failure
  const health = getGdeltHealth();
  if (Date.now() < health.cooldownUntil) {
    const remainingSec = Math.ceil((health.cooldownUntil - Date.now()) / 1000);
    return {
      articles: [],
      status: {
        provider: 'gdelt',
        label: 'GDELT DOC API',
        status: 'skipped',
        resultCount: 0,
        latencyMs: Date.now() - started,
        message: `${health.lastError || 'GDELT temporarily unreachable'} — skipped for ${remainingSec}s while Google News RSS, public RSS, and Wikipedia run.`,
      },
    };
  }

  // Request throttling for GDELT free API
  const wait = lastGdeltCallAt + GDELT_MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(Math.min(wait, 1200));
  lastGdeltCallAt = Date.now();

  try {
    const endpoint = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(
      cleanQuery
    )}&mode=artlist&maxrecords=${MAX_ARTICLES_PER_PROVIDER}&sort=hybridrel&format=json`;
    const { text } = await fetchTextWithSafety(endpoint, GDELT_TIMEOUT_MS, 0);

    let json: { articles?: Array<{ url?: string; title?: string; domain?: string; seendate?: string }> };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('GDELT returned non-JSON response');
    }

    const rawList = Array.isArray(json?.articles) ? json.articles : [];
    const articles: RetrievedNewsArticle[] = [];
    for (const item of rawList) {
      const cleanUrl = sanitizeHttpUrl(item.url);
      const title = item.title?.trim();
      if (!cleanUrl || !title) continue;
      const domain = item.domain?.trim() || extractDomain(cleanUrl);
      const relevanceScore = computeRelevanceScore(`${title} ${domain}`, queryTokens);
      articles.push({
        title,
        url: cleanUrl,
        domain,
        publisher: domain,
        publishedDate: parseGdeltDate(item.seendate),
        provider: 'gdelt',
        credibilityTier: classifyCredibilityTier(cleanUrl),
        relevanceScore,
      });
    }

    const limitedArticles = articles
      .sort((a, b) => b.relevanceScore - a.relevanceScore)
      .slice(0, MAX_ARTICLES_PER_PROVIDER);

    // Reset circuit breaker on success
    resetGdeltHealth();
    setCachedSearchResults(cacheKey, 'gdelt', cleanQuery, limitedArticles, SEARCH_CACHE_TTL_MS);
    return {
      articles: limitedArticles,
      status: {
        provider: 'gdelt',
        label: 'GDELT DOC API',
        status: limitedArticles.length > 0 ? 'ok' : 'empty',
        resultCount: limitedArticles.length,
        latencyMs: Date.now() - started,
      },
    };
  } catch (err) {
    const isTimeoutOr504 =
      (err instanceof Error && err.name === 'AbortError') ||
      (err instanceof Error && /504|timed out|aborted|ETIMEDOUT|ECONNRESET|fetch failed/i.test(err.message));
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? `GDELT request timed out (${GDELT_TIMEOUT_MS}ms)`
        : err instanceof Error
          ? err.message
          : 'GDELT unavailable';
    if (isTimeoutOr504) {
      recordGdeltTimeout(message);
      const mins = Math.round((gdeltCooldownUntil - Date.now()) / 60000);
      console.info(
        `[FREE_NEWS_SEARCH] GDELT unreachable for "${cleanQuery}" (${message}); paused for ${mins}m — using Google News RSS, RSS feeds, and Wikipedia.`
      );
      return {
        articles: [],
        status: {
          provider: 'gdelt',
          label: 'GDELT DOC API',
          status: 'skipped',
          resultCount: 0,
          latencyMs: Date.now() - started,
          message: `${message} — paused ${mins}m; falling back to Google News RSS, public RSS, and Wikipedia.`,
        },
      };
    }
    console.warn(`[FREE_NEWS_SEARCH] GDELT unavailable for "${cleanQuery}": ${message}`);
    return {
      articles: [],
      status: {
        provider: 'gdelt',
        label: 'GDELT DOC API',
        status: 'error',
        resultCount: 0,
        latencyMs: Date.now() - started,
        message,
      },
    };
  }
}

// ==========================================
// PROVIDER B1: GOOGLE NEWS RSS SEARCH (FREE)
// ==========================================
async function searchGoogleNewsRss(
  query: string,
  queryTokens: string[],
  language: AppLanguage
): Promise<{ articles: RetrievedNewsArticle[]; status: SearchProviderStatus }> {
  const started = Date.now();
  const cleanQuery = query.trim().slice(0, 180);
  if (!cleanQuery) {
    return {
      articles: [],
      status: { provider: 'google_news_rss', label: 'Google News RSS', status: 'skipped', resultCount: 0 },
    };
  }

  const locale =
    language === 'te'
      ? { hl: 'te-IN', gl: 'IN', ceid: 'IN:te' }
      : language === 'hi'
        ? { hl: 'hi-IN', gl: 'IN', ceid: 'IN:hi' }
        : { hl: 'en-US', gl: 'US', ceid: 'US:en' };

  const cacheKey = hashKey('gnrss', `${locale.hl}|${cleanQuery}`);
  const cached = getCachedSearchResults<RetrievedNewsArticle[]>(cacheKey);
  if (cached) {
    return {
      articles: cached,
      status: {
        provider: 'google_news_rss',
        label: 'Google News RSS',
        status: cached.length > 0 ? 'ok' : 'empty',
        resultCount: cached.length,
        cached: true,
        latencyMs: Date.now() - started,
      },
    };
  }

  try {
    // Always query English locale as well if localized query isn't Latin, for broader coverage
    const endpoint = `https://news.google.com/rss/search?q=${encodeURIComponent(cleanQuery)}&hl=${locale.hl}&gl=${locale.gl}&ceid=${locale.ceid}`;
    const { text } = await fetchTextWithSafety(endpoint, SEARCH_TIMEOUT_MS, 1);
    const parsed = parseRssOrAtomXml(text, 'Google News', 'google_news_rss');
    const articles: RetrievedNewsArticle[] = parsed
      .filter((item) => !isSocialMediaDomain(item.domain))
      .slice(0, 20)
      .map((item) => ({
        ...item,
        credibilityTier:
          item.domain && item.domain !== 'news.google.com'
            ? classifyCredibilityTier(`https://${item.domain}`)
            : classifyCredibilityTier(item.url),
        relevanceScore: computeRelevanceScore(
          `${item.title} ${item.snippet ?? ''} ${item.publisher}`,
          queryTokens
        ),
      }))
      .sort((a, b) => b.relevanceScore - a.relevanceScore)
      .slice(0, MAX_ARTICLES_PER_PROVIDER);

    setCachedSearchResults(cacheKey, 'google_news_rss', cleanQuery, articles, SEARCH_CACHE_TTL_MS);
    return {
      articles,
      status: {
        provider: 'google_news_rss',
        label: 'Google News RSS',
        status: articles.length > 0 ? 'ok' : 'empty',
        resultCount: articles.length,
        latencyMs: Date.now() - started,
      },
    };
  } catch (err) {
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? 'Google News RSS timed out'
        : err instanceof Error
          ? err.message
          : 'Google News RSS unavailable';
    console.warn(`[FREE_NEWS_SEARCH] Google News RSS error for "${cleanQuery}": ${message}`);
    return {
      articles: [],
      status: {
        provider: 'google_news_rss',
        label: 'Google News RSS',
        status: 'error',
        resultCount: 0,
        latencyMs: Date.now() - started,
        message,
      },
    };
  }
}

// ==========================================
// PROVIDER B2: CONFIGURABLE PUBLISHER RSS FEEDS
// ==========================================
async function searchPublisherRssFeeds(
  queryTokens: string[]
): Promise<{ articles: RetrievedNewsArticle[]; status: SearchProviderStatus }> {
  const started = Date.now();
  const feeds = getConfiguredRssFeeds();
  const allItems: Array<Omit<RetrievedNewsArticle, 'relevanceScore'>> = [];
  let succeededFeeds = 0;
  let allCached = true;

  await Promise.all(
    feeds.map(async (feed) => {
      const cacheKey = hashKey('rssfeed', feed.url);
      const cached = getCachedSearchResults<Array<Omit<RetrievedNewsArticle, 'relevanceScore'>>>(cacheKey);
      if (cached) {
        succeededFeeds += 1;
        allItems.push(...cached);
        return;
      }
      allCached = false;
      try {
        const { text } = await fetchTextWithSafety(feed.url, RSS_FEED_TIMEOUT_MS, 0);
        const parsed = parseRssOrAtomXml(text, feed.name, 'rss', feed.credibilityTier);
        if (parsed.length > 0) {
          succeededFeeds += 1;
          setCachedSearchResults(cacheKey, 'rss', feed.url, parsed, RSS_CACHE_TTL_MS);
          allItems.push(...parsed);
        }
      } catch (err) {
        console.warn(
          `[FREE_NEWS_SEARCH] RSS feed error (${feed.name}): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    })
  );

  if (succeededFeeds === 0) {
    return {
      articles: [],
      status: {
        provider: 'rss',
        label: 'Trusted RSS Feeds',
        status: 'error',
        resultCount: 0,
        latencyMs: Date.now() - started,
        message: 'Could not reach configured RSS news feeds.',
      },
    };
  }

  // Only keep articles that actually match the query tokens meaningfully
  const minThreshold = queryTokens.length >= 4 ? 0.34 : 0.45;
  const matched: RetrievedNewsArticle[] = allItems
    .map((item) => ({
      ...item,
      relevanceScore: computeRelevanceScore(`${item.title} ${item.snippet ?? ''}`, queryTokens),
    }))
    .filter((item) => item.relevanceScore >= minThreshold)
    .sort((a, b) => b.relevanceScore - a.relevanceScore)
    .slice(0, MAX_ARTICLES_PER_PROVIDER);

  return {
    articles: matched,
    status: {
      provider: 'rss',
      label: `Trusted RSS Feeds (${succeededFeeds}/${feeds.length})`,
      status: matched.length > 0 ? 'ok' : 'empty',
      resultCount: matched.length,
      cached: allCached,
      latencyMs: Date.now() - started,
    },
  };
}

// ==========================================
// PROVIDER C: WIKIPEDIA OPEN SEARCH API (FREE REFERENCE)
// ==========================================
async function searchWikipedia(
  query: string,
  queryTokens: string[]
): Promise<{ articles: RetrievedNewsArticle[]; status: SearchProviderStatus }> {
  const started = Date.now();
  const cleanQuery = query.trim().slice(0, 140);
  if (!cleanQuery) {
    return {
      articles: [],
      status: { provider: 'wikipedia', label: 'Wikipedia Reference', status: 'skipped', resultCount: 0 },
    };
  }

  const cacheKey = hashKey('wiki', cleanQuery);
  const cached = getCachedSearchResults<RetrievedNewsArticle[]>(cacheKey);
  if (cached) {
    return {
      articles: cached,
      status: {
        provider: 'wikipedia',
        label: 'Wikipedia Reference',
        status: cached.length > 0 ? 'ok' : 'empty',
        resultCount: cached.length,
        cached: true,
        latencyMs: Date.now() - started,
      },
    };
  }

  try {
    const endpoint = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      cleanQuery
    )}&format=json&srlimit=4&srprop=snippet|timestamp`;
    const { text } = await fetchTextWithSafety(endpoint, WIKIPEDIA_TIMEOUT_MS, 0);
    const json = JSON.parse(text) as {
      query?: {
        search?: Array<{ title?: string; snippet?: string; timestamp?: string }>;
      };
    };

    const hits = Array.isArray(json?.query?.search) ? json.query.search : [];
    const articles: RetrievedNewsArticle[] = [];
    for (const hit of hits) {
      if (!hit.title) continue;
      const slug = encodeURIComponent(hit.title.replace(/\s+/g, '_'));
      const url = `https://en.wikipedia.org/wiki/${slug}`;
      const snippet = hit.snippet ? stripHtmlTags(hit.snippet).slice(0, 320) : undefined;
      const relevanceScore = computeRelevanceScore(`${hit.title} ${snippet ?? ''}`, queryTokens);
      if (relevanceScore < 0.25) continue;
      articles.push({
        title: `${hit.title} — Wikipedia`,
        url,
        domain: 'en.wikipedia.org',
        publisher: 'Wikipedia',
        publishedDate: normalizeDateIso(hit.timestamp),
        snippet,
        provider: 'wikipedia',
        credibilityTier: 'reference',
        relevanceScore,
      });
    }

    setCachedSearchResults(cacheKey, 'wikipedia', cleanQuery, articles, SEARCH_CACHE_TTL_MS);
    return {
      articles,
      status: {
        provider: 'wikipedia',
        label: 'Wikipedia Reference',
        status: articles.length > 0 ? 'ok' : 'empty',
        resultCount: articles.length,
        latencyMs: Date.now() - started,
      },
    };
  } catch (err) {
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? 'Wikipedia search timed out'
        : err instanceof Error
          ? err.message
          : 'Wikipedia unavailable';
    return {
      articles: [],
      status: {
        provider: 'wikipedia',
        label: 'Wikipedia Reference',
        status: 'error',
        resultCount: 0,
        latencyMs: Date.now() - started,
        message,
      },
    };
  }
}

// ==========================================
// DEDUPLICATION & CONFIDENCE SCORING ENGINE
// ==========================================
function normalizeTitleFingerprint(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 90);
}

export function deduplicateArticles(articles: RetrievedNewsArticle[]): RetrievedNewsArticle[] {
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const unique: RetrievedNewsArticle[] = [];

  for (const art of articles) {
    const urlKey = art.url.toLowerCase().replace(/\/$/, '');
    const titleKey = normalizeTitleFingerprint(art.title);
    if (seenUrls.has(urlKey) || (titleKey.length >= 20 && seenTitles.has(titleKey))) {
      continue;
    }
    seenUrls.add(urlKey);
    if (titleKey.length >= 20) seenTitles.add(titleKey);
    unique.push(art);
  }
  return unique;
}

export function computeEvidenceConfidenceCeiling(
  sources: SourceLink[],
  articles: RetrievedNewsArticle[],
  userSourceCount: number
): {
  independentDomains: number;
  highCredibilityCount: number;
  freshArticlesCount: number;
  userSourcesCount: number;
  maxEvidenceConfidence: number;
} {
  const domainSet = new Set<string>();
  let highCredibilityCount = 0;
  let freshArticlesCount = 0;
  const now = Date.now();
  const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;

  for (const src of sources) {
    if (src.origin === 'submitted_url') continue;
    const dom = (src.publisher || src.domain).toLowerCase();
    if (!domainSet.has(dom)) {
      domainSet.add(dom);
      if (src.credibilityTier === 'high' || src.credibilityTier === 'reference') {
        highCredibilityCount += 1;
      }
    }
    if (src.publishedDate) {
      const ts = Date.parse(src.publishedDate);
      if (Number.isFinite(ts) && now - ts <= ninetyDaysMs) {
        freshArticlesCount += 1;
      }
    }
  }

  const independentDomains = domainSet.size;
  const avgRelevance =
    articles.length > 0
      ? articles.reduce((sum, a) => sum + a.relevanceScore, 0) / articles.length
      : userSourceCount > 0
        ? 0.7
        : 0;

  let maxConfidence = 25;
  if (independentDomains === 0) {
    maxConfidence = 30;
  } else if (independentDomains === 1) {
    maxConfidence = highCredibilityCount >= 1 || userSourceCount >= 1 ? 65 : 52;
  } else if (independentDomains === 2) {
    maxConfidence = highCredibilityCount >= 1 ? 78 : 68;
  } else if (independentDomains >= 3) {
    maxConfidence = highCredibilityCount >= 2 ? 90 : highCredibilityCount >= 1 ? 82 : 74;
  }

  // Boost slightly for strong relevance & freshness; reduce if weak relevance
  if (independentDomains > 0 && avgRelevance < 0.35) {
    maxConfidence = Math.min(maxConfidence, 55);
  }
  if (freshArticlesCount >= 2 && independentDomains >= 2) {
    maxConfidence = Math.min(95, maxConfidence + 4);
  }

  return {
    independentDomains,
    highCredibilityCount,
    freshArticlesCount,
    userSourcesCount: userSourceCount,
    maxEvidenceConfidence: maxConfidence,
  };
}

export async function searchFreeNews(
  rawQueries: string[],
  options: { language?: AppLanguage; excludeUrl?: string; excludeDomain?: string } = {}
): Promise<{
  articles: RetrievedNewsArticle[];
  sourceLinks: SourceLink[];
  meta: FreeSearchMetadata;
}> {
  // Periodic cache cleanup
  purgeExpiredSearchCache();

  const language: AppLanguage = options.language ?? 'en';
  const queries = Array.from(
    new Set(
      rawQueries
        .map((q) => q.replace(/\s+/g, ' ').trim())
        .filter((q) => q.length >= 3)
        .map((q) => q.slice(0, 140))
    )
  ).slice(0, 3);

  if (queries.length === 0) {
    return {
      articles: [],
      sourceLinks: [],
      meta: {
        mode: 'free_news_search',
        queries: [],
        totalUniqueArticles: 0,
        providers: [],
        allProvidersFailed: false,
      },
    };
  }

  const primaryQuery = queries[0];
  const secondaryQuery = queries[1];
  const allTokens = tokenize(queries.join(' '));
  const primaryTokens = tokenize(primaryQuery);

  const tasks: Array<Promise<{ articles: RetrievedNewsArticle[]; status: SearchProviderStatus }>> = [
    searchGdelt(primaryQuery, primaryTokens),
    searchGoogleNewsRss(primaryQuery, primaryTokens, language),
    searchPublisherRssFeeds(allTokens),
    searchWikipedia(primaryQuery, primaryTokens),
  ];

  // Add second query on fast Google News RSS for multi-claim coverage
  if (secondaryQuery) {
    tasks.push(searchGoogleNewsRss(secondaryQuery, tokenize(secondaryQuery), language));
  }

  const settled = await Promise.all(tasks);
  const statuses: SearchProviderStatus[] = settled.map((s) => s.status);
  const rawArticles = settled.flatMap((s) => s.articles);

  const normalizeForExclude = (u: string): string => {
    try {
      const parsed = new URL(u);
      return `${parsed.origin}${parsed.pathname}`.toLowerCase().replace(/\/+$/, '');
    } catch {
      return u.toLowerCase().replace(/\/+$/, '');
    }
  };
  const excludeNorm = options.excludeUrl ? normalizeForExclude(options.excludeUrl) : null;
  const excludeDomain = options.excludeDomain?.trim().toLowerCase() || null;
  const filtered = rawArticles.filter((a) => {
    if (excludeNorm && normalizeForExclude(a.url) === excludeNorm) return false;
    if (excludeDomain && (matchesDomain(a.domain, excludeDomain) || matchesDomain(extractDomain(a.url), excludeDomain))) {
      return false;
    }
    if (a.provider === 'google_news_rss' && isSocialMediaDomain(a.domain)) {
      return false;
    }
    return true;
  });

  const uniqueArticles = deduplicateArticles(filtered)
    .sort((a, b) => {
      const credWeight = (t: RetrievedNewsArticle['credibilityTier']) =>
        t === 'high' ? 0.15 : t === 'reference' ? 0.12 : 0;
      return b.relevanceScore + credWeight(b.credibilityTier) - (a.relevanceScore + credWeight(a.credibilityTier));
    })
    .slice(0, MAX_TOTAL_ARTICLES);

  const sourceLinks: SourceLink[] = uniqueArticles.map((art) => ({
    title: art.title,
    url: art.url,
    domain: art.domain,
    publisher: art.publisher,
    publishedDate: art.publishedDate,
    snippet: art.snippet,
    origin: art.provider === 'gdelt' || art.provider === 'google_news_rss' || art.provider === 'rss' || art.provider === 'wikipedia'
      ? art.provider
      : 'rss',
    provider: art.provider,
    credibilityTier: art.credibilityTier,
    accessType: 'search_based',
  }));

  const activeStatuses = statuses.filter((s) => s.status !== 'skipped');
  const allProvidersFailed =
    activeStatuses.length > 0 && activeStatuses.every((s) => s.status === 'error');

  const providerSummary = statuses
    .map((s) => `${s.provider}:${s.status}(${s.resultCount})`)
    .join(',');
  if (allProvidersFailed) {
    console.warn(
      `[FREE_NEWS_SEARCH] All providers unavailable for queries=${JSON.stringify(queries)} providers=${providerSummary}`
    );
  } else {
    console.info(
      `[FREE_NEWS_SEARCH] queries=${JSON.stringify(queries)} unique=${uniqueArticles.length} providers=${providerSummary}`
    );
  }

  return {
    articles: uniqueArticles,
    sourceLinks,
    meta: {
      mode: 'free_news_search',
      queries,
      totalUniqueArticles: uniqueArticles.length,
      providers: statuses,
      allProvidersFailed,
    },
  };
}

export function buildFreeNewsPromptBlock(articles: RetrievedNewsArticle[]): string {
  if (articles.length === 0) return '';
  const blocks = articles.map((art, idx) => {
    const lines = [
      `RETRIEVED SOURCE ${idx + 1} [${art.provider.toUpperCase()} · ${art.credibilityTier} credibility]:`,
      `Title: ${art.title}`,
      `Publisher / Website: ${art.publisher} (${art.domain})`,
      `URL: ${art.url}`,
    ];
    if (art.publishedDate) lines.push(`Published: ${art.publishedDate}`);
    if (art.snippet) lines.push(`Excerpt: ${art.snippet}`);
    return lines.join('\n');
  });
  return `\n\nLIVE FREE NEWS SEARCH RESULTS (REAL RETRIEVED ARTICLES — DO NOT FABRICATE OTHER URLS):\n${blocks.join('\n\n')}`.slice(
    0,
    18000
  );
}

export function getFreeNewsProvidersSummary() {
  const health = getGdeltHealth();
  const gdeltCooldownRemainingSec =
    Date.now() < health.cooldownUntil ? Math.ceil((health.cooldownUntil - Date.now()) / 1000) : 0;
  return {
    mode: 'free_news_search' as const,
    paidSearchGroundingRemoved: true,
    maxArticlesPerProvider: MAX_ARTICLES_PER_PROVIDER,
    timeoutsMs: {
      gdelt: GDELT_TIMEOUT_MS,
      googleNewsRss: SEARCH_TIMEOUT_MS,
      publisherRss: RSS_FEED_TIMEOUT_MS,
      wikipedia: WIKIPEDIA_TIMEOUT_MS,
    },
    providers: [
      {
        id: 'gdelt',
        name: 'GDELT DOC 2.0 API',
        cost: 'Free (no API key)',
        status: gdeltCooldownRemainingSec > 0 ? 'cooldown' : 'configured',
        cooldownRemainingSec: gdeltCooldownRemainingSec,
        lastError: gdeltCooldownRemainingSec > 0 ? gdeltLastError : undefined,
      },
      { id: 'google_news_rss', name: 'Google News RSS Search', cost: 'Free (no API key)', status: 'configured' },
      {
        id: 'rss',
        name: 'Trusted Publisher RSS Feeds',
        cost: 'Free (no API key)',
        feedCount: getConfiguredRssFeeds().length,
        feeds: getConfiguredRssFeeds().map((f) => ({ name: f.name, url: f.url })),
      },
      { id: 'wikipedia', name: 'Wikipedia Open Search API', cost: 'Free (no API key)', status: 'configured' },
      { id: 'user_provided', name: 'User-Provided Source URLs', cost: 'Free (SSRF-safe direct fetch)', status: 'configured' },
    ],
  };
}
