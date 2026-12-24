export type ProviderId =
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'nvidia'
  | 'cloudflare'
  | 'cohere'
  | 'mistral'
  | 'zai'
  | 'pollinations'
  | 'github'
  | 'huggingface'
  | 'aihorde';

export type QuotaWindowType = 'rpm' | 'rpd' | 'monthly' | 'neurons_daily' | 'tpm' | 'custom';
export type ProjectType = 'story' | 'document' | 'storyboard' | 'comic' | 'image' | 'audio' | 'video';
export type SourceFidelity = 'faithful' | 'creative';

export type BookPageSize = 'a4' | 'a5' | '6x9' | 'letter';
export type BookFontFamily = 'serif' | 'sans' | 'mono';
export type BookImagePosition = 'top' | 'bottom' | 'split' | 'full';
export type BookChapterLength = 'Short' | 'Medium' | 'Long';

export interface BookLayoutSettings {
  pageSize: BookPageSize;
  fontFamily: BookFontFamily;
  fontSizePt: number;
  marginPt: number;
  lineHeight: number;
  paragraphSpacingPt: number;
  showPageNumbers: boolean;
  showHeaders: boolean;
  showToc: boolean;
  includeCoverPage: boolean;
  includeCopyrightPage: boolean;
  includeDedicationPage: boolean;
  includePrefacePage: boolean;
  includeBackMatter: boolean;
  chapterStartNewPage: boolean;
}

export interface BookDocumentMeta {
  subtitle: string;
  authorName: string;
  copyrightText: string;
  dedication: string;
  preface: string;
  acknowledgements: string;
  authorBio: string;
  backCoverBlurb: string;
  genre: string;
  perspective: string;
  chapterLength: BookChapterLength;
  setting: string;
  middleArc: string;
  bookEndingText: string;
  coverMediaAssetId?: string;
  coverAttribution?: StockImageAttribution;
  selectedProvider?: string;
  selectedModel?: string;
  layout: BookLayoutSettings;
}

export interface BookChapter {
  id: string;
  chapterNumber: number;
  title: string;
  summary: string;
  keyEvents: string;
  content: string;
  authorNotes: string;
  imagePrompt: string;
  mediaAssetId?: string;
  imageAttribution?: StockImageAttribution;
  imagePosition: BookImagePosition;
  imageCaption: string;
  characters: string[];
  revision?: number;
}

export interface CharacterItem {
  name: string;
  role: string;
  visualDescription: string;
}

export interface StockImageAttribution {
  provider: 'pixabay' | 'unsplash';
  externalId: string;
  originalUrl: string;
  thumbnailUrl?: string;
  photographer: string;
  photographerUrl: string;
  pageUrl: string;
  sourceName: string;
  sourceUrl: string;
  licenseNote: string;
  downloadLocation?: string;
  cachedAt: string;
  expiresAt?: string;
}

export interface SceneItem {
  id: string;
  sceneNumber: number;
  title: string;
  description: string;
  characters: string[];
  location: string;
  cameraAngle: string;
  visualComposition: string;
  dialogue: string;
  narration: string;
  imagePrompt: string;
  durationSec: number;
  mediaAssetId?: string;
  imageAttribution?: StockImageAttribution;
  audioAssetId?: string;
  audioDurationSec?: number;
  includeInVideo?: boolean;
}

export interface ComicPanel {
  id: string;
  panelNumber: number;
  caption: string;
  dialogue: string;
  speaker: string;
  visualPrompt: string;
  mediaAssetId?: string;
  colSpan?: number;
}

export type BookPageLayout =
  | 'cover'
  | 'image_top'
  | 'split'
  | 'full_text'
  | 'full_image'
  | 'comic';

export interface ComicPage {
  id: string;
  pageNumber: number;
  layout: '2-panel' | '3-panel' | '4-panel' | '6-panel';
  panels: ComicPanel[];
  title?: string;
  bodyText?: string;
  caption?: string;
  mediaAssetId?: string;
  imageAttribution?: StockImageAttribution;
  bookLayout?: BookPageLayout;
  imagePrompt?: string;
}

export type MusicPresetId =
  | 'ambient'
  | 'lofi'
  | 'cinematic'
  | 'piano'
  | 'synthwave'
  | 'acoustic';

export type MusicScaleId = 'major' | 'minor' | 'pentatonic' | 'dorian' | 'lydian';

export interface MusicTrackConfig {
  source: 'synth' | 'upload';
  preset: MusicPresetId;
  bpm: number;
  durationSec: number;
  keyRoot: string;
  scale: MusicScaleId;
  density: number; // 0.2 - 1
  padLevel: number; // 0 - 1
  melodyLevel: number; // 0 - 1
  bassLevel: number; // 0 - 1
  rhythmLevel: number; // 0 - 1
  trimStartSec: number;
  trimEndSec: number;
  fadeInSec: number;
  fadeOutSec: number;
  gain: number; // 0.1 - 2
  playbackRate: number; // 0.5 - 2
  filterCutoffHz: number; // 400 - 18000
  audioAssetId?: string;
  originalFilename?: string;
  rawDurationSec?: number;
}

export interface VideoSettings {
  aspectRatio: '16:9' | '9:16' | '1:1';
  transition: 'fade' | 'cut' | 'slide';
  showCaptions: boolean;
  showTextOverlay: boolean;
  bgMusicAssetId?: string;
  bgMusicName?: string;
  bgMusicVolume: number;
  fullStoryAudioAssetId?: string;
  fullStoryAudioName?: string;
  audioMixMode?: 'per_scene' | 'full_story' | 'both';
  autoFitDurations?: boolean;
  renderEngine?: 'auto' | 'server' | 'browser';
  resolutionPreset?: '720p' | '1080p';
  fps?: 24 | 30;
}

export interface StoryProject {
  id: string;
  ownerId: string;
  title: string;
  type: ProjectType;
  summary: string;
  sourceText?: string;
  sourceFidelity?: SourceFidelity;
  style?: string;
  tone?: string;
  audience?: string;
  language?: string;
  narrationStyle?: string;
  storyBody?: string;
  beginning?: string;
  mainEvents?: string;
  climax?: string;
  ending?: string;
  characters?: CharacterItem[];
  scenes?: SceneItem[];
  comicPages?: ComicPage[];
  videoSettings?: VideoSettings;
  providerMeta?: {
    provider: string;
    model: string;
    usedByok?: boolean;
  };
  bookSchemaVersion?: number;
  bookMeta?: BookDocumentMeta;
  bookChapters?: BookChapter[];
  wordCount: number;
  sceneCount: number;
  version: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type ProjectSyncStatus = 'synced' | 'saving' | 'saved_local' | 'syncing' | 'failed' | 'conflict';

export interface ProjectConflictInfo {
  reason: 'cloud_newer' | 'legacy_richer_local';
  cloudProject: StoryProject;
  localUpdatedAt: number;
  cloudSummary: string;
  localSummary: string;
}

export interface ProjectSyncInfo {
  status: ProjectSyncStatus;
  dirty: boolean;
  localRevision: number;
  cloudRevision: number;
  lastSyncedAt?: string;
  lastError?: string;
  conflict?: ProjectConflictInfo;
}

export interface ProjectVersion {
  id: string;
  projectId: string;
  ownerId: string;
  versionNumber: number;
  title: string;
  summary?: string;
  storyBody?: string;
  beginning?: string;
  mainEvents?: string;
  climax?: string;
  ending?: string;
  characters?: CharacterItem[];
  scenes?: SceneItem[];
  comicPages?: ComicPage[];
  videoSettings?: VideoSettings;
  providerMeta?: StoryProject['providerMeta'];
  bookSchemaVersion?: number;
  bookMeta?: BookDocumentMeta;
  chapters?: BookChapter[];
  note?: string;
  createdAt?: unknown;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  photoURL?: string;
  theme: 'dark' | 'light';
  defaultLanguage?: string;
  defaultAudience?: string;
  role: 'user';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VaultPublicStatus {
  provider: ProviderId;
  configured: boolean;
  verified: boolean;
  last4: string | null;
  verifiedAt: string | null;
  hasAccountId: boolean;
}

export interface LiveHeaderSnapshot {
  limitRequests?: number;
  remainingRequests?: number;
  limitTokens?: number;
  remainingTokens?: number;
  resetAt?: string;
  capturedAt: string;
}

export interface QuotaSnapshot {
  provider: ProviderId;
  providerName: string;
  windowLabel: string;
  windowType: QuotaWindowType;
  limitSummary: string;
  used: number;
  limit: number | null;
  remaining: number | null;
  percentUsed: number | null;
  unit: string;
  source: 'live_header' | 'app_tracked';
  resetAt: string | null;
  cooldownUntil: string | null;
  requestsThisMinute: number;
  requestsToday: number;
  requestsThisMonth: number;
  tokensThisMinute: number;
  estimatedNeuronsToday: number;
  lastModel: string | null;
  lastUpdatedAt: string | null;
  liveHeaders?: LiveHeaderSnapshot;
}

export interface VoiceOption {
  id: string;
  label: string;
  gender: 'Male' | 'Female' | 'Neutral';
  tone: string;
  languages: string[];
}

export interface LanguageOption {
  code: string;
  label: string;
}

export interface ProviderLimitSpec {
  windowType: QuotaWindowType;
  windowLabel: string;
  unit: string;
  defaultLimit: number | null;
  rpmLimit?: number | null;
  rpdLimit?: number | null;
  monthlyLimit?: number | null;
  tpmLimit?: number | null;
  dailyNeuronsLimit?: number | null;
  supportsLiveHeaders: boolean;
  summary: string;
}

export interface ModelCapability {
  id: string;
  provider: ProviderId;
  providerName: string;
  label: string;
  task: 'text' | 'ocr' | 'image' | 'tts';
  description: string;
  freeTierAvailable: boolean;
  requiresUserKey: boolean;
  optionalKey?: boolean;
  billingNote: string;
  availability: 'available' | 'byok_required' | 'optional_key';
  contextLimit?: string;
  supportedLanguages: LanguageOption[];
  supportedVoices?: VoiceOption[];
  supportsMultiSpeaker?: boolean;
  supportedOutputFormats?: string[];
  supportedAspectRatios?: string[];
  supportedResolutions?: string[];
  lastVerified: string;
}

export interface ProviderMetadata {
  id: ProviderId;
  name: string;
  shortName: string;
  categoryLabels: string[];
  requiresAccountId: boolean;
  optionalKey?: boolean;
  keyPlaceholder: string;
  keyPortalUrl: string;
  docsUrl: string;
  freeTierSummary: string;
  billingNotice: string;
  limitSpec: ProviderLimitSpec;
}

export interface AdminConfig {
  announcement?: string;
  announcementEnabled: boolean;
  adsEnabled: boolean;
  sponsorMessage?: string;
  sponsorUrl?: string;
  featureFlags?: Record<string, boolean>;
  updatedBy: string;
  updatedAt?: unknown;
}
