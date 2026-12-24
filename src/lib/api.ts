import type {
  AppLanguage,
  AuthResponse,
  ChatConversation,
  ChatMessage,
  DashboardStats,
  GeminiTtsVoiceId,
  InputType,
  ReportListItem,
  TtsSynthesisResponse,
  UserProfile,
  Verdict,
  VerificationReport,
} from '../../shared/types.ts';

// Keep auth Bearer token strictly in JavaScript memory (never in localStorage/sessionStorage)
let authToken: string | null = null;
let onUnauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedHandler = handler;
}

function buildHeaders(includeJson = false): HeadersInit {
  const headers: Record<string, string> = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
  return headers;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const VERIFY_TIMEOUT_MS = 55_000;
const AI_AUX_TIMEOUT_MS = 25_000;

async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(
        'The request timed out before completing. Please try again with a shorter clip or fewer source URLs.'
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

async function parseApiResponse<T>(res: Response, skipAuthRedirect = false): Promise<T> {
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    // non-JSON fallback (e.g. reverse proxy HTML 504 page)
  }

  if (res.status === 401 && !skipAuthRedirect && onUnauthorizedHandler) {
    onUnauthorizedHandler();
  }

  if (res.status === 504) {
    throw new Error(
      payload &&
        typeof payload === 'object' &&
        'error' in payload &&
        typeof (payload as { error: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : 'The verification gateway timed out (HTTP 504). Please retry in a few seconds with a shorter input.'
    );
  }

  if (!res.ok) {
    const errorMessage =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof (payload as { error: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `Request failed with status ${res.status}.`;
    throw new Error(errorMessage);
  }

  return payload as T;
}

// ==========================================
// AUTH & USER API
// ==========================================

export async function registerUser(payload: {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
  preferredLanguage: AppLanguage;
}): Promise<AuthResponse> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseApiResponse<AuthResponse>(res, true);
}

export async function loginUser(payload: {
  email: string;
  password: string;
}): Promise<AuthResponse> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseApiResponse<AuthResponse>(res, true);
}

export async function startGuestSession(preferredLanguage: AppLanguage): Promise<AuthResponse> {
  const res = await fetch('/api/auth/guest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preferredLanguage }),
  });
  return parseApiResponse<AuthResponse>(res, true);
}

export async function requestPasswordReset(email: string): Promise<{ message: string }> {
  const res = await fetch('/api/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  return parseApiResponse<{ message: string }>(res, true);
}

export async function logoutUser(): Promise<void> {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: buildHeaders(false),
    });
  } finally {
    authToken = null;
  }
}

export async function updateUserPrefs(prefs: {
  name?: string;
  preferredLanguage?: AppLanguage;
  ttsVoice?: GeminiTtsVoiceId;
  ttsSpeed?: number;
}): Promise<{ user: UserProfile }> {
  const res = await fetch('/api/user/preferences', {
    method: 'PATCH',
    headers: buildHeaders(true),
    body: JSON.stringify(prefs),
  });
  return parseApiResponse<{ user: UserProfile }>(res);
}

export async function changePassword(payload: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ message: string }> {
  const res = await fetch('/api/user/change-password', {
    method: 'POST',
    headers: buildHeaders(true),
    body: JSON.stringify(payload),
  });
  return parseApiResponse<{ message: string }>(res);
}

// ==========================================
// DASHBOARD & REPORTS API
// ==========================================

export async function fetchDashboardStats(): Promise<DashboardStats> {
  const res = await fetch('/api/dashboard/stats', { headers: buildHeaders(false) });
  return parseApiResponse<DashboardStats>(res);
}

export async function fetchReports(filters?: {
  type?: InputType | 'all';
  verdict?: Verdict | 'all';
  q?: string;
  limit?: number;
}): Promise<{ items: ReportListItem[]; total: number }> {
  const params = new URLSearchParams();
  if (filters?.type && filters.type !== 'all') params.set('type', filters.type);
  if (filters?.verdict && filters.verdict !== 'all') params.set('verdict', filters.verdict);
  if (filters?.q && filters.q.trim()) params.set('q', filters.q.trim());
  if (filters?.limit) params.set('limit', String(filters.limit));

  const query = params.toString();
  const res = await fetch(`/api/reports${query ? `?${query}` : ''}`, {
    headers: buildHeaders(false),
  });
  return parseApiResponse<{ items: ReportListItem[]; total: number }>(res);
}

export async function fetchReportById(id: string): Promise<VerificationReport> {
  const res = await fetch(`/api/reports/${encodeURIComponent(id)}`, {
    headers: buildHeaders(false),
  });
  return parseApiResponse<VerificationReport>(res);
}

export async function deleteReportById(id: string): Promise<{ deleted: boolean }> {
  const res = await fetch(`/api/reports/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: buildHeaders(false),
  });
  return parseApiResponse<{ deleted: boolean }>(res);
}

export async function clearAllHistory(): Promise<{ deletedCount: number }> {
  const res = await fetch('/api/reports', {
    method: 'DELETE',
    headers: buildHeaders(false),
  });
  return parseApiResponse<{ deletedCount: number }>(res);
}

// ==========================================
// VERIFICATION API
// ==========================================

export async function verifyTextClaim(
  text: string,
  language: AppLanguage = 'en',
  sourceUrls?: string[]
): Promise<VerificationReport> {
  const res = await fetchWithTimeout(
    '/api/verify/text',
    {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({
        text,
        language,
        sourceUrls: sourceUrls && sourceUrls.length > 0 ? sourceUrls : undefined,
      }),
    },
    VERIFY_TIMEOUT_MS
  );
  return parseApiResponse<VerificationReport>(res);
}

export async function verifyImageClaim(payload: {
  imageDataUrl: string;
  fileName: string;
  mimeType: string;
  caption?: string;
  width?: number;
  height?: number;
  language?: AppLanguage;
  sourceUrls?: string[];
}): Promise<VerificationReport> {
  const res = await fetchWithTimeout(
    '/api/verify/image',
    {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify(payload),
    },
    VERIFY_TIMEOUT_MS
  );
  return parseApiResponse<VerificationReport>(res);
}

export async function verifyVideoClaim(payload: {
  frames: Array<{ dataUrl: string; timestampSec: number }>;
  videoDataUrl?: string;
  videoMimeType?: string;
  fileName: string;
  fileSize: number;
  durationSec: number;
  resolution?: string;
  claim?: string;
  language?: AppLanguage;
  sourceUrls?: string[];
}): Promise<VerificationReport> {
  const res = await fetchWithTimeout(
    '/api/verify/video',
    {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify(payload),
    },
    VERIFY_TIMEOUT_MS
  );
  return parseApiResponse<VerificationReport>(res);
}

export async function verifyUrlClaim(payload: {
  url: string;
  claim?: string;
  language?: AppLanguage;
  sourceUrls?: string[];
}): Promise<VerificationReport> {
  const res = await fetchWithTimeout(
    '/api/verify/url',
    {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify(payload),
    },
    VERIFY_TIMEOUT_MS
  );
  return parseApiResponse<VerificationReport>(res);
}

// ==========================================
// CHATBOT & VOICE ASSISTANT API
// ==========================================

export async function fetchConversations(): Promise<{ items: ChatConversation[] }> {
  const res = await fetch('/api/chat/conversations', { headers: buildHeaders(false) });
  return parseApiResponse<{ items: ChatConversation[] }>(res);
}

export async function createConversation(payload: {
  title?: string;
  reportId?: string | null;
  language: AppLanguage;
}): Promise<ChatConversation> {
  const res = await fetch('/api/chat/conversations', {
    method: 'POST',
    headers: buildHeaders(true),
    body: JSON.stringify(payload),
  });
  return parseApiResponse<ChatConversation>(res);
}

export async function fetchConversationMessages(
  conversationId: string
): Promise<{ items: ChatMessage[] }> {
  const res = await fetch(
    `/api/chat/conversations/${encodeURIComponent(conversationId)}/messages`,
    { headers: buildHeaders(false) }
  );
  return parseApiResponse<{ items: ChatMessage[] }>(res);
}

export async function sendChatMessage(
  conversationId: string,
  payload: {
    content: string;
    language: AppLanguage;
    reportId?: string | null;
  }
): Promise<{ userMessage: ChatMessage; assistantMessage: ChatMessage }> {
  const res = await fetchWithTimeout(
    `/api/chat/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify(payload),
    },
    AI_AUX_TIMEOUT_MS
  );
  return parseApiResponse<{ userMessage: ChatMessage; assistantMessage: ChatMessage }>(res);
}

export async function clearConversationMessages(
  conversationId: string
): Promise<{ cleared: boolean }> {
  const res = await fetch(
    `/api/chat/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: 'DELETE',
      headers: buildHeaders(false),
    }
  );
  return parseApiResponse<{ cleared: boolean }>(res);
}

export async function deleteConversation(
  conversationId: string
): Promise<{ deleted: boolean }> {
  const res = await fetch(`/api/chat/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
    headers: buildHeaders(false),
  });
  return parseApiResponse<{ deleted: boolean }>(res);
}

// ==========================================
// TEXT-TO-SPEECH API
// ==========================================

export async function requestTtsAudio(payload: {
  text: string;
  language: AppLanguage;
  voice?: GeminiTtsVoiceId;
  speakingRate?: number;
}): Promise<TtsSynthesisResponse> {
  const res = await fetchWithTimeout(
    '/api/tts',
    {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify(payload),
    },
    AI_AUX_TIMEOUT_MS
  );
  return parseApiResponse<TtsSynthesisResponse>(res);
}

// ==========================================
// FORMATTERS
// ==========================================

export function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function formatShortDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
