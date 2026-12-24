import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { requireAdmin, requireAuth } from './server/authMiddleware.ts';
import { MODEL_REGISTRY, PROVIDER_IDS, PROVIDERS, type ProviderId } from './server/modelRegistry.ts';
import {
  BOOK_ASSIST_MAX_SELECTION_CHARS,
  BOOK_CHAPTER_AUTHOR_NOTES_MAX,
  BOOK_CHAPTER_KEY_EVENTS_MAX,
  BOOK_CHAPTER_SUMMARY_MAX,
  BOOK_CHAPTER_TITLE_MAX,
  BOOK_MAX_CHAPTERS,
  OCR_MAX_BASE64_CHARS,
  SCENE_MAX_DURATION_SEC,
  SCENE_MIN_DURATION_SEC,
  TTS_SINGLE_MAX_CHARS,
  TTS_SPEAKER2_MAX_CHARS,
  VIDEO_MAX_DURATION_SEC,
  VIDEO_MAX_SCENES,
} from './shared/studioLimits.ts';
import {
  deleteAllVaultKeysForUser,
  deleteVaultKey,
  getVaultStatusForUser,
  redactApiSecrets,
  saveVaultKey,
  testVaultKey,
} from './server/keyVault.ts';
import { getUsageSnapshotsForUser } from './server/usageTracker.ts';
import {
  appendStoryScenes,
  assistBookWriting,
  generateBookChapter,
  generateBookOutline,
  generateComicScript,
  generateStory,
  generateStudioImage,
  refineStorySection,
  runImageOcr,
  synthesizeSpeech,
} from './server/aiAdapters.ts';
import {
  getNeuralTtsCatalog,
  synthesizeNeuralSpeech,
} from './server/neuralTts.ts';
import {
  addContactSubmission,
  getAdminRuntimeOverview,
  incrementRateLimitCounter,
  incrementRequestCounter,
  recordSafeError,
  updateAdminRuntimeSettings,
} from './server/adminStore.ts';
import { syncAllRuntimeToFirestore } from './server/sqliteStore.ts';
import {
  AiHordeError,
  cancelAiHordeJob,
  checkAiHordeJob,
  fetchAiHordeImageAsDataUrl,
  getAiHordeJobStatus,
  getAiHordeModels,
  getAiHordeQuota,
  submitAiHordeJob,
} from './server/aiHorde.ts';
import {
  PIXABAY_CATEGORIES,
  PIXABAY_COLORS,
  deleteAdminStockKey,
  fetchStockImageAsDataUrl,
  getAllStockProviderStatuses,
  getEnabledStockProvidersSummary,
  getUnsplashTier,
  sanitizeSecretOutput,
  saveAdminStockKey,
  searchStockImages,
  setUnsplashTier,
  testStockProviderConnection,
  trackUnsplashDownload,
} from './server/stockImages.ts';
import {
  cancelManagedRenderJob,
  cleanupManagedRenderJob,
  createManagedRenderJob,
  getManagedRenderJobStatus,
  getManagedRenderOutputPath,
  isServerFfmpegAvailable,
  saveManagedJobAsset,
  startManagedRenderJob,
} from './server/videoRenderer.ts';

const app = express();
const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

app.set('trust proxy', 1);

// Secure HTTP headers (preserve AI Studio iframe embedding AND Firebase Google OAuth popups)
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    frameguard: false,
  }),
);

// Strict origin check for state-changing API requests
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  incrementRequestCounter();
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const appUrl = process.env.APP_URL;

  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const appHost = appUrl ? new URL(appUrl).host : null;
      const allowed =
        originHost === host ||
        (appHost && originHost === appHost) ||
        originHost.startsWith('localhost:') ||
        originHost.startsWith('127.0.0.1:');
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      }
    } catch {
      // Ignore malformed origin
    }
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(express.json({ limit: '12mb' }));

// Serve single-threaded FFmpeg.wasm core assets locally (no SharedArrayBuffer / COOP/COEP needed)
app.use(
  '/ffmpeg',
  express.static(path.resolve(APP_ROOT, 'node_modules/@ffmpeg/core/dist/esm'), {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.wasm')) {
        res.setHeader('Content-Type', 'application/wasm');
      } else if (filePath.endsWith('.js')) {
        res.setHeader('Content-Type', 'text/javascript');
      }
      res.setHeader('Cache-Control', 'public, max-age=86400');
    },
  }),
);

// Sliding-window in-memory rate limiter
const rateBuckets = new Map<string, number[]>();
function createRateLimiter(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.path}::${req.user?.uid || req.ip || 'anon'}`;
    const now = Date.now();
    const history = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (history.length >= maxRequests) {
      incrementRateLimitCounter();
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait a moment before sending more requests.',
      });
      return;
    }
    history.push(now);
    rateBuckets.set(key, history);
    next();
  };
}

const aiLimiter = createRateLimiter(45, 10 * 60 * 1000);
const hordePollLimiter = createRateLimiter(180, 5 * 60 * 1000);
const vaultLimiter = createRateLimiter(25, 10 * 60 * 1000);
const contactLimiter = createRateLimiter(10, 15 * 60 * 1000);
const stockSearchLimiter = createRateLimiter(60, 60 * 1000);
const stockActionLimiter = createRateLimiter(40, 60 * 1000);

// Health & Provider Registry
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    platformKeyAvailable: Boolean(process.env.GEMINI_API_KEY),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/providers/registry', (_req, res) => {
  res.json({
    providers: PROVIDERS,
    models: MODEL_REGISTRY,
    platformDefaultReady: Boolean(process.env.GEMINI_API_KEY),
  });
});

app.get('/api/providers/usage', requireAuth, (req, res) => {
  const snapshots = getUsageSnapshotsForUser(req.user!.uid);
  res.json({
    snapshots,
    timestamp: new Date().toISOString(),
  });
});

// Public Contact Route
const contactSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254),
  topic: z.enum(['General Support', 'Education / School Licensing', 'Business / Agency Licensing', 'Sponsorship / Affiliate', 'Privacy / Data Request']),
  message: z.string().trim().min(10).max(3000),
});

app.post('/api/contact', contactLimiter, (req, res) => {
  const parsed = contactSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all contact fields with a valid email and message.' });
    return;
  }
  const submission = addContactSubmission(parsed.data);
  res.status(201).json({ ok: true, id: submission.id });
});

// BYOK API Key Vault Routes (Strict Auth + Encryption)
const providerEnum = z.enum(PROVIDER_IDS);

app.get('/api/vault/status', requireAuth, (req, res) => {
  const statuses = getVaultStatusForUser(req.user!.uid);
  res.json({ statuses });
});

const saveKeySchema = z.object({
  provider: providerEnum,
  apiKey: z.string().trim().min(8).max(300),
  accountId: z.string().trim().max(128).optional(),
});

app.post('/api/vault/save', requireAuth, vaultLimiter, async (req, res) => {
  const parsed = saveKeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid API key format.' });
    return;
  }
  try {
    const status = saveVaultKey(
      req.user!.uid,
      parsed.data.provider,
      parsed.data.apiKey,
      parsed.data.accountId,
    );
    res.json({ status });
  } catch (err) {
    recordSafeError('/api/vault/save', err);
    res.status(500).json({ error: 'Failed to store API key securely.' });
  }
});

app.post('/api/vault/test', requireAuth, vaultLimiter, async (req, res) => {
  const parsed = z.object({ provider: providerEnum }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid provider.' });
    return;
  }
  try {
    const result = await testVaultKey(req.user!.uid, parsed.data.provider);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/vault/test', err);
    const msg = err instanceof Error ? redactApiSecrets(err.message) : 'Test failed';
    res.status(400).json({ ok: false, message: msg });
  }
});

app.delete('/api/vault/:provider', requireAuth, vaultLimiter, (req, res) => {
  const parsed = providerEnum.safeParse(req.params.provider);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid provider.' });
    return;
  }
  deleteVaultKey(req.user!.uid, parsed.data as ProviderId);
  res.json({ ok: true, statuses: getVaultStatusForUser(req.user!.uid) });
});

app.delete('/api/account/vault-wipe', requireAuth, (req, res) => {
  const result = deleteAllVaultKeysForUser(req.user!.uid);
  if (result.remainingCount > 0) {
    res.status(500).json({
      error: 'Could not verify complete API vault erasure. Please retry.',
      ...result,
    });
    return;
  }
  res.json({ ok: true, ...result });
});

// AI Generation Routes
const ocrSchema = z.object({
  base64Data: z.string().min(10).max(OCR_MAX_BASE64_CHARS),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
});

app.post('/api/ai/ocr', requireAuth, aiLimiter, async (req, res) => {
  const parsed = ocrSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Upload a valid PNG, JPEG, or WebP image (max 8 MB).' });
    return;
  }
  try {
    const result = await runImageOcr(req.user!.uid, parsed.data.base64Data, parsed.data.mimeType);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/ocr', err);
    res.status(400).json({ error: err instanceof Error ? err.message : 'OCR failed.' });
  }
});

const storySchema = z.object({
  idea: z.string().max(12000).optional(),
  sourceText: z.string().max(80000).optional(),
  fidelity: z.enum(['faithful', 'creative']).optional(),
  style: z.string().trim().min(1).max(120).default('Adventure'),
  length: z.enum(['Short', 'Medium', 'Long', 'Epic', 'Custom']).default('Medium'),
  customWordCount: z.coerce.number().int().min(150).max(8000).optional(),
  audience: z.string().trim().min(1).max(120).default('General'),
  language: z.string().trim().min(1).max(64).default('English'),
  tone: z.string().trim().min(1).max(120).default('Vivid & Engaging'),
  sceneCount: z.coerce.number().int().min(2).max(VIDEO_MAX_SCENES),
  characterCount: z.coerce.number().int().min(1).max(20).default(4),
  narrationStyle: z.string().trim().min(1).max(120).default('Storyteller'),
  mainCharacter: z.string().max(500).optional(),
  setting: z.string().max(500).optional(),
  desiredEnding: z.string().max(600).optional(),
  additionalInstructions: z.string().max(1500).optional(),
  provider: providerEnum.default('gemini'),
  model: z.string().min(1).max(120).default('gemini-helium'),
});

app.post('/api/ai/story', requireAuth, aiLimiter, async (req, res) => {
  const parsed = storySchema.safeParse(req.body);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || 'parameter'}: ${issue.message}`)
      .join('; ');
    res.status(400).json({
      error: details
        ? `Invalid story generation parameters (${details}).`
        : 'Invalid story generation parameters.',
    });
    return;
  }
  if (!parsed.data.idea?.trim() && !parsed.data.sourceText?.trim()) {
    res.status(400).json({ error: 'Provide either a story idea or uploaded document text.' });
    return;
  }
  try {
    const result = await generateStory(req.user!.uid, parsed.data);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/story', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Story generation failed.',
    });
  }
});

const appendScenesSchema = z.object({
  title: z.string().trim().min(1).max(200),
  summary: z.string().max(2000).default(''),
  setting: z.string().max(1000).optional(),
  characters: z
    .array(
      z.object({
        name: z.string().max(100),
        role: z.string().max(120),
        visualDescription: z.string().max(500),
      }),
    )
    .max(20)
    .default([]),
  beginning: z.string().max(8000).optional(),
  mainEvents: z.string().max(16000).optional(),
  climax: z.string().max(8000).optional(),
  ending: z.string().max(8000).optional(),
  existingScenes: z
    .array(
      z.object({
        sceneNumber: z.coerce.number().int().min(1).max(VIDEO_MAX_SCENES),
        title: z.string().max(200),
        location: z.string().max(500).optional(),
        description: z.string().max(3000).optional(),
        narration: z.string().max(8000).optional(),
      }),
    )
    .max(VIDEO_MAX_SCENES - 1)
    .default([]),
  additionalCount: z.coerce.number().int().min(1).max(VIDEO_MAX_SCENES),
  direction: z.string().max(1500).optional(),
  style: z.string().trim().min(1).max(120).default('Adventure'),
  tone: z.string().trim().min(1).max(120).default('Vivid & Engaging'),
  audience: z.string().trim().min(1).max(120).default('General'),
  language: z.string().trim().min(1).max(64).default('English'),
  narrationStyle: z.string().trim().min(1).max(120).default('Storyteller'),
  provider: providerEnum.default('gemini'),
  model: z.string().min(1).max(120).default('gemini-helium'),
});

app.post('/api/ai/story/append', requireAuth, aiLimiter, async (req, res) => {
  const parsed = appendScenesSchema.safeParse(req.body);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || 'parameter'}: ${issue.message}`)
      .join('; ');
    res.status(400).json({ error: `Invalid continuation parameters (${details}).` });
    return;
  }
  try {
    const result = await appendStoryScenes(req.user!.uid, parsed.data);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/story/append', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Failed to generate additional scenes.',
    });
  }
});

// Dedicated Book Studio AI Routes (Zero silent fallback to another model)
const bookOutlineSchema = z.object({
  title: z.string().max(BOOK_CHAPTER_TITLE_MAX).optional(),
  idea: z.string().max(8000).optional(),
  description: z.string().max(BOOK_CHAPTER_SUMMARY_MAX).optional(),
  sourceText: z.string().max(120000).optional(),
  genre: z.string().min(1).max(64),
  audience: z.string().min(1).max(64),
  language: z.string().min(1).max(32).default('English'),
  style: z.string().min(1).max(64).default('Narrative'),
  tone: z.string().min(1).max(64).default('Engaging'),
  chapterCount: z.number().int().min(1).max(BOOK_MAX_CHAPTERS),
  chapterLength: z.enum(['Short', 'Medium', 'Long']).default('Medium'),
  perspective: z.string().min(1).max(64).default('Third-person limited'),
  mainCharacters: z.string().max(3000).optional(),
  setting: z.string().max(4000).optional(),
  provider: providerEnum,
  model: z.string().min(1).max(120),
});

app.post('/api/ai/book/outline', requireAuth, aiLimiter, async (req, res) => {
  const parsed = bookOutlineSchema.safeParse(req.body);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'field'}: ${i.message}`)
      .join('; ');
    res.status(400).json({ error: `Invalid book outline parameters (${details}).` });
    return;
  }
  if (!parsed.data.idea?.trim() && !parsed.data.sourceText?.trim() && !parsed.data.title?.trim()) {
    res.status(400).json({ error: 'Enter a book title, idea, or upload source text first.' });
    return;
  }
  try {
    const result = await generateBookOutline(req.user!.uid, parsed.data);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/book/outline', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Book outline generation failed.',
    });
  }
});

const bookChapterSchema = z.object({
  bookTitle: z.string().min(1).max(BOOK_CHAPTER_TITLE_MAX),
  subtitle: z.string().max(300).optional(),
  bookDescription: z.string().max(BOOK_CHAPTER_SUMMARY_MAX).optional(),
  genre: z.string().min(1).max(64).default('Fiction'),
  audience: z.string().min(1).max(64).default('General Readers'),
  language: z.string().min(1).max(32).default('English'),
  style: z.string().min(1).max(64).default('Narrative'),
  tone: z.string().min(1).max(64).default('Engaging'),
  perspective: z.string().min(1).max(64).default('Third-person limited'),
  setting: z.string().max(4000).optional(),
  characters: z
    .array(
      z.object({
        name: z.string().max(80),
        role: z.string().max(120),
        visualDescription: z.string().max(400).optional(),
      }),
    )
    .max(20)
    .optional(),
  totalChapters: z.number().int().min(1).max(BOOK_MAX_CHAPTERS),
  chapterNumber: z.number().int().min(1).max(BOOK_MAX_CHAPTERS),
  chapterTitle: z.string().min(1).max(BOOK_CHAPTER_TITLE_MAX),
  chapterSummary: z.string().max(BOOK_CHAPTER_SUMMARY_MAX).default(''),
  keyEvents: z.string().max(BOOK_CHAPTER_KEY_EVENTS_MAX).optional(),
  previousSummaries: z
    .array(
      z.object({
        chapterNumber: z.number().int().min(1).max(BOOK_MAX_CHAPTERS),
        title: z.string().max(BOOK_CHAPTER_TITLE_MAX),
        summary: z.string().max(1200),
      }),
    )
    .max(BOOK_MAX_CHAPTERS)
    .optional(),
  targetWords: z.number().int().min(200).max(3500).default(900),
  additionalNotes: z.string().max(BOOK_CHAPTER_AUTHOR_NOTES_MAX).optional(),
  provider: providerEnum,
  model: z.string().min(1).max(120),
});

app.post('/api/ai/book/chapter', requireAuth, aiLimiter, async (req, res) => {
  const parsed = bookChapterSchema.safeParse(req.body);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'field'}: ${i.message}`)
      .join('; ');
    res.status(400).json({ error: `Invalid chapter generation parameters (${details}).` });
    return;
  }
  try {
    const result = await generateBookChapter(req.user!.uid, parsed.data);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/book/chapter', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Chapter generation failed.',
    });
  }
});

const bookAssistSchema = z.object({
  action: z.enum(['continue', 'rewrite', 'expand', 'summarize', 'grammar']),
  text: z.string().min(1).max(BOOK_ASSIST_MAX_SELECTION_CHARS),
  context: z.string().max(3000).optional(),
  language: z.string().min(1).max(32).default('English'),
  tone: z.string().min(1).max(64).default('Engaging'),
  style: z.string().min(1).max(64).default('Narrative'),
  provider: providerEnum,
  model: z.string().min(1).max(120),
});

app.post('/api/ai/book/assist', requireAuth, aiLimiter, async (req, res) => {
  const parsed = bookAssistSchema.safeParse(req.body);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'field'}: ${i.message}`)
      .join('; ');
    res.status(400).json({ error: `Invalid writing assistant request (${details}).` });
    return;
  }
  try {
    const result = await assistBookWriting(req.user!.uid, parsed.data);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/book/assist', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Writing assistant failed.',
    });
  }
});

const refineSchema = z.object({
  action: z.enum(['regenerate', 'expand', 'shorten', 'polish']),
  sectionName: z.string().min(1).max(80),
  currentText: z.string().min(1).max(20000),
  contextSummary: z.string().max(2000).default(''),
  language: z.string().min(1).max(32).default('English'),
  tone: z.string().min(1).max(64).default('Balanced'),
  provider: providerEnum.optional(),
  model: z.string().min(1).max(120).optional(),
});

app.post('/api/ai/refine', requireAuth, aiLimiter, async (req, res) => {
  const parsed = refineSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid refinement request.' });
    return;
  }
  try {
    const result = await refineStorySection(req.user!.uid, parsed.data);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/refine', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Refinement failed.',
    });
  }
});

const comicSchema = z.object({
  storyTitle: z.string().min(1).max(160),
  storyBody: z.string().min(10).max(30000),
  style: z.string().min(1).max(64),
  pageCount: z.number().int().min(1).max(6),
  panelsPerPage: z.number().int().min(2).max(6),
  provider: providerEnum.optional(),
  model: z.string().min(1).max(120).optional(),
});

app.post('/api/ai/comic', requireAuth, aiLimiter, async (req, res) => {
  const parsed = comicSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid comic conversion parameters.' });
    return;
  }
  try {
    const result = await generateComicScript(req.user!.uid, parsed.data);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/comic', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Comic conversion failed.',
    });
  }
});

const imageSchema = z.object({
  prompt: z.string().trim().min(3).max(2000),
  negativePrompt: z.string().max(500).optional(),
  style: z.string().max(64).default('Editorial Illustration'),
  aspectRatio: z.string().max(16).default('1:1'),
  resolution: z.string().max(16).optional(),
  provider: providerEnum,
  model: z.string().min(1).max(120),
});

app.post('/api/ai/image', requireAuth, aiLimiter, async (req, res) => {
  const parsed = imageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid image generation parameters.' });
    return;
  }
  try {
    const result = await generateStudioImage(req.user!.uid, parsed.data);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/image', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Image generation failed.',
    });
  }
});

// AI Horde Async Image Generation Proxy (Default No-Key Provider + 20/day Server Quota)
app.get('/api/ai/horde/models', async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === '1';
    const data = await getAiHordeModels(forceRefresh);
    res.json(data);
  } catch (err) {
    recordSafeError('/api/ai/horde/models', err);
    res.status(502).json({ error: 'Could not load AI Horde model availability.' });
  }
});

app.get('/api/ai/horde/quota', requireAuth, (req, res) => {
  res.json({ quota: getAiHordeQuota(req.user!.uid) });
});

const hordeSubmitSchema = z.object({
  prompt: z.string().trim().min(3).max(1600),
  negativePrompt: z.string().max(600).optional(),
  style: z.string().max(80).optional(),
  aspectRatio: z.enum(['16:9', '9:16', '4:3', '3:4', '1:1']).optional(),
  model: z.string().max(120).optional(),
  steps: z.number().int().min(10).max(50).optional(),
  cfgScale: z.number().min(1).max(20).optional(),
  samplerName: z.string().max(40).optional(),
  seed: z.string().max(32).optional(),
  width: z.number().int().min(256).max(1024).optional(),
  height: z.number().int().min(256).max(1024).optional(),
  allowDowngrade: z.boolean().optional(),
});

app.post('/api/ai/horde/submit', requireAuth, aiLimiter, async (req, res) => {
  const parsed = hordeSubmitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid AI Horde generation parameters.' });
    return;
  }
  try {
    const result = await submitAiHordeJob(req.user!.uid, parsed.data);
    res.status(202).json(result);
  } catch (err) {
    recordSafeError('/api/ai/horde/submit', err);
    if (err instanceof AiHordeError) {
      res.status(err.httpStatus).json({
        error: redactApiSecrets(err.message),
        code: err.code,
        requiredKudos: err.requiredKudos,
        suggestedConfig: err.suggestedConfig,
        quota: getAiHordeQuota(req.user!.uid),
      });
      return;
    }
    const msg = err instanceof Error ? redactApiSecrets(err.message) : 'Could not submit AI Horde job.';
    const status = msg.toLowerCase().includes('allowance reached') ? 429 : 400;
    res.status(status).json({ error: msg, quota: getAiHordeQuota(req.user!.uid) });
  }
});

app.get('/api/ai/horde/check/:id', requireAuth, hordePollLimiter, async (req, res) => {
  try {
    const result = await checkAiHordeJob(req.user!.uid, req.params.id);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/horde/check', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Could not check job status.',
    });
  }
});

app.get('/api/ai/horde/status/:id', requireAuth, hordePollLimiter, async (req, res) => {
  try {
    const result = await getAiHordeJobStatus(req.user!.uid, req.params.id);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/horde/status', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Could not retrieve generation result.',
    });
  }
});

app.delete('/api/ai/horde/cancel/:id', requireAuth, hordePollLimiter, async (req, res) => {
  try {
    const result = await cancelAiHordeJob(req.user!.uid, req.params.id);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/horde/cancel', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Could not cancel generation job.',
    });
  }
});

const hordeFetchSchema = z.object({
  url: z.string().url().max(2048),
});

app.post('/api/ai/horde/fetch', requireAuth, aiLimiter, async (req, res) => {
  const parsed = hordeFetchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid generated image URL.' });
    return;
  }
  try {
    const result = await fetchAiHordeImageAsDataUrl(req.user!.uid, parsed.data.url);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/horde/fetch', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Could not download generated image.',
    });
  }
});

// Free Neural TTS Catalog (140+ locales, 300+ voices, 14 tone presets — no API key required)
app.get('/api/ai/tts/catalog', async (_req, res) => {
  try {
    const catalog = await getNeuralTtsCatalog();
    res.json(catalog);
  } catch (err) {
    recordSafeError('/api/ai/tts/catalog', err);
    res.status(500).json({ error: 'Could not load voice catalog.' });
  }
});

const ttsProviderEnum = z.enum(['free-neural', ...PROVIDER_IDS] as [string, ...string[]]);

const ttsSchema = z.object({
  provider: ttsProviderEnum,
  model: z.string().min(1).max(120),
  language: z.string().min(2).max(32),
  voice: z.string().min(1).max(100),
  tonePreset: z.string().max(40).optional(),
  styleDirection: z.string().max(260).optional(),
  ratePct: z.number().min(-50).max(100).optional(),
  pitchPct: z.number().min(-40).max(40).optional(),
  volumePct: z.number().min(-50).max(50).optional(),
  text: z.string().trim().min(1).max(TTS_SINGLE_MAX_CHARS),
  multiSpeaker: z.boolean().optional(),
  speaker2Name: z.string().max(40).optional(),
  speaker2Voice: z.string().max(100).optional(),
  speaker2Text: z.string().max(TTS_SPEAKER2_MAX_CHARS).optional(),
});

app.post('/api/ai/tts', requireAuth, aiLimiter, async (req, res) => {
  const parsed = ttsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid text-to-speech parameters.' });
    return;
  }
  try {
    if (parsed.data.provider === 'free-neural') {
      const neural = await synthesizeNeuralSpeech({
        voice: parsed.data.voice,
        text: parsed.data.text,
        tonePreset: parsed.data.tonePreset,
        styleDirection: parsed.data.styleDirection,
        ratePct: parsed.data.ratePct,
        pitchPct: parsed.data.pitchPct,
        volumePct: parsed.data.volumePct,
      });
      res.json({
        audioBase64: neural.audioBase64,
        mimeType: neural.mimeType,
        provider: 'free-neural',
        model: 'edge-neural-tts',
        usedByok: false,
        appliedProsody: neural.appliedProsody,
      });
      return;
    }

    const result = await synthesizeSpeech(req.user!.uid, {
      ...parsed.data,
      provider: parsed.data.provider as ProviderId,
    });
    res.json(result);
  } catch (err) {
    recordSafeError('/api/ai/tts', err);
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Audio generation failed.',
    });
  }
});

// Protected Admin Routes
app.get('/api/admin/overview', requireAuth, requireAdmin, (_req, res) => {
  res.json(getAdminRuntimeOverview());
});

const adminConfigSchema = z.object({
  aiHordeDailyLimit: z.number().int().min(1).max(500).optional(),
  firestoreSyncEnabled: z.boolean().optional(),
});

app.post('/api/admin/config', requireAuth, requireAdmin, async (req, res) => {
  const parsed = adminConfigSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Daily free image limit must be between 1 and 500.' });
    return;
  }
  const updated = updateAdminRuntimeSettings(parsed.data);
  if (updated.firestoreSyncEnabled) {
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    void syncAllRuntimeToFirestore(bearer);
  }
  res.json({ ok: true, ...updated });
});

// Stock Image Search (Pixabay + Unsplash) — Keys remain strictly server-side
const stockProviderEnum = z.enum(['pixabay', 'unsplash']);

app.get('/api/stock-images/status', requireAuth, (_req, res) => {
  res.json({
    enabled: getEnabledStockProvidersSummary(),
    categories: PIXABAY_CATEGORIES,
    colors: PIXABAY_COLORS,
  });
});

const stockSearchSchema = z.object({
  q: z.string().trim().min(1).max(120),
  provider: z.enum(['all', 'pixabay', 'unsplash']).default('all'),
  type: z.enum(['all', 'photo', 'illustration', 'vector']).default('all'),
  orientation: z.enum(['all', 'landscape', 'portrait', 'square']).default('all'),
  category: z.string().max(32).optional(),
  colors: z.string().max(32).optional(),
  page: z.coerce.number().int().min(1).max(50).default(1),
  perPage: z.coerce.number().int().min(3).max(30).default(18),
});

app.get('/api/stock-images/search', requireAuth, stockSearchLimiter, async (req, res) => {
  const parsed = stockSearchSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid search term (1–120 characters) and filter options.' });
    return;
  }
  try {
    const data = await searchStockImages({
      query: parsed.data.q,
      provider: parsed.data.provider,
      imageType: parsed.data.type,
      orientation: parsed.data.orientation,
      category: parsed.data.category,
      colors: parsed.data.colors,
      page: parsed.data.page,
      perPage: parsed.data.perPage,
    });
    res.json(data);
  } catch (err) {
    recordSafeError('/api/stock-images/search', err);
    res.status(502).json({ error: 'Could not search stock image providers right now.' });
  }
});

app.post('/api/stock-images/unsplash/track-download', requireAuth, stockActionLimiter, async (req, res) => {
  const parsed = z.object({ downloadLocation: z.string().url().max(1024) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid download tracking URL.' });
    return;
  }
  try {
    const result = await trackUnsplashDownload(parsed.data.downloadLocation);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/stock-images/unsplash/track-download', err);
    res.status(400).json({
      ok: false,
      message: err instanceof Error ? sanitizeSecretOutput(err.message) : 'Invalid tracking request.',
    });
  }
});

app.post('/api/stock-images/fetch', requireAuth, stockActionLimiter, async (req, res) => {
  const parsed = z.object({ url: z.string().url().max(2048) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid stock image URL.' });
    return;
  }
  try {
    const result = await fetchStockImageAsDataUrl(parsed.data.url);
    res.json(result);
  } catch (err) {
    recordSafeError('/api/stock-images/fetch', err);
    res.status(400).json({
      error: err instanceof Error ? sanitizeSecretOutput(err.message) : 'Could not fetch stock image.',
    });
  }
});

// Admin-Only Stock Image Provider Configuration
app.get('/api/admin/stock-providers', requireAuth, requireAdmin, (_req, res) => {
  res.json({
    providers: getAllStockProviderStatuses(),
    unsplashTier: getUnsplashTier(),
  });
});

app.post('/api/admin/stock-providers/tier', requireAuth, requireAdmin, vaultLimiter, (req, res) => {
  const parsed = z
    .object({
      provider: z.literal('unsplash'),
      tier: z.enum(['demo', 'production']),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Tier must be "demo" or "production" for Unsplash.' });
    return;
  }
  const status = setUnsplashTier(parsed.data.tier);
  res.json({
    ok: true,
    status,
    unsplashTier: getUnsplashTier(),
    providers: getAllStockProviderStatuses(),
  });
});

app.post('/api/admin/stock-providers/save', requireAuth, requireAdmin, vaultLimiter, (req, res) => {
  const parsed = z
    .object({
      provider: stockProviderEnum,
      apiKey: z.string().trim().min(8).max(260),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid API key (8–260 characters, no spaces).' });
    return;
  }
  try {
    const status = saveAdminStockKey(parsed.data.provider, parsed.data.apiKey);
    res.json({ ok: true, status, providers: getAllStockProviderStatuses() });
  } catch (err) {
    recordSafeError('/api/admin/stock-providers/save', err);
    res.status(400).json({
      error: err instanceof Error ? sanitizeSecretOutput(err.message) : 'Could not save key.',
    });
  }
});

app.post('/api/admin/stock-providers/test', requireAuth, requireAdmin, vaultLimiter, async (req, res) => {
  const parsed = z.object({ provider: stockProviderEnum }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid stock image provider.' });
    return;
  }
  try {
    const result = await testStockProviderConnection(parsed.data.provider);
    res.json({ ...result, providers: getAllStockProviderStatuses() });
  } catch (err) {
    recordSafeError('/api/admin/stock-providers/test', err);
    res.status(400).json({
      ok: false,
      message: err instanceof Error ? sanitizeSecretOutput(err.message) : 'Connection test failed.',
      providers: getAllStockProviderStatuses(),
    });
  }
});

app.delete('/api/admin/stock-providers/:provider', requireAuth, requireAdmin, vaultLimiter, (req, res) => {
  const parsed = stockProviderEnum.safeParse(req.params.provider);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid stock image provider.' });
    return;
  }
  const status = deleteAdminStockKey(parsed.data);
  res.json({ ok: true, status, providers: getAllStockProviderStatuses() });
});

// Native FFmpeg Video Rendering Pipeline (up to 50 frames / 10 minutes)
const videoRenderStartSchema = z.object({
  aspectRatio: z.enum(['16:9', '9:16', '1:1']),
  resolutionPreset: z.enum(['720p', '1080p']).optional(),
  fps: z.union([z.literal(24), z.literal(30)]).optional(),
  transition: z.enum(['fade', 'slide', 'cut']),
  audioMixMode: z.enum(['per_scene', 'full_story', 'both']).optional(),
  autoFitDurations: z.boolean().optional(),
  bgMusicVolume: z.number().min(0).max(1).optional(),
  fullStoryAudioKey: z.string().max(100).optional(),
  fullStoryDurationSec: z.number().min(0).max(VIDEO_MAX_DURATION_SEC).optional(),
  bgMusicKey: z.string().max(100).optional(),
  scenes: z
    .array(
      z.object({
        id: z.string().min(1).max(120),
        sceneNumber: z.coerce.number().int().min(1).max(VIDEO_MAX_SCENES),
        durationSec: z.coerce.number().min(SCENE_MIN_DURATION_SEC).max(SCENE_MAX_DURATION_SEC),
        imageKey: z.string().min(2).max(100),
        audioKey: z.string().min(2).max(100).optional(),
        audioDurationSec: z.number().min(0).max(VIDEO_MAX_DURATION_SEC).optional(),
      }),
    )
    .min(1)
    .max(VIDEO_MAX_SCENES),
  timelineSegments: z
    .array(
      z.object({
        imageKey: z.string().min(2).max(100),
        durationSec: z.coerce.number().min(0.04).max(VIDEO_MAX_DURATION_SEC),
      }),
    )
    .max(600)
    .optional(),
});

app.get('/api/video/render/capabilities', async (_req, res) => {
  const available = await isServerFfmpegAvailable();
  res.json({
    serverFfmpegAvailable: available,
    maxScenes: VIDEO_MAX_SCENES,
    maxDurationSec: VIDEO_MAX_DURATION_SEC,
  });
});

app.post('/api/video/render/start', requireAuth, async (req, res) => {
  const available = await isServerFfmpegAvailable();
  if (!available) {
    res.status(503).json({
      error: 'Native server FFmpeg encoder is not available on this host. Switch to browser fallback.',
      code: 'FFMPEG_UNAVAILABLE',
    });
    return;
  }
  const parsed = videoRenderStartSchema.safeParse(req.body);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'field'}: ${i.message}`)
      .join('; ');
    res.status(400).json({ error: `Invalid render specification (${details}).` });
    return;
  }
  try {
    const result = createManagedRenderJob(req.user!.uid, parsed.data);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? redactApiSecrets(err.message) : 'Could not create render job.',
    });
  }
});

app.post(
  '/api/video/render/:jobId/asset',
  requireAuth,
  express.raw({ type: 'application/octet-stream', limit: '25mb' }),
  (req, res) => {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    try {
      saveManagedJobAsset(req.params.jobId, req.user!.uid, key, buf);
      res.json({ ok: true, key, bytes: buf.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Asset upload failed.';
      res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
    }
  },
);

app.post('/api/video/render/:jobId/run', requireAuth, (req, res) => {
  try {
    startManagedRenderJob(req.params.jobId, req.user!.uid);
    res.status(202).json({ ok: true, status: 'running' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not start render job.';
    res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
  }
});

app.get('/api/video/render/:jobId/status', requireAuth, (req, res) => {
  try {
    const status = getManagedRenderJobStatus(req.params.jobId, req.user!.uid);
    res.json(status);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Render job not found.';
    res.status(msg.startsWith('Forbidden') ? 403 : 404).json({ error: msg });
  }
});

app.post('/api/video/render/:jobId/cancel', requireAuth, (req, res) => {
  try {
    cancelManagedRenderJob(req.params.jobId, req.user!.uid);
    res.json({ ok: true, status: 'cancelled' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not cancel render job.';
    res.status(msg.startsWith('Forbidden') ? 403 : 404).json({ error: msg });
  }
});

app.get('/api/video/render/:jobId/download', requireAuth, (req, res) => {
  try {
    const outPath = getManagedRenderOutputPath(req.params.jobId, req.user!.uid);
    res.download(outPath, 'storyframe-video.mp4', (err) => {
      cleanupManagedRenderJob(req.params.jobId, req.user!.uid);
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Failed to stream rendered MP4.' });
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Rendered MP4 unavailable.';
    res.status(msg.startsWith('Forbidden') ? 403 : 404).json({ error: msg });
  }
});

// Vite / Static Frontend Setup
async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(APP_ROOT, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StoryFrame AI server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start StoryFrame AI server:', err);
  process.exit(1);
});
