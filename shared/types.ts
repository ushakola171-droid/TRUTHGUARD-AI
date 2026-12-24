export type Verdict = 'SUPPORTED' | 'MISLEADING' | 'FALSE' | 'UNVERIFIED';

export type InputType = 'text' | 'image' | 'video' | 'url';

export interface ExtractedClaim {
  claim: string;
  assessment: Verdict;
  reasoning: string;
  contextNote?: string;
}

export interface EvidenceItem {
  point: string;
  sourceTitle?: string;
  sourceUrl?: string;
}

export interface ExtractedEntities {
  events: string[];
  names: string[];
  dates: string[];
  locations: string[];
  keywords: string[];
}

export type SearchProviderId =
  | 'gdelt'
  | 'google_news_rss'
  | 'rss'
  | 'wikipedia'
  | 'user_provided'
  | 'submitted_url';

export interface SearchProviderStatus {
  provider: SearchProviderId;
  label: string;
  status: 'ok' | 'empty' | 'error' | 'skipped';
  resultCount: number;
  cached?: boolean;
  latencyMs?: number;
  message?: string;
}

export interface FreeSearchMetadata {
  mode: 'free_news_search';
  queries: string[];
  totalUniqueArticles: number;
  providers: SearchProviderStatus[];
  allProvidersFailed: boolean;
  confidenceFactors?: {
    independentDomains: number;
    highCredibilityCount: number;
    freshArticlesCount: number;
    userSourcesCount: number;
    maxEvidenceConfidence: number;
  };
}

export interface SourceLink {
  title: string;
  url: string;
  domain: string;
  origin:
    | 'search_grounding'
    | 'submitted_url'
    | 'url_context'
    | 'user_provided'
    | 'gdelt'
    | 'google_news_rss'
    | 'rss'
    | 'wikipedia';
  provider?: SearchProviderId;
  publisher?: string;
  publishedDate?: string;
  snippet?: string;
  credibilityTier?: 'high' | 'reference' | 'standard';
  accessType?: 'direct_article' | 'search_based' | 'user_provided' | 'blocked_submitted_url';
}

export interface ImageModalityDetails {
  kind: 'image';
  fileName: string;
  mimeType: string;
  fileSize: number;
  width?: number;
  height?: number;
  captionProvided?: string;
  visualDescription: string;
  extractedText: string[];
  captionComparison: string;
  misleadingContextIndicators: string[];
  forensicNote: string;
}

export interface VideoModalityDetails {
  kind: 'video';
  fileName: string;
  mimeType: string;
  fileSize: number;
  durationSec: number;
  resolution?: string;
  claimProvided?: string;
  analysisMode: 'full_video_and_audio' | 'keyframes_only';
  frameCountAnalyzed: number;
  frameTimestampsSec: number[];
  visibleObjectsAndEvents: string[];
  audioAndSpeechSummary: string;
  contextComparison: string;
  forensicNote: string;
}

export interface UrlModalityDetails {
  kind: 'url';
  submittedUrl: string;
  finalUrl?: string;
  domain: string;
  articleTitle?: string;
  authorOrOutlet?: string;
  publishedDate?: string;
  fetchStatus: 'fetched' | 'inaccessible' | 'partial';
  httpStatus?: number;
  fetchMessage?: string;
  fallbackTriggered?: boolean;
  fallbackReason?: string;
  fallbackSourceCount?: number;
  evidenceBasis?: 'direct_and_search' | 'search_only_fallback' | 'direct_only' | 'no_evidence';
  inferredTitleFromUrl?: string;
  inferredDateFromUrl?: string;
  contentExcerpt?: string;
  claimProvided?: string;
}

export interface TextModalityDetails {
  kind: 'text';
  characterCount: number;
  wordCount: number;
}

export type ModalityDetails =
  | TextModalityDetails
  | ImageModalityDetails
  | VideoModalityDetails
  | UrlModalityDetails;

export interface OriginalInputRecord {
  type: InputType;
  text?: string;
  caption?: string;
  claim?: string;
  url?: string;
  fileName?: string;
  fileSize?: number;
  mimeType?: string;
  durationSec?: number;
  frameCount?: number;
  sourceUrls?: string[];
}

export interface VerificationReport {
  id: string;
  inputType: InputType;
  title: string;
  inputSummary: string;
  originalInput: OriginalInputRecord;
  verdict: Verdict;
  confidence: number;
  confidenceLabel: string;
  summary: string;
  explanation: string;
  extractedClaims: ExtractedClaim[];
  extractedEntities?: ExtractedEntities;
  misleadingStatements: string[];
  supportingEvidence: EvidenceItem[];
  contradictingEvidence: EvidenceItem[];
  sources: SourceLink[];
  modalityDetails: ModalityDetails;
  groundingUsed?: boolean;
  groundingUnavailableReason?: string;
  verificationMode?: 'free_news_search' | 'live_search' | 'user_sources' | 'preliminary_fallback';
  freeSearchMeta?: FreeSearchMetadata;
  sourceFetchNotes?: string[];
  fromCache?: boolean;
  createdAt: string;
}

export interface ReportListItem {
  id: string;
  inputType: InputType;
  title: string;
  inputSummary: string;
  verdict: Verdict;
  confidence: number;
  confidenceLabel: string;
  claimCount: number;
  sourceCount: number;
  groundingUsed?: boolean;
  searchProviders?: string[];
  createdAt: string;
}

export interface DashboardStats {
  totalAnalyses: number;
  byVerdict: Record<Verdict, number>;
  byInputType: Record<InputType, number>;
  dailyActivity: Array<{
    date: string;
    label: string;
    SUPPORTED: number;
    MISLEADING: number;
    FALSE: number;
    UNVERIFIED: number;
    total: number;
  }>;
  recentActivity: ReportListItem[];
}

export const VERDICT_META: Record<
  Verdict,
  {
    label: string;
    shortDescription: string;
    textClass: string;
    bgClass: string;
    borderClass: string;
    chartColor: string;
  }
> = {
  SUPPORTED: {
    label: 'Verified',
    shortDescription: 'Supported and substantiated by reliable, corroborated evidence.',
    textClass: 'text-emerald-700',
    bgClass: 'bg-emerald-50',
    borderClass: 'border-emerald-200',
    chartColor: '#16a34a',
  },
  MISLEADING: {
    label: 'Partially Verified',
    shortDescription: 'Contains partial facts mixed with missing context, distortion, or misleading framing.',
    textClass: 'text-amber-700',
    bgClass: 'bg-amber-50',
    borderClass: 'border-amber-200',
    chartColor: '#d97706',
  },
  FALSE: {
    label: 'False',
    shortDescription: 'Directly contradicted by credible, verified evidence.',
    textClass: 'text-red-700',
    bgClass: 'bg-red-50',
    borderClass: 'border-red-200',
    chartColor: '#dc2626',
  },
  UNVERIFIED: {
    label: 'Unverified',
    shortDescription: 'Insufficient reliable evidence available to confirm or refute.',
    textClass: 'text-slate-700',
    bgClass: 'bg-slate-100',
    borderClass: 'border-slate-300',
    chartColor: '#64748b',
  },
};

export const INPUT_TYPE_LABELS: Record<InputType, string> = {
  text: 'Text',
  image: 'Image',
  video: 'Video',
  url: 'News URL',
};

export type AppLanguage = 'en' | 'te' | 'hi';

export const LANGUAGE_OPTIONS: Array<{
  code: AppLanguage;
  label: string;
  nativeLabel: string;
  bcp47: string;
}> = [
  { code: 'en', label: 'English', nativeLabel: 'English', bcp47: 'en-US' },
  { code: 'te', label: 'Telugu', nativeLabel: 'తెలుగు', bcp47: 'te-IN' },
  { code: 'hi', label: 'Hindi', nativeLabel: 'हिन्दी', bcp47: 'hi-IN' },
];

export const GEMINI_TTS_VOICES = [
  { id: 'Kore', label: 'Kore (Clear & Calm)' },
  { id: 'Puck', label: 'Puck (Bright & Friendly)' },
  { id: 'Charon', label: 'Charon (Measured & Deep)' },
  { id: 'Fenrir', label: 'Fenrir (Warm & Authoritative)' },
  { id: 'Zephyr', label: 'Zephyr (Crisp & Neutral)' },
] as const;

export type GeminiTtsVoiceId = (typeof GEMINI_TTS_VOICES)[number]['id'];

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  preferredLanguage: AppLanguage;
  ttsVoice: GeminiTtsVoiceId;
  ttsSpeed: number;
  isGuest: boolean;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  expiresAt: string;
  user: UserProfile;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  language: AppLanguage;
  createdAt: string;
}

export interface ChatConversation {
  id: string;
  title: string;
  reportId: string | null;
  language: AppLanguage;
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
}

export interface TtsSynthesisResponse {
  audioBase64: string;
  mimeType: string;
  provider: 'gemini_tts';
}
