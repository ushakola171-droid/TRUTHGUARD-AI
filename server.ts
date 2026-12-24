import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import type { AppLanguage, GeminiTtsVoiceId, InputType, Verdict } from './shared/types.ts';
import {
  RESET_TOKEN_TTL_MS,
  createGuestUserAndSession,
  extractBearerToken,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  issueSession,
  requireAuth,
  revokeSession,
  verifyPassword,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  appendChatMessage,
  clearAllReportsForUser,
  clearMessagesForConversation,
  consumePasswordResetToken,
  createConversationForUser,
  createPasswordResetToken,
  createUser,
  deleteConversationForUser,
  deleteReportForUser,
  findUserRowByEmail,
  findUserRowById,
  getDashboardStatsForUser,
  getMessagesForConversation,
  getReportByIdForUser,
  listConversationsForUser,
  listReportsForUser,
  saveReport,
  updateUserPasswordHash,
  updateUserPreferences,
  deleteAllSessionsForUser,
} from './server/db.ts';
import {
  VerificationApiError,
  chatWithAssistant,
  getQuotaGuardStatus,
  synthesizeSpeech,
  verifyImage,
  verifyText,
  verifyUrl,
  verifyVideo,
} from './server/gemini.ts';
import { getFreeNewsProvidersSummary, searchFreeNews } from './server/newsSearch.ts';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_FRAME_BYTES,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_INLINE_BYTES,
  detectImageMimeFromMagicBytes,
  detectVideoMimeFromMagicBytes,
  safelyFetchArticle,
  stripBase64DataUrl,
  validateBase64Payload,
  validateSafeExternalUrl,
} from './server/security.ts';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(express.json({ limit: '35mb' }));

// Rate limiters
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please wait a few minutes and try again.' },
});

const verifyLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Verification request limit reached. Please wait a moment before trying again.' },
});

const chatLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many chat messages sent recently. Please pause briefly.' },
});

const ttsLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many speech synthesis requests. Please try again shortly.' },
});

// Validation schemas
const languageSchema = z.enum(['en', 'te', 'hi']).optional();
const voiceSchema = z.enum(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']).optional();

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Please enter your full name (at least 2 characters).').max(80),
  email: z.string().trim().email('Please enter a valid email address.').max(160),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters long.')
    .max(128),
  confirmPassword: z.string().min(1),
  preferredLanguage: languageSchema,
});

const loginSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').max(160),
  password: z.string().min(1, 'Please enter your password.').max(128),
});

const guestSchema = z.object({
  preferredLanguage: languageSchema,
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').max(160),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(20).max(200),
  newPassword: z.string().min(8, 'New password must be at least 8 characters long.').max(128),
});

const preferencesSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  preferredLanguage: languageSchema,
  ttsVoice: voiceSchema,
  ttsSpeed: z.number().min(0.7).max(1.6).optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.').max(128),
  newPassword: z.string().min(8, 'New password must be at least 8 characters long.').max(128),
});

const sourceUrlsSchema = z.preprocess(
  (val) => {
    if (val === null || val === undefined) return undefined;
    if (Array.isArray(val)) {
      const cleaned = val
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      return cleaned.length > 0 ? cleaned : undefined;
    }
    return val;
  },
  z
    .array(z.string().trim().min(8, 'Each reference URL must be a valid http/https address.').max(2048))
    .max(5, 'You can provide up to 5 reference source URLs.')
    .optional()
);

const textVerifySchema = z.object({
  text: z.string().trim().min(10, 'Please enter at least 10 characters to analyze.').max(12000),
  language: languageSchema,
  sourceUrls: sourceUrlsSchema,
});

const imageVerifySchema = z.object({
  imageDataUrl: z.string().min(32),
  fileName: z.string().trim().min(1).max(160).default('uploaded-image.jpg'),
  mimeType: z.string().trim().optional().default(''),
  caption: z.string().max(4000).nullable().optional(),
  width: z.number().int().min(1).max(20000).nullable().optional(),
  height: z.number().int().min(1).max(20000).nullable().optional(),
  language: languageSchema,
  sourceUrls: sourceUrlsSchema,
});

const frameSchema = z.object({
  dataUrl: z.string().min(32),
  timestampSec: z.number().min(0).max(86400),
});

const videoVerifySchema = z.object({
  frames: z.array(frameSchema).min(1, 'At least one video frame is required.').max(8),
  videoDataUrl: z.string().nullable().optional(),
  videoMimeType: z.string().nullable().optional(),
  fileName: z.string().trim().min(1).max(160).default('uploaded-video.mp4'),
  fileSize: z
    .number()
    .int()
    .positive('Video file cannot be empty.')
    .max(50 * 1024 * 1024, 'Video file exceeds the 50 MB limit.'),
  durationSec: z
    .number()
    .positive('Video duration must be greater than 0 seconds.')
    .max(180, 'Video exceeds the 3-minute (180s) duration limit. Please trim the clip and try again.'),
  resolution: z.string().max(40).nullable().optional(),
  claim: z.string().max(4000).nullable().optional(),
  language: languageSchema,
  sourceUrls: sourceUrlsSchema,
});

const urlVerifySchema = z.object({
  url: z.string().trim().min(8).max(2048),
  claim: z.string().max(4000).optional(),
  language: languageSchema,
  sourceUrls: sourceUrlsSchema,
});

const createConversationSchema = z.object({
  title: z.string().trim().max(120).optional(),
  reportId: z.string().trim().max(100).nullable().optional(),
  language: languageSchema,
});

const sendMessageSchema = z.object({
  content: z.string().trim().min(1, 'Please enter a message.').max(3000),
  language: languageSchema,
  reportId: z.string().trim().max(100).nullable().optional(),
});

const ttsSchema = z.object({
  text: z.string().trim().min(1).max(2200),
  language: languageSchema,
  voice: voiceSchema,
  speakingRate: z.number().min(0.7).max(1.6).optional(),
});

const newsSearchTestSchema = z.object({
  query: z.string().trim().min(3, 'Please enter a search query (at least 3 characters).').max(140),
  language: languageSchema,
});

function sendError(res: Response, error: unknown): void {
  if (error instanceof VerificationApiError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({ error: error.issues[0]?.message || 'Invalid request input.' });
    return;
  }
  const message = error instanceof Error ? error.message : 'An unexpected server error occurred.';
  res.status(500).json({ error: message });
}

// ==========================================
// PUBLIC HEALTH & AUTH ROUTES
// ==========================================

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

app.post('/api/auth/register', authLimiter, async (req: Request, res: Response) => {
  try {
    const payload = registerSchema.parse(req.body);
    if (payload.password !== payload.confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    const existing = findUserRowByEmail(payload.email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const passwordHash = await hashPassword(payload.password);
    const user = createUser({
      name: payload.name,
      email: payload.email,
      passwordHash,
      preferredLanguage: payload.preferredLanguage ?? 'en',
      isGuest: false,
    });

    const { token, expiresAt } = issueSession(user.id, false);
    res.status(201).json({ token, expiresAt, user });
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/auth/login', authLimiter, async (req: Request, res: Response) => {
  try {
    const payload = loginSchema.parse(req.body);
    const row = findUserRowByEmail(payload.email);
    if (!row || row.is_guest === 1) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const valid = await verifyPassword(payload.password, row.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const { token, expiresAt } = issueSession(row.id, false);
    res.json({
      token,
      expiresAt,
      user: {
        id: row.id,
        name: row.name,
        email: row.email,
        preferredLanguage: row.preferred_language,
        ttsVoice: row.tts_voice as GeminiTtsVoiceId,
        ttsSpeed: row.tts_speed,
        isGuest: false,
        createdAt: row.created_at,
      },
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/auth/guest', authLimiter, async (req: Request, res: Response) => {
  try {
    const payload = guestSchema.parse(req.body ?? {});
    const { user, token, expiresAt } = await createGuestUserAndSession(
      payload.preferredLanguage ?? 'en'
    );
    res.status(201).json({ token, expiresAt, user });
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/auth/forgot-password', authLimiter, (req: Request, res: Response) => {
  try {
    const { email } = forgotPasswordSchema.parse(req.body);
    const row = findUserRowByEmail(email);
    if (row && row.is_guest === 0) {
      const rawToken = generateOpaqueToken();
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();
      createPasswordResetToken(tokenHash, row.id, expiresAt);
    }
    // Always return a neutral message to prevent account enumeration
    res.json({
      message:
        'If an account matches that email, a password reset token has been generated. Outbound email delivery is not configured in this environment, so please contact an administrator or update your password from Account Settings while signed in.',
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/auth/reset-password', authLimiter, async (req: Request, res: Response) => {
  try {
    const payload = resetPasswordSchema.parse(req.body);
    const tokenHash = hashToken(payload.token);
    const userId = consumePasswordResetToken(tokenHash);
    if (!userId) {
      res.status(400).json({ error: 'This reset token is invalid or has expired.' });
      return;
    }

    const newHash = await hashPassword(payload.newPassword);
    updateUserPasswordHash(userId, newHash);
    deleteAllSessionsForUser(userId);
    res.json({ message: 'Your password has been updated. Please sign in.' });
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const token = extractBearerToken(req);
  if (token) {
    revokeSession(token);
  }
  res.json({ loggedOut: true });
});

// ==========================================
// PROTECTED USER ROUTES
// ==========================================

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({ user: req.user });
});

app.get('/api/quota/status', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.json(getQuotaGuardStatus());
});

app.get('/api/news-search/status', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.json(getFreeNewsProvidersSummary());
});

app.post('/api/news-search/test', requireAuth, verifyLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const payload = newsSearchTestSchema.parse(req.body);
    const result = await searchFreeNews([payload.query], {
      language: payload.language ?? req.user!.preferredLanguage,
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.patch('/api/user/preferences', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const payload = preferencesSchema.parse(req.body);
    const updated = updateUserPreferences(req.user!.id, payload);
    if (!updated) {
      res.status(404).json({ error: 'User account not found.' });
      return;
    }
    res.json({ user: updated });
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/user/change-password', requireAuth, authLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (req.user!.isGuest) {
      res.status(403).json({ error: 'Guest sessions do not have a password to change.' });
      return;
    }
    const payload = changePasswordSchema.parse(req.body);
    const row = findUserRowById(req.user!.id);
    if (!row) {
      res.status(404).json({ error: 'User account not found.' });
      return;
    }
    const valid = await verifyPassword(payload.currentPassword, row.password_hash);
    if (!valid) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }
    const newHash = await hashPassword(payload.newPassword);
    updateUserPasswordHash(row.id, newHash);
    deleteAllSessionsForUser(row.id, req.sessionTokenHash);
    res.json({ message: 'Password updated successfully.' });
  } catch (error) {
    sendError(res, error);
  }
});

// ==========================================
// PROTECTED DASHBOARD & REPORT ROUTES
// ==========================================

app.get('/api/dashboard/stats', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    res.json(getDashboardStatsForUser(req.user!.id));
  } catch (error) {
    sendError(res, error);
  }
});

app.get('/api/reports', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawType = typeof req.query.type === 'string' ? req.query.type : undefined;
    const rawVerdict = typeof req.query.verdict === 'string' ? req.query.verdict : undefined;
    const search = typeof req.query.q === 'string' ? req.query.q : undefined;
    const limit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 50;
    const offset = typeof req.query.offset === 'string' ? Number.parseInt(req.query.offset, 10) : 0;

    const validTypes = new Set<InputType>(['text', 'image', 'video', 'url']);
    const validVerdicts = new Set<Verdict>(['SUPPORTED', 'MISLEADING', 'FALSE', 'UNVERIFIED']);

    const inputType = rawType && validTypes.has(rawType as InputType) ? (rawType as InputType) : undefined;
    const verdict =
      rawVerdict && validVerdicts.has(rawVerdict as Verdict) ? (rawVerdict as Verdict) : undefined;

    res.json(
      listReportsForUser(req.user!.id, {
        inputType,
        verdict,
        search,
        limit: Number.isFinite(limit) ? limit : 50,
        offset: Number.isFinite(offset) ? offset : 0,
      })
    );
  } catch (error) {
    sendError(res, error);
  }
});

app.get('/api/reports/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const report = getReportByIdForUser(req.user!.id, req.params.id);
    if (!report) {
      res.status(404).json({ error: 'Verification report not found.' });
      return;
    }
    res.json(report);
  } catch (error) {
    sendError(res, error);
  }
});

app.delete('/api/reports/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const deleted = deleteReportForUser(req.user!.id, req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Verification report not found.' });
      return;
    }
    res.json({ deleted: true });
  } catch (error) {
    sendError(res, error);
  }
});

app.delete('/api/reports', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const count = clearAllReportsForUser(req.user!.id);
    res.json({ deletedCount: count });
  } catch (error) {
    sendError(res, error);
  }
});

// ==========================================
// PROTECTED VERIFICATION ROUTES
// ==========================================

app.post('/api/verify/text', requireAuth, verifyLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { text, language, sourceUrls } = textVerifySchema.parse(req.body);
    const effectiveLang: AppLanguage = language ?? req.user!.preferredLanguage;
    const draft = await verifyText(text, effectiveLang, sourceUrls);
    const saved = saveReport(req.user!.id, draft);
    res.status(201).json(saved);
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/verify/image', requireAuth, verifyLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const payload = imageVerifySchema.parse(req.body);

    const declaredMime = (payload.mimeType || '').toLowerCase();
    if (
      declaredMime &&
      declaredMime !== 'image/jpg' &&
      !ALLOWED_IMAGE_MIME_TYPES.has(declaredMime)
    ) {
      res.status(400).json({ error: 'Only JPG, JPEG, and PNG images are supported.' });
      return;
    }

    const buffer = validateBase64Payload(payload.imageDataUrl);
    if (!buffer || buffer.byteLength === 0) {
      res.status(400).json({ error: 'The uploaded image data is invalid or corrupted.' });
      return;
    }

    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      res.status(413).json({ error: 'Image size exceeds the 10 MB limit.' });
      return;
    }

    const detectedMime = detectImageMimeFromMagicBytes(buffer);
    if (!detectedMime) {
      res.status(400).json({ error: 'The file content does not match a valid JPEG or PNG image.' });
      return;
    }

    const { base64 } = stripBase64DataUrl(payload.imageDataUrl);
    const safeFileName = path.basename(payload.fileName || 'uploaded-image.jpg').replace(/[^\w.\- ()]/g, '_');

    const draft = await verifyImage({
      base64Data: base64,
      mimeType: detectedMime,
      caption: payload.caption ?? undefined,
      fileName: safeFileName,
      fileSize: buffer.byteLength,
      width: payload.width ?? undefined,
      height: payload.height ?? undefined,
      language: payload.language ?? req.user!.preferredLanguage,
      sourceUrls: payload.sourceUrls,
    });

    const saved = saveReport(req.user!.id, draft);
    res.status(201).json(saved);
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/verify/video', requireAuth, verifyLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const payload = videoVerifySchema.parse(req.body);
    const validatedFrames: Array<{
      base64Data: string;
      mimeType: 'image/jpeg' | 'image/png';
      timestampSec: number;
    }> = [];

    for (const frame of payload.frames) {
      const buf = validateBase64Payload(frame.dataUrl);
      if (!buf || buf.byteLength === 0) {
        res.status(400).json({ error: 'One or more extracted video frames are invalid.' });
        return;
      }
      if (buf.byteLength > MAX_FRAME_BYTES) {
        res.status(413).json({ error: 'An extracted video frame exceeds the size limit.' });
        return;
      }
      const frameMime = detectImageMimeFromMagicBytes(buf);
      if (!frameMime) {
        res.status(400).json({ error: 'Extracted video frames must be valid JPEG or PNG images.' });
        return;
      }
      const { base64 } = stripBase64DataUrl(frame.dataUrl);
      validatedFrames.push({
        base64Data: base64,
        mimeType: frameMime,
        timestampSec: frame.timestampSec,
      });
    }

    let videoBase64: string | undefined;
    let videoMimeType: 'video/mp4' | 'video/webm' | 'video/quicktime' | undefined;
    const VIDEO_FAST_INLINE_BYTES = 4 * 1024 * 1024;

    if (payload.videoDataUrl) {
      const declared = (payload.videoMimeType ?? '').toLowerCase().split(';')[0].trim();
      if (declared && !ALLOWED_VIDEO_MIME_TYPES.has(declared)) {
        res.status(400).json({ error: 'Only MP4, WebM, and MOV video files are supported.' });
        return;
      }
      const videoBuf = validateBase64Payload(payload.videoDataUrl);
      if (!videoBuf || videoBuf.byteLength === 0) {
        res.status(400).json({ error: 'Uploaded video payload could not be decoded.' });
        return;
      }
      if (videoBuf.byteLength > MAX_VIDEO_INLINE_BYTES) {
        res.status(413).json({ error: 'Inline video upload exceeds 12 MB; submit keyframes instead.' });
        return;
      }
      const detectedVideoMime = detectVideoMimeFromMagicBytes(videoBuf);
      if (!detectedVideoMime) {
        res.status(400).json({ error: 'Uploaded file does not match a valid MP4, WebM, or MOV video header.' });
        return;
      }
      // To avoid gateway timeouts on large inline video uploads, automatically use validated keyframes when > 4 MB or > 60s
      if (videoBuf.byteLength <= VIDEO_FAST_INLINE_BYTES && payload.durationSec <= 60) {
        videoBase64 = stripBase64DataUrl(payload.videoDataUrl).base64;
        videoMimeType = detectedVideoMime;
      } else {
        console.info(
          `[VERIFY_VIDEO] Inline clip (${Math.round(videoBuf.byteLength / 1024)} KB, ${payload.durationSec.toFixed(1)}s) skipped to prevent timeout; using ${validatedFrames.length} keyframes.`
        );
      }
    }

    const safeFileName = path.basename(payload.fileName).replace(/[^\w.\- ()]/g, '_');

    const draft = await verifyVideo({
      frames: validatedFrames,
      videoBase64,
      videoMimeType,
      claim: payload.claim ?? undefined,
      fileName: safeFileName,
      fileSize: payload.fileSize,
      durationSec: payload.durationSec,
      resolution: payload.resolution ?? undefined,
      language: payload.language ?? req.user!.preferredLanguage,
      sourceUrls: payload.sourceUrls,
    });

    const saved = saveReport(req.user!.id, draft);
    res.status(201).json(saved);
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/verify/url', requireAuth, verifyLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const payload = urlVerifySchema.parse(req.body);
    const safetyCheck = await validateSafeExternalUrl(payload.url);
    if (!safetyCheck.ok) {
      res.status(400).json({ error: safetyCheck.reason });
      return;
    }

    const fetchedArticle = await safelyFetchArticle(safetyCheck.url.toString());
    const draft = await verifyUrl({
      url: safetyCheck.url.toString(),
      claim: payload.claim,
      fetchedArticle,
      language: payload.language ?? req.user!.preferredLanguage,
      sourceUrls: payload.sourceUrls,
    });

    const saved = saveReport(req.user!.id, draft);
    res.status(201).json(saved);
  } catch (error) {
    sendError(res, error);
  }
});

// ==========================================
// PROTECTED AI CHATBOT & VOICE ASSISTANT ROUTES
// ==========================================

app.get('/api/chat/conversations', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    res.json({ items: listConversationsForUser(req.user!.id) });
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/chat/conversations', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const payload = createConversationSchema.parse(req.body ?? {});
    const conversation = createConversationForUser({
      userId: req.user!.id,
      title: payload.title || 'New conversation',
      reportId: payload.reportId ?? null,
      language: payload.language ?? req.user!.preferredLanguage,
    });
    res.status(201).json(conversation);
  } catch (error) {
    sendError(res, error);
  }
});

app.get(
  '/api/chat/conversations/:id/messages',
  requireAuth,
  (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = getMessagesForConversation(req.user!.id, req.params.id);
      res.json({ items });
    } catch (error) {
      sendError(res, error);
    }
  }
);

app.post(
  '/api/chat/conversations/:id/messages',
  requireAuth,
  chatLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const payload = sendMessageSchema.parse(req.body);
      const language: AppLanguage = payload.language ?? req.user!.preferredLanguage;
      const priorHistory = getMessagesForConversation(req.user!.id, req.params.id);

      const userMessage = appendChatMessage({
        userId: req.user!.id,
        conversationId: req.params.id,
        role: 'user',
        content: payload.content,
        language,
        updateTitleIfDefault: payload.content,
      });

      if (!userMessage) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }

      const activeReport = payload.reportId
        ? getReportByIdForUser(req.user!.id, payload.reportId)
        : null;

      const recentReportsSummary = !activeReport
        ? listReportsForUser(req.user!.id, { limit: 5 }).items.map((r) => ({
            title: r.title,
            verdict: r.verdict,
            inputType: r.inputType,
            confidence: r.confidence,
          }))
        : undefined;

      const replyText = await chatWithAssistant({
        userMessage: payload.content,
        history: priorHistory,
        language,
        activeReport,
        recentReportsSummary,
      });

      const assistantMessage = appendChatMessage({
        userId: req.user!.id,
        conversationId: req.params.id,
        role: 'assistant',
        content: replyText,
        language,
      });

      res.status(201).json({
        userMessage,
        assistantMessage,
      });
    } catch (error) {
      sendError(res, error);
    }
  }
);

app.delete(
  '/api/chat/conversations/:id/messages',
  requireAuth,
  (req: AuthenticatedRequest, res: Response) => {
    try {
      const ok = clearMessagesForConversation(req.user!.id, req.params.id);
      if (!ok) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      res.json({ cleared: true });
    } catch (error) {
      sendError(res, error);
    }
  }
);

app.delete(
  '/api/chat/conversations/:id',
  requireAuth,
  (req: AuthenticatedRequest, res: Response) => {
    try {
      const deleted = deleteConversationForUser(req.user!.id, req.params.id);
      if (!deleted) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      res.json({ deleted: true });
    } catch (error) {
      sendError(res, error);
    }
  }
);

// ==========================================
// PROTECTED TEXT-TO-SPEECH ROUTE
// ==========================================

app.post('/api/tts', requireAuth, ttsLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const payload = ttsSchema.parse(req.body);
    const result = await synthesizeSpeech({
      text: payload.text,
      language: payload.language ?? req.user!.preferredLanguage,
      voice: payload.voice ?? req.user!.ttsVoice,
      speakingRate: payload.speakingRate ?? req.user!.ttsSpeed,
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.use('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const status = (err as { status?: number; statusCode?: number })?.status ?? 400;
  if (status === 413) {
    res.status(413).json({ error: 'Uploaded payload exceeds the server size limit.' });
    return;
  }
  res.status(400).json({ error: 'Malformed request body.' });
});

async function startServer() {
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.use('*', async (req: Request, res: Response) => {
      try {
        const url = req.originalUrl;
        let template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (e) {
        vite.ssrFixStacktrace(e as Error);
        res.status(500).end((e as Error).message);
      }
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.use('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TRUTHGUARD AI server listening on http://localhost:${PORT}`);
  });
}

startServer();
