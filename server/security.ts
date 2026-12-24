import dns from 'node:dns/promises';
import net from 'node:net';

export const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png']);
export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_VIDEO_INLINE_BYTES = 12 * 1024 * 1024; // 12 MB
export const MAX_FRAME_BYTES = 2 * 1024 * 1024; // 2 MB per extracted frame
export const MAX_URL_RESPONSE_BYTES = 1_500_000; // 1.5 MB
export const URL_FETCH_TIMEOUT_MS = 4500;

export function sanitizeHttpUrl(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return rawUrl;
  }
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function isPrivateIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().split('%')[0];
  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // fc00::/7
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
    return true; // fe80::/10
  }
  if (ip.startsWith('ff')) return true; // multicast
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return isPrivateIpv4(mapped);
    }
    return true;
  }
  return false;
}

function isBlockedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip);
  return true;
}

export async function validateSafeExternalUrl(rawUrl: string): Promise<{
  ok: true;
  url: URL;
} | {
  ok: false;
  reason: string;
}> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Please enter a valid news article URL (starting with https:// or http://).' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only http:// and https:// article URLs are supported.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URLs containing embedded credentials are not allowed.' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    return { ok: false, reason: 'Private or local network URLs cannot be verified.' };
  }

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      return { ok: false, reason: 'Private, loopback, or reserved IP addresses are not permitted.' };
    }
    return { ok: true, url: parsed };
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (records.length === 0) {
      return { ok: false, reason: 'Could not resolve the domain name for this URL.' };
    }
    for (const record of records) {
      if (isBlockedIp(record.address)) {
        return { ok: false, reason: 'This URL resolves to a restricted network address and cannot be fetched.' };
      }
    }
  } catch {
    return { ok: false, reason: 'Unable to resolve the host for this URL. Check the web address and try again.' };
  }

  return { ok: true, url: parsed };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number.parseInt(num, 10);
      return Number.isFinite(code) && code > 0 && code < 1114112 ? String.fromCodePoint(code) : '';
    });
}

function extractMetaContent(html: string, attrName: string, attrValue: string): string | undefined {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `<meta[^>]*${attrName}=["']${escaped}["'][^>]*content=["']([^"']+)["'][^>]*>|<meta[^>]*content=["']([^"']+)["'][^>]*${attrName}=["']${escaped}["'][^>]*>`,
    'i'
  );
  const match = html.match(pattern);
  const raw = match?.[1] ?? match?.[2];
  return raw ? decodeHtmlEntities(raw).trim() : undefined;
}

export interface UrlDerivedMetadata {
  inferredTitleFromUrl?: string;
  inferredDateFromUrl?: string;
}

export function extractMetadataFromUrl(rawUrl: string): UrlDerivedMetadata {
  try {
    const parsed = new URL(rawUrl);
    const decodedPath = decodeURIComponent(parsed.pathname || '');

    // Extract publication date hints like /2023/07/12/ or 2024-01-10
    let inferredDateFromUrl: string | undefined;
    const slashDate = decodedPath.match(/\/(20\d{2}|19\d{2})\/(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])(?:\/|$)/);
    const dashDate = decodedPath.match(/(20\d{2}|19\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/);
    if (slashDate) {
      inferredDateFromUrl = `${slashDate[1]}-${slashDate[2]}-${slashDate[3]}`;
    } else if (dashDate) {
      inferredDateFromUrl = `${dashDate[1]}-${dashDate[2]}-${dashDate[3]}`;
    }

    // Extract readable slug words from the last meaningful path segment (never fetches anything)
    const segments = decodedPath
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !/^(index|default|article|story|news|world|science|politics|business|tech|sports|amp)$/i.test(s));
    const lastSeg = segments[segments.length - 1] || '';
    const cleanedSlug = lastSeg
      .replace(/\.(html?|php|aspx?|shtml|jsp)$/i, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\b(20\d{2}|19\d{2})\b/g, ' ')
      .replace(/\b\d{5,}\b/g, ' ') // strip opaque numeric IDs
      .replace(/\s+/g, ' ')
      .trim();

    const inferredTitleFromUrl =
      cleanedSlug.split(' ').filter((w) => w.length >= 2).length >= 2 && cleanedSlug.length <= 160
        ? cleanedSlug
        : undefined;

    return { inferredTitleFromUrl, inferredDateFromUrl };
  } catch {
    return {};
  }
}

export interface FetchedArticleResult {
  status: 'fetched' | 'inaccessible' | 'partial';
  httpStatus?: number;
  submittedUrl: string;
  finalUrl?: string;
  domain: string;
  title?: string;
  authorOrOutlet?: string;
  publishedDate?: string;
  inferredTitleFromUrl?: string;
  inferredDateFromUrl?: string;
  fallbackReason?: string;
  textContent: string;
  excerpt: string;
  message?: string;
}

export async function safelyFetchArticle(submittedUrl: string): Promise<FetchedArticleResult> {
  const domain = extractDomain(submittedUrl);
  let currentUrl = submittedUrl;
  const maxRedirects = 3;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const check = await validateSafeExternalUrl(currentUrl);
    if (!check.ok) {
      throw new Error(check.reason);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), URL_FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; TruthGuardFactVerifier/1.0)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location || hop === maxRedirects) {
          const urlMeta = extractMetadataFromUrl(currentUrl);
          return {
            status: 'inaccessible',
            httpStatus: response.status,
            submittedUrl,
            finalUrl: currentUrl,
            domain: extractDomain(currentUrl),
            inferredTitleFromUrl: urlMeta.inferredTitleFromUrl,
            inferredDateFromUrl: urlMeta.inferredDateFromUrl,
            fallbackReason: `HTTP ${response.status} redirect loop or missing destination header`,
            textContent: '',
            excerpt: '',
            message: 'The website redirected too many times or omitted a destination header. Falling back to independent free news search.',
          };
        }
        currentUrl = new URL(location, check.url).toString();
        continue;
      }

      if (!response.ok) {
        const targetDomain = extractDomain(currentUrl);
        const urlMeta = extractMetadataFromUrl(currentUrl);
        const serverHeader = (response.headers.get('server') || '').trim();
        const hasCfRay = Boolean(response.headers.get('cf-ray'));
        const protectionHint = serverHeader
          ? `${serverHeader}${hasCfRay && !/cloudflare/i.test(serverHeader) ? ' / Cloudflare' : ''}`
          : hasCfRay
            ? 'Cloudflare'
            : '';

        let message: string;
        let fallbackReason: string;
        if (response.status === 403) {
          fallbackReason = protectionHint
            ? `HTTP 403 Forbidden (${protectionHint} blocked automated access)`
            : 'HTTP 403 Forbidden (site blocked automated access)';
          message =
            `HTTP 403 Forbidden: ${targetDomain} blocked direct automated server access` +
            `${protectionHint ? ` (${protectionHint} protection/WAF)` : ''}. ` +
            `TRUTHGUARD AI never bypasses paywalls, logins, or access controls. Falling back to independent free news search (GDELT, Google News RSS, public RSS feeds, and official sources).`;
        } else if (response.status === 401) {
          fallbackReason = protectionHint
            ? `HTTP 401 Unauthorized (${protectionHint} requires authorization or blocks bots)`
            : 'HTTP 401 Unauthorized (login or access control required)';
          message =
            `HTTP 401 Unauthorized: ${targetDomain} requires authentication or blocks automated requests` +
            `${protectionHint ? ` (${protectionHint})` : ''}. ` +
            `Falling back to independent free news search without bypassing access controls.`;
        } else if (response.status === 451) {
          fallbackReason = 'HTTP 451 Unavailable For Legal Reasons';
          message = `HTTP 451: ${targetDomain} restricted direct access for legal/regional reasons. Falling back to independent free news search.`;
        } else if (response.status === 429) {
          fallbackReason = 'HTTP 429 Too Many Requests (rate limited by publisher)';
          message = `HTTP 429: ${targetDomain} temporarily rate-limited direct fetching. Falling back to independent free news search.`;
        } else {
          fallbackReason = `HTTP ${response.status} response from ${targetDomain}`;
          message = `The site returned HTTP ${response.status}. Direct article text could not be fetched; falling back to independent free news search.`;
        }

        return {
          status: 'inaccessible',
          httpStatus: response.status,
          submittedUrl,
          finalUrl: currentUrl,
          domain: targetDomain,
          inferredTitleFromUrl: urlMeta.inferredTitleFromUrl,
          inferredDateFromUrl: urlMeta.inferredDateFromUrl,
          fallbackReason,
          textContent: '',
          excerpt: '',
          message,
        };
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('text/html') && !contentType.includes('text/plain') && !contentType.includes('application/xhtml')) {
        const urlMeta = extractMetadataFromUrl(currentUrl);
        return {
          status: 'inaccessible',
          httpStatus: response.status,
          submittedUrl,
          finalUrl: currentUrl,
          domain: extractDomain(currentUrl),
          inferredTitleFromUrl: urlMeta.inferredTitleFromUrl,
          inferredDateFromUrl: urlMeta.inferredDateFromUrl,
          fallbackReason: `Unsupported content type (${contentType.split(';')[0] || 'unknown'})`,
          textContent: '',
          excerpt: '',
          message: 'The URL did not return readable HTML or text article content. Falling back to independent free news search.',
        };
      }

      const reader = response.body?.getReader();
      let received = 0;
      const chunks: Uint8Array[] = [];
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            received += value.byteLength;
            if (received > MAX_URL_RESPONSE_BYTES) {
              chunks.push(value.subarray(0, Math.max(0, value.byteLength - (received - MAX_URL_RESPONSE_BYTES))));
              await reader.cancel();
              break;
            }
            chunks.push(value);
          }
        }
      }

      const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      const rawBody = buffer.toString('utf8');

      if (contentType.includes('text/plain')) {
        const cleaned = rawBody.replace(/\s+/g, ' ').trim().slice(0, 18000);
        return {
          status: cleaned.length > 200 ? 'fetched' : 'partial',
          submittedUrl,
          finalUrl: currentUrl,
          domain: extractDomain(currentUrl),
          textContent: cleaned,
          excerpt: cleaned.slice(0, 500),
          message: cleaned.length <= 200 ? 'Only minimal text could be extracted from the page.' : undefined,
        };
      }

      const titleMatch = rawBody.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title =
        extractMetaContent(rawBody, 'property', 'og:title') ||
        extractMetaContent(rawBody, 'name', 'twitter:title') ||
        (titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : undefined);

      const authorOrOutlet =
        extractMetaContent(rawBody, 'property', 'og:site_name') ||
        extractMetaContent(rawBody, 'name', 'author') ||
        extractMetaContent(rawBody, 'property', 'article:author') ||
        extractDomain(currentUrl);

      const publishedDate =
        extractMetaContent(rawBody, 'property', 'article:published_time') ||
        extractMetaContent(rawBody, 'name', 'pubdate') ||
        extractMetaContent(rawBody, 'name', 'publish-date') ||
        extractMetaContent(rawBody, 'name', 'date');

      const metaDescription =
        extractMetaContent(rawBody, 'property', 'og:description') ||
        extractMetaContent(rawBody, 'name', 'description') ||
        '';

      const articleBlockMatch = rawBody.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
      const sourceHtml = articleBlockMatch ? articleBlockMatch[1] : rawBody;

      const stripped = sourceHtml
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(script|style|noscript|svg|iframe|nav|footer|header|aside)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<\/(p|div|li|h1|h2|h3|h4|blockquote|br)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');

      const lines = decodeHtmlEntities(stripped)
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter((line) => line.length >= 25);

      const combinedText = [
        title ? `Headline: ${title}` : '',
        metaDescription ? `Description: ${metaDescription}` : '',
        lines.join('\n'),
      ]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 18000);

      const bodyLength = lines.join(' ').length;
      if (bodyLength < 160 && metaDescription.length < 60) {
        return {
          status: 'partial',
          submittedUrl,
          finalUrl: currentUrl,
          domain: extractDomain(currentUrl),
          title,
          authorOrOutlet,
          publishedDate,
          textContent: combinedText,
          excerpt: (metaDescription || combinedText).slice(0, 480),
          message:
            'The site appears to use client-side rendering, a paywall, or anti-bot protections. Available metadata was extracted and cross-checked with web search.',
        };
      }

      return {
        status: 'fetched',
        submittedUrl,
        finalUrl: currentUrl,
        domain: extractDomain(currentUrl),
        title,
        authorOrOutlet,
        publishedDate,
        textContent: combinedText,
        excerpt: (lines.slice(0, 3).join(' ') || metaDescription).slice(0, 520),
      };
    } catch (error) {
      const message =
        error instanceof Error && error.name === 'AbortError'
          ? 'The website timed out before responding. Verification will rely on live web search.'
          : 'Could not reach the website directly. Verification will rely on live web search.';
      return {
        status: 'inaccessible',
        submittedUrl,
        finalUrl: currentUrl,
        domain,
        textContent: '',
        excerpt: '',
        message,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    status: 'inaccessible',
    submittedUrl,
    domain,
    textContent: '',
    excerpt: '',
    message: 'Unable to retrieve the article content after redirects.',
  };
}

export function stripBase64DataUrl(raw: string): { base64: string; detectedMime?: string } {
  const trimmed = raw.trim();
  const dataUrlMatch = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    return {
      detectedMime: dataUrlMatch[1].toLowerCase(),
      base64: dataUrlMatch[2].replace(/\s+/g, ''),
    };
  }
  return { base64: trimmed.replace(/\s+/g, '') };
}

export function detectImageMimeFromMagicBytes(buf: Buffer): 'image/jpeg' | 'image/png' | null {
  if (buf.length < 8) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  return null;
}

export function detectVideoMimeFromMagicBytes(buf: Buffer): 'video/mp4' | 'video/webm' | 'video/quicktime' | null {
  if (buf.length < 12) return null;
  // WebM / Matroska EBML header: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return 'video/webm';
  }
  // ISO BMFF (MP4 / MOV): bytes 4..7 == 'ftyp'
  const ftyp = buf.subarray(4, 8).toString('ascii');
  if (ftyp === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  return null;
}

export function validateBase64Payload(raw: string): Buffer | null {
  const { base64 } = stripBase64DataUrl(raw);
  if (!base64 || base64.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/=]+$/.test(base64)) return null;
  try {
    return Buffer.from(base64, 'base64');
  } catch {
    return null;
  }
}
