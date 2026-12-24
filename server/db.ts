import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppLanguage,
  ChatConversation,
  ChatMessage,
  DashboardStats,
  GeminiTtsVoiceId,
  InputType,
  ReportListItem,
  UserProfile,
  Verdict,
  VerificationReport,
} from '../shared/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'truthguard.db');
const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    preferred_language TEXT NOT NULL DEFAULT 'en' CHECK(preferred_language IN ('en', 'te', 'hi')),
    tts_voice TEXT NOT NULL DEFAULT 'Kore',
    tts_speed REAL NOT NULL DEFAULT 1.0,
    is_guest INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON auth_sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON auth_sessions(expires_at);

  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    input_type TEXT NOT NULL CHECK(input_type IN ('text', 'image', 'video', 'url')),
    title TEXT NOT NULL,
    input_summary TEXT NOT NULL,
    original_input_json TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK(verdict IN ('SUPPORTED', 'MISLEADING', 'FALSE', 'UNVERIFIED')),
    confidence INTEGER NOT NULL CHECK(confidence >= 0 AND confidence <= 100),
    confidence_label TEXT NOT NULL,
    summary TEXT NOT NULL,
    explanation TEXT NOT NULL,
    extracted_claims_json TEXT NOT NULL,
    misleading_statements_json TEXT NOT NULL,
    supporting_evidence_json TEXT NOT NULL,
    contradicting_evidence_json TEXT NOT NULL,
    sources_json TEXT NOT NULL,
    modality_details_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_conversations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    report_id TEXT,
    language TEXT NOT NULL DEFAULT 'en' CHECK(language IN ('en', 'te', 'hi')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'en' CHECK(language IN ('en', 'te', 'hi')),
    created_at TEXT NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS search_cache (
    cache_key TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    query TEXT NOT NULL,
    results_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_reports_created_at ON reports(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_reports_verdict ON reports(verdict);
  CREATE INDEX IF NOT EXISTS idx_reports_input_type ON reports(input_type);
  CREATE INDEX IF NOT EXISTS idx_conversations_user ON chat_conversations(user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_conv ON chat_messages(conversation_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_search_cache_expires ON search_cache(expires_at);
`);

// Safe migration for pre-existing reports table without user_id or grounding columns
const reportCols = db.prepare(`PRAGMA table_info(reports)`).all() as Array<{ name: string }>;
if (!reportCols.some((c) => c.name === 'user_id')) {
  db.exec(`ALTER TABLE reports ADD COLUMN user_id TEXT;`);
}
if (!reportCols.some((c) => c.name === 'grounding_used')) {
  db.exec(`ALTER TABLE reports ADD COLUMN grounding_used INTEGER NOT NULL DEFAULT 1;`);
}
if (!reportCols.some((c) => c.name === 'grounding_unavailable_reason')) {
  db.exec(`ALTER TABLE reports ADD COLUMN grounding_unavailable_reason TEXT;`);
}
if (!reportCols.some((c) => c.name === 'verification_mode')) {
  db.exec(`ALTER TABLE reports ADD COLUMN verification_mode TEXT;`);
}
if (!reportCols.some((c) => c.name === 'source_fetch_notes_json')) {
  db.exec(`ALTER TABLE reports ADD COLUMN source_fetch_notes_json TEXT;`);
}
if (!reportCols.some((c) => c.name === 'extracted_entities_json')) {
  db.exec(`ALTER TABLE reports ADD COLUMN extracted_entities_json TEXT;`);
}
if (!reportCols.some((c) => c.name === 'free_search_meta_json')) {
  db.exec(`ALTER TABLE reports ADD COLUMN free_search_meta_json TEXT;`);
}
if (!reportCols.some((c) => c.name === 'search_providers_json')) {
  db.exec(`ALTER TABLE reports ADD COLUMN search_providers_json TEXT;`);
}
db.exec(`CREATE INDEX IF NOT EXISTS idx_reports_user_id ON reports(user_id, created_at DESC);`);

interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  preferred_language: AppLanguage;
  tts_voice: string;
  tts_speed: number;
  is_guest: number;
  created_at: string;
  updated_at: string;
}

interface ReportRow {
  id: string;
  user_id: string | null;
  input_type: InputType;
  title: string;
  input_summary: string;
  original_input_json: string;
  verdict: Verdict;
  confidence: number;
  confidence_label: string;
  summary: string;
  explanation: string;
  extracted_claims_json: string;
  misleading_statements_json: string;
  supporting_evidence_json: string;
  contradicting_evidence_json: string;
  sources_json: string;
  modality_details_json: string;
  grounding_used?: number | null;
  grounding_unavailable_reason?: string | null;
  verification_mode?: string | null;
  source_fetch_notes_json?: string | null;
  extracted_entities_json?: string | null;
  free_search_meta_json?: string | null;
  search_providers_json?: string | null;
  created_at: string;
}

interface ConversationRow {
  id: string;
  user_id: string;
  title: string;
  report_id: string | null;
  language: AppLanguage;
  created_at: string;
  updated_at: string;
  message_count?: number;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  language: AppLanguage;
  created_at: string;
}

const VALID_VOICES = new Set<GeminiTtsVoiceId>(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToUser(row: UserRow): UserProfile {
  const voice = VALID_VOICES.has(row.tts_voice as GeminiTtsVoiceId)
    ? (row.tts_voice as GeminiTtsVoiceId)
    : 'Kore';
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    preferredLanguage: row.preferred_language,
    ttsVoice: voice,
    ttsSpeed: Number.isFinite(row.tts_speed) ? row.tts_speed : 1.0,
    isGuest: row.is_guest === 1,
    createdAt: row.created_at,
  };
}

function rowToReport(row: ReportRow): VerificationReport {
  return {
    id: row.id,
    inputType: row.input_type,
    title: row.title,
    inputSummary: row.input_summary,
    originalInput: safeJsonParse(row.original_input_json, { type: row.input_type }),
    verdict: row.verdict,
    confidence: row.confidence,
    confidenceLabel: row.confidence_label,
    summary: row.summary,
    explanation: row.explanation,
    extractedClaims: safeJsonParse(row.extracted_claims_json, []),
    extractedEntities: row.extracted_entities_json
      ? safeJsonParse(row.extracted_entities_json, undefined)
      : undefined,
    misleadingStatements: safeJsonParse(row.misleading_statements_json, []),
    supportingEvidence: safeJsonParse(row.supporting_evidence_json, []),
    contradictingEvidence: safeJsonParse(row.contradicting_evidence_json, []),
    sources: safeJsonParse(row.sources_json, []),
    modalityDetails: safeJsonParse(row.modality_details_json, {
      kind: 'text',
      characterCount: 0,
      wordCount: 0,
    }),
    groundingUsed: row.grounding_used !== 0,
    groundingUnavailableReason: row.grounding_unavailable_reason ?? undefined,
    verificationMode:
      row.verification_mode === 'free_news_search' ||
      row.verification_mode === 'live_search' ||
      row.verification_mode === 'user_sources' ||
      row.verification_mode === 'preliminary_fallback'
        ? row.verification_mode
        : undefined,
    freeSearchMeta: row.free_search_meta_json
      ? safeJsonParse(row.free_search_meta_json, undefined)
      : undefined,
    sourceFetchNotes: row.source_fetch_notes_json
      ? safeJsonParse<string[]>(row.source_fetch_notes_json, [])
      : undefined,
    createdAt: row.created_at,
  };
}

function rowToListItem(row: ReportRow): ReportListItem {
  const claims = safeJsonParse<unknown[]>(row.extracted_claims_json, []);
  const sources = safeJsonParse<unknown[]>(row.sources_json, []);
  return {
    id: row.id,
    inputType: row.input_type,
    title: row.title,
    inputSummary: row.input_summary,
    verdict: row.verdict,
    confidence: row.confidence,
    confidenceLabel: row.confidence_label,
    claimCount: Array.isArray(claims) ? claims.length : 0,
    sourceCount: Array.isArray(sources) ? sources.length : 0,
    groundingUsed: row.grounding_used !== 0,
    searchProviders: row.search_providers_json
      ? safeJsonParse<string[]>(row.search_providers_json, [])
      : undefined,
    createdAt: row.created_at,
  };
}

function rowToConversation(row: ConversationRow): ChatConversation {
  return {
    id: row.id,
    title: row.title,
    reportId: row.report_id,
    language: row.language,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: typeof row.message_count === 'number' ? row.message_count : undefined,
  };
}

function rowToMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    language: row.language,
    createdAt: row.created_at,
  };
}

// ==========================================
// USERS & AUTH SESSIONS
// ==========================================

export function createUser(params: {
  name: string;
  email: string;
  passwordHash: string;
  preferredLanguage?: AppLanguage;
  isGuest?: boolean;
}): UserProfile {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const email = params.email.trim().toLowerCase();
  const lang: AppLanguage = params.preferredLanguage ?? 'en';

  db.prepare(`
    INSERT INTO users (
      id, name, email, password_hash, preferred_language,
      tts_voice, tts_speed, is_guest, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'Kore', 1.0, ?, ?, ?)
  `).run(
    id,
    params.name.trim().slice(0, 100),
    email,
    params.passwordHash,
    lang,
    params.isGuest ? 1 : 0,
    now,
    now
  );

  const row = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as UserRow;
  return rowToUser(row);
}

export function findUserRowByEmail(email: string): UserRow | null {
  const row = db
    .prepare(`SELECT * FROM users WHERE email = ?`)
    .get(email.trim().toLowerCase()) as UserRow | undefined;
  return row ?? null;
}

export function findUserRowById(id: string): UserRow | null {
  const row = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as UserRow | undefined;
  return row ?? null;
}

export function getUserProfileById(id: string): UserProfile | null {
  const row = findUserRowById(id);
  return row ? rowToUser(row) : null;
}

export function updateUserPreferences(
  userId: string,
  prefs: {
    name?: string;
    preferredLanguage?: AppLanguage;
    ttsVoice?: GeminiTtsVoiceId;
    ttsSpeed?: number;
  }
): UserProfile | null {
  const existing = findUserRowById(userId);
  if (!existing) return null;

  const nextName = prefs.name !== undefined ? prefs.name.trim().slice(0, 100) || existing.name : existing.name;
  const nextLang = prefs.preferredLanguage ?? existing.preferred_language;
  const nextVoice = prefs.ttsVoice && VALID_VOICES.has(prefs.ttsVoice) ? prefs.ttsVoice : existing.tts_voice;
  const nextSpeed =
    prefs.ttsSpeed !== undefined && Number.isFinite(prefs.ttsSpeed)
      ? Math.max(0.7, Math.min(1.6, Number(prefs.ttsSpeed.toFixed(2))))
      : existing.tts_speed;

  db.prepare(`
    UPDATE users
    SET name = ?, preferred_language = ?, tts_voice = ?, tts_speed = ?, updated_at = ?
    WHERE id = ?
  `).run(nextName, nextLang, nextVoice, nextSpeed, new Date().toISOString(), userId);

  return getUserProfileById(userId);
}

export function updateUserPasswordHash(userId: string, passwordHash: string): void {
  db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
    passwordHash,
    new Date().toISOString(),
    userId
  );
}

export function createSession(tokenHash: string, userId: string, expiresAtIso: string): void {
  db.prepare(`
    INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at)
    VALUES (?, ?, ?, ?)
  `).run(tokenHash, userId, expiresAtIso, new Date().toISOString());
}

export function getUserBySessionHash(tokenHash: string): UserProfile | null {
  const now = new Date().toISOString();
  const row = db
    .prepare(`
      SELECT u.*
      FROM auth_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `)
    .get(tokenHash, now) as UserRow | undefined;

  return row ? rowToUser(row) : null;
}

export function deleteSessionByHash(tokenHash: string): void {
  db.prepare(`DELETE FROM auth_sessions WHERE token_hash = ?`).run(tokenHash);
}

export function deleteAllSessionsForUser(userId: string, exceptTokenHash?: string): void {
  if (exceptTokenHash) {
    db.prepare(`DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ?`).run(
      userId,
      exceptTokenHash
    );
  } else {
    db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).run(userId);
  }
}

export function purgeExpiredSessions(): void {
  const now = new Date().toISOString();
  db.prepare(`DELETE FROM auth_sessions WHERE expires_at <= ?`).run(now);
  db.prepare(`DELETE FROM password_reset_tokens WHERE expires_at <= ?`).run(now);
}

export function createPasswordResetToken(tokenHash: string, userId: string, expiresAtIso: string): void {
  db.prepare(`
    INSERT INTO password_reset_tokens (token_hash, user_id, expires_at, used_at, created_at)
    VALUES (?, ?, ?, NULL, ?)
  `).run(tokenHash, userId, expiresAtIso, new Date().toISOString());
}

export function consumePasswordResetToken(tokenHash: string): string | null {
  const now = new Date().toISOString();
  const row = db
    .prepare(`
      SELECT user_id
      FROM password_reset_tokens
      WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
    `)
    .get(tokenHash, now) as { user_id: string } | undefined;

  if (!row) return null;
  db.prepare(`UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ?`).run(now, tokenHash);
  return row.user_id;
}

// ==========================================
// REPORTS (SCOPED BY USER_ID)
// ==========================================

const insertReportStmt = db.prepare(`
  INSERT INTO reports (
    id, user_id, input_type, title, input_summary, original_input_json,
    verdict, confidence, confidence_label, summary, explanation,
    extracted_claims_json, misleading_statements_json,
    supporting_evidence_json, contradicting_evidence_json,
    sources_json, modality_details_json, grounding_used, grounding_unavailable_reason,
    verification_mode, source_fetch_notes_json, extracted_entities_json,
    free_search_meta_json, search_providers_json, created_at
  ) VALUES (
    @id, @user_id, @input_type, @title, @input_summary, @original_input_json,
    @verdict, @confidence, @confidence_label, @summary, @explanation,
    @extracted_claims_json, @misleading_statements_json,
    @supporting_evidence_json, @contradicting_evidence_json,
    @sources_json, @modality_details_json, @grounding_used, @grounding_unavailable_reason,
    @verification_mode, @source_fetch_notes_json, @extracted_entities_json,
    @free_search_meta_json, @search_providers_json, @created_at
  )
`);

export function saveReport(
  userId: string,
  draft: Omit<VerificationReport, 'id' | 'createdAt'>
): VerificationReport {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const providerSet = new Set<string>();
  for (const s of draft.sources) {
    if (s.provider) providerSet.add(s.provider);
    else if (s.origin === 'user_provided') providerSet.add('user_provided');
  }
  const searchProviders = Array.from(providerSet);

  insertReportStmt.run({
    id,
    user_id: userId,
    input_type: draft.inputType,
    title: draft.title.slice(0, 180),
    input_summary: draft.inputSummary.slice(0, 320),
    original_input_json: JSON.stringify(draft.originalInput),
    verdict: draft.verdict,
    confidence: Math.max(0, Math.min(100, Math.round(draft.confidence))),
    confidence_label: draft.confidenceLabel,
    summary: draft.summary,
    explanation: draft.explanation,
    extracted_claims_json: JSON.stringify(draft.extractedClaims),
    misleading_statements_json: JSON.stringify(draft.misleadingStatements),
    supporting_evidence_json: JSON.stringify(draft.supportingEvidence),
    contradicting_evidence_json: JSON.stringify(draft.contradictingEvidence),
    sources_json: JSON.stringify(draft.sources),
    modality_details_json: JSON.stringify(draft.modalityDetails),
    grounding_used: draft.groundingUsed === false ? 0 : 1,
    grounding_unavailable_reason: draft.groundingUnavailableReason ?? null,
    verification_mode: draft.verificationMode ?? null,
    source_fetch_notes_json: draft.sourceFetchNotes?.length
      ? JSON.stringify(draft.sourceFetchNotes)
      : null,
    extracted_entities_json: draft.extractedEntities
      ? JSON.stringify(draft.extractedEntities)
      : null,
    free_search_meta_json: draft.freeSearchMeta
      ? JSON.stringify(draft.freeSearchMeta)
      : null,
    search_providers_json: searchProviders.length ? JSON.stringify(searchProviders) : null,
    created_at: createdAt,
  });

  return {
    ...draft,
    id,
    createdAt,
  };
}

// ==========================================
// FREE NEWS SEARCH CACHE (SQLite)
// ==========================================

export function getCachedSearchResults<T>(cacheKey: string): T | null {
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(`SELECT results_json, expires_at FROM search_cache WHERE cache_key = ?`)
    .get(cacheKey) as { results_json: string; expires_at: string } | undefined;
  if (!row) return null;
  if (row.expires_at <= nowIso) {
    db.prepare(`DELETE FROM search_cache WHERE cache_key = ?`).run(cacheKey);
    return null;
  }
  return safeJsonParse<T | null>(row.results_json, null);
}

export function setCachedSearchResults(
  cacheKey: string,
  provider: string,
  query: string,
  results: unknown,
  ttlMs: number
): void {
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + ttlMs).toISOString();
  db.prepare(`
    INSERT INTO search_cache (cache_key, provider, query, results_json, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET
      results_json = excluded.results_json,
      created_at = excluded.created_at,
      expires_at = excluded.expires_at
  `).run(cacheKey, provider, query.slice(0, 300), JSON.stringify(results), createdAt, expiresAt);
}

export function purgeExpiredSearchCache(): number {
  const res = db
    .prepare(`DELETE FROM search_cache WHERE expires_at <= ?`)
    .run(new Date().toISOString());
  return res.changes;
}

export function getReportByIdForUser(userId: string, id: string): VerificationReport | null {
  const row = db
    .prepare(`SELECT * FROM reports WHERE id = ? AND user_id = ?`)
    .get(id, userId) as ReportRow | undefined;
  return row ? rowToReport(row) : null;
}

export function listReportsForUser(
  userId: string,
  filters: {
    inputType?: InputType;
    verdict?: Verdict;
    search?: string;
    limit?: number;
    offset?: number;
  }
): { items: ReportListItem[]; total: number } {
  const conditions: string[] = ['user_id = @userId'];
  const params: Record<string, unknown> = { userId };

  if (filters.inputType) {
    conditions.push('input_type = @inputType');
    params.inputType = filters.inputType;
  }
  if (filters.verdict) {
    conditions.push('verdict = @verdict');
    params.verdict = filters.verdict;
  }
  if (filters.search && filters.search.trim()) {
    conditions.push('(title LIKE @search OR input_summary LIKE @search OR summary LIKE @search)');
    params.search = `%${filters.search.trim().slice(0, 120)}%`;
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;
  const limit = Math.max(1, Math.min(100, filters.limit ?? 50));
  const offset = Math.max(0, filters.offset ?? 0);

  const countRow = db
    .prepare(`SELECT COUNT(*) AS count FROM reports ${whereClause}`)
    .get(params) as { count: number };

  const rows = db
    .prepare(
      `SELECT * FROM reports ${whereClause} ORDER BY created_at DESC LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit, offset }) as ReportRow[];

  return {
    items: rows.map(rowToListItem),
    total: countRow.count,
  };
}

export function deleteReportForUser(userId: string, id: string): boolean {
  const result = db.prepare(`DELETE FROM reports WHERE id = ? AND user_id = ?`).run(id, userId);
  return result.changes > 0;
}

export function clearAllReportsForUser(userId: string): number {
  const result = db.prepare(`DELETE FROM reports WHERE user_id = ?`).run(userId);
  return result.changes;
}

export function getDashboardStatsForUser(userId: string): DashboardStats {
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS count FROM reports WHERE user_id = ?`)
    .get(userId) as { count: number };

  const verdictRows = db
    .prepare(`SELECT verdict, COUNT(*) AS count FROM reports WHERE user_id = ? GROUP BY verdict`)
    .all(userId) as Array<{ verdict: Verdict; count: number }>;

  const byVerdict: Record<Verdict, number> = {
    SUPPORTED: 0,
    MISLEADING: 0,
    FALSE: 0,
    UNVERIFIED: 0,
  };
  for (const row of verdictRows) {
    if (row.verdict in byVerdict) {
      byVerdict[row.verdict] = row.count;
    }
  }

  const typeRows = db
    .prepare(
      `SELECT input_type, COUNT(*) AS count FROM reports WHERE user_id = ? GROUP BY input_type`
    )
    .all(userId) as Array<{ input_type: InputType; count: number }>;

  const byInputType: Record<InputType, number> = {
    text: 0,
    image: 0,
    video: 0,
    url: 0,
  };
  for (const row of typeRows) {
    if (row.input_type in byInputType) {
      byInputType[row.input_type] = row.count;
    }
  }

  const dayMap = new Map<
    string,
    {
      date: string;
      label: string;
      SUPPORTED: number;
      MISLEADING: number;
      FALSE: number;
      UNVERIFIED: number;
      total: number;
    }
  >();

  const now = new Date();
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    const key = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    dayMap.set(key, {
      date: key,
      label,
      SUPPORTED: 0,
      MISLEADING: 0,
      FALSE: 0,
      UNVERIFIED: 0,
      total: 0,
    });
  }

  const sinceDate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 13)
  ).toISOString();

  const dailyRows = db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, verdict, COUNT(*) AS count
       FROM reports
       WHERE user_id = ? AND created_at >= ?
       GROUP BY day, verdict`
    )
    .all(userId, sinceDate) as Array<{ day: string; verdict: Verdict; count: number }>;

  for (const row of dailyRows) {
    const bucket = dayMap.get(row.day);
    if (bucket && row.verdict in bucket) {
      bucket[row.verdict] += row.count;
      bucket.total += row.count;
    }
  }

  const recentRows = db
    .prepare(`SELECT * FROM reports WHERE user_id = ? ORDER BY created_at DESC LIMIT 8`)
    .all(userId) as ReportRow[];

  return {
    totalAnalyses: totalRow.count,
    byVerdict,
    byInputType,
    dailyActivity: Array.from(dayMap.values()),
    recentActivity: recentRows.map(rowToListItem),
  };
}

// ==========================================
// CHAT CONVERSATIONS & MESSAGES
// ==========================================

export function createConversationForUser(params: {
  userId: string;
  title: string;
  reportId?: string | null;
  language: AppLanguage;
}): ChatConversation {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const validReportId =
    params.reportId && getReportByIdForUser(params.userId, params.reportId)
      ? params.reportId
      : null;

  db.prepare(`
    INSERT INTO chat_conversations (id, user_id, title, report_id, language, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, params.userId, params.title.trim().slice(0, 120) || 'New conversation', validReportId, params.language, now, now);

  const row = db
    .prepare(`SELECT *, 0 AS message_count FROM chat_conversations WHERE id = ?`)
    .get(id) as ConversationRow;
  return rowToConversation(row);
}

export function listConversationsForUser(userId: string): ChatConversation[] {
  const rows = db
    .prepare(`
      SELECT c.*, COUNT(m.id) AS message_count
      FROM chat_conversations c
      LEFT JOIN chat_messages m ON m.conversation_id = c.id
      WHERE c.user_id = ?
      GROUP BY c.id
      ORDER BY c.updated_at DESC
      LIMIT 40
    `)
    .all(userId) as ConversationRow[];
  return rows.map(rowToConversation);
}

export function getConversationForUser(userId: string, conversationId: string): ChatConversation | null {
  const row = db
    .prepare(`SELECT * FROM chat_conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId) as ConversationRow | undefined;
  return row ? rowToConversation(row) : null;
}

export function getMessagesForConversation(userId: string, conversationId: string): ChatMessage[] {
  const conv = getConversationForUser(userId, conversationId);
  if (!conv) return [];
  const rows = db
    .prepare(`SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT 100`)
    .all(conversationId) as MessageRow[];
  return rows.map(rowToMessage);
}

export function appendChatMessage(params: {
  userId: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  language: AppLanguage;
  updateTitleIfDefault?: string;
}): ChatMessage | null {
  const conv = getConversationForUser(params.userId, params.conversationId);
  if (!conv) return null;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO chat_messages (id, conversation_id, role, content, language, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, params.conversationId, params.role, params.content, params.language, now);

  if (
    params.updateTitleIfDefault &&
    (conv.title === 'New conversation' || conv.title === 'Voice assistant session')
  ) {
    db.prepare(`UPDATE chat_conversations SET title = ?, updated_at = ?, language = ? WHERE id = ?`).run(
      params.updateTitleIfDefault.trim().slice(0, 80),
      now,
      params.language,
      params.conversationId
    );
  } else {
    db.prepare(`UPDATE chat_conversations SET updated_at = ?, language = ? WHERE id = ?`).run(
      now,
      params.language,
      params.conversationId
    );
  }

  const row = db.prepare(`SELECT * FROM chat_messages WHERE id = ?`).get(id) as MessageRow;
  return rowToMessage(row);
}

export function clearMessagesForConversation(userId: string, conversationId: string): boolean {
  const conv = getConversationForUser(userId, conversationId);
  if (!conv) return false;
  db.prepare(`DELETE FROM chat_messages WHERE conversation_id = ?`).run(conversationId);
  db.prepare(`UPDATE chat_conversations SET updated_at = ? WHERE id = ?`).run(
    new Date().toISOString(),
    conversationId
  );
  return true;
}

export function deleteConversationForUser(userId: string, conversationId: string): boolean {
  const result = db
    .prepare(`DELETE FROM chat_conversations WHERE id = ? AND user_id = ?`)
    .run(conversationId, userId);
  return result.changes > 0;
}
