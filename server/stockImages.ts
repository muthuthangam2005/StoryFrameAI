import crypto from 'crypto';
import { redactApiSecrets } from './keyVault.ts';

export type StockProviderId = 'pixabay' | 'unsplash';
export type StockImageTypeFilter = 'all' | 'photo' | 'illustration' | 'vector';
export type StockOrientationFilter = 'all' | 'landscape' | 'portrait' | 'square';

export const PIXABAY_CATEGORIES = [
  'backgrounds',
  'fashion',
  'nature',
  'science',
  'education',
  'feelings',
  'health',
  'people',
  'religion',
  'places',
  'animals',
  'industry',
  'computer',
  'food',
  'sports',
  'transportation',
  'travel',
  'buildings',
  'business',
  'music',
] as const;

export const PIXABAY_COLORS = [
  'grayscale',
  'transparent',
  'red',
  'orange',
  'yellow',
  'green',
  'turquoise',
  'blue',
  'lilac',
  'pink',
  'white',
  'gray',
  'black',
  'brown',
] as const;

export type PixabayCategory = (typeof PIXABAY_CATEGORIES)[number];
export type PixabayColor = (typeof PIXABAY_COLORS)[number];

export interface StockImageItem {
  id: string;
  externalId: string;
  provider: StockProviderId;
  type: 'photo' | 'illustration' | 'vector';
  title: string;
  alt: string;
  tags: string[];
  thumbnailUrl: string;
  previewUrl: string;
  fullUrl: string;
  width: number;
  height: number;
  orientation: 'landscape' | 'portrait' | 'square';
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

export type StockProviderConnectionState =
  | 'unconfigured'
  | 'configured'
  | 'connected'
  | 'invalid_key'
  | 'rate_limited'
  | 'error';

export type UnsplashTier = 'demo' | 'production';

export interface StockProviderUsageMetrics {
  provider: StockProviderId;
  totalSearches: number;
  upstreamRequests: number;
  cacheHits: number;
  rateLimitHits: number;
  errors: number;
  downloadTracks: number;
  windowUsed: number;
  windowLimit: number;
  windowLabel: string;
  liveRemaining: number | null;
  liveLimit: number | null;
  cacheEntries: number;
  lastRequestAt: string | null;
}

export interface StockProviderPublicStatus {
  provider: StockProviderId;
  label: string;
  configured: boolean;
  source: 'admin' | 'env' | 'none';
  last4: string | null;
  status: StockProviderConnectionState;
  message: string | null;
  testedAt: string | null;
  updatedAt: string | null;
  rateLimitNote: string;
  tier?: UnsplashTier;
  usage: StockProviderUsageMetrics;
}

export interface StockProviderSearchStatus {
  provider: StockProviderId;
  state: 'ok' | 'unconfigured' | 'skipped' | 'rate_limited' | 'invalid_key' | 'error';
  totalHits: number;
  cached: boolean;
  message?: string;
}

export interface StockSearchParams {
  query: string;
  provider?: 'all' | StockProviderId;
  imageType?: StockImageTypeFilter;
  orientation?: StockOrientationFilter;
  category?: string;
  colors?: string;
  page?: number;
  perPage?: number;
}

export interface StockSearchResponse {
  query: string;
  page: number;
  perPage: number;
  results: StockImageItem[];
  hasMore: boolean;
  totalEstimated: number;
  providers: Record<StockProviderId, StockProviderSearchStatus>;
  notices: string[];
}

interface EncryptedSecret {
  iv: string;
  authTag: string;
  ciphertext: string;
}

interface AdminStockKeyEntry {
  provider: StockProviderId;
  secret: EncryptedSecret;
  last4: string;
  status: StockProviderConnectionState;
  message: string | null;
  testedAt: string | null;
  updatedAt: string;
}

interface CacheEntry {
  expiresAt: number;
  cachedAtIso: string;
  items: StockImageItem[];
  totalHits: number;
}

const PIXABAY_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours per Pixabay API caching guidance
const PIXABAY_MAX_CACHE_ENTRIES = 300;
const PIXABAY_RATE_WINDOW_MS = 60 * 1000;
const PIXABAY_RATE_LIMIT = 100; // 100 requests per 60 seconds
const UNSPLASH_RATE_WINDOW_MS = 60 * 60 * 1000;
const UNSPLASH_DEMO_RATE_LIMIT = 50; // 50 requests per hour (demo tier)
const UNSPLASH_PROD_RATE_LIMIT = 5000; // 5,000 requests per hour (production tier)
const UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_PROXY_IMAGE_BYTES = 10 * 1024 * 1024;
const UNSPLASH_UTM = 'utm_source=storyframe_ai&utm_medium=referral';

const UNSPLASH_ALLOWED_API_HOSTS = new Set(['api.unsplash.com']);
const ALLOWED_IMAGE_PROXY_HOSTS = new Set([
  'images.unsplash.com',
  'pixabay.com',
  'cdn.pixabay.com',
  'i.pixabay.com',
]);

// Encrypt admin-saved keys with AES-256-GCM using VAULT_ENCRYPTION_KEY or an ephemeral CSPRNG key
const MASTER_KEY: Buffer = (() => {
  const envKey = process.env.VAULT_ENCRYPTION_KEY?.trim();
  if (envKey) {
    return crypto.createHash('sha256').update(envKey).digest();
  }
  return crypto.randomBytes(32);
})();

const adminKeyStore = new Map<StockProviderId, AdminStockKeyEntry>();
const envKeyStatusMap = new Map<
  StockProviderId,
  { status: StockProviderConnectionState; message: string | null; testedAt: string | null }
>();
const pixabayCache = new Map<string, CacheEntry>();
const pixabayCallTimestamps: number[] = [];
const unsplashCallTimestamps: number[] = [];
let unsplashTier: UnsplashTier =
  process.env.UNSPLASH_TIER?.toLowerCase() === 'production' ? 'production' : 'demo';

interface InternalUsageCounters {
  totalSearches: number;
  upstreamRequests: number;
  cacheHits: number;
  rateLimitHits: number;
  errors: number;
  downloadTracks: number;
  liveRemaining: number | null;
  liveLimit: number | null;
  lastRequestAt: string | null;
}

const makeBlankCounters = (): InternalUsageCounters => ({
  totalSearches: 0,
  upstreamRequests: 0,
  cacheHits: 0,
  rateLimitHits: 0,
  errors: 0,
  downloadTracks: 0,
  liveRemaining: null,
  liveLimit: null,
  lastRequestAt: null,
});

const providerCounters: Record<StockProviderId, InternalUsageCounters> = {
  pixabay: makeBlankCounters(),
  unsplash: makeBlankCounters(),
};

function getUnsplashRateLimit(): number {
  return unsplashTier === 'production' ? UNSPLASH_PROD_RATE_LIMIT : UNSPLASH_DEMO_RATE_LIMIT;
}

export function getUnsplashTier(): UnsplashTier {
  return unsplashTier;
}

export function setUnsplashTier(tier: UnsplashTier): StockProviderPublicStatus {
  unsplashTier = tier === 'production' ? 'production' : 'demo';
  return getStockProviderPublicStatus('unsplash');
}

function pruneWindow(timestamps: number[], windowMs: number): number {
  const now = Date.now();
  while (timestamps.length > 0 && now - timestamps[0] >= windowMs) {
    timestamps.shift();
  }
  return timestamps.length;
}

export function getStockProviderUsage(provider: StockProviderId): StockProviderUsageMetrics {
  const c = providerCounters[provider];
  if (provider === 'pixabay') {
    const windowUsed = pruneWindow(pixabayCallTimestamps, PIXABAY_RATE_WINDOW_MS);
    return {
      provider: 'pixabay',
      ...c,
      windowUsed,
      windowLimit: PIXABAY_RATE_LIMIT,
      windowLabel: 'per 60 seconds',
      cacheEntries: pixabayCache.size,
    };
  }
  const windowUsed = pruneWindow(unsplashCallTimestamps, UNSPLASH_RATE_WINDOW_MS);
  return {
    provider: 'unsplash',
    ...c,
    windowUsed,
    windowLimit: getUnsplashRateLimit(),
    windowLabel: `per hour (${unsplashTier})`,
    cacheEntries: 0,
  };
}

function encryptSecret(plaintext: string): EncryptedSecret {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MASTER_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

function decryptSecret(secret: EncryptedSecret): string {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    MASTER_KEY,
    Buffer.from(secret.iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(secret.authTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(secret.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function validateHeaderSafeKey(raw: string): string {
  const clean = raw.trim();
  if (clean.length < 8 || clean.length > 260 || /[\r\n\0\s]/.test(clean)) {
    throw new Error('API key must be 8–260 characters with no spaces or newlines.');
  }
  return clean;
}

export function sanitizeSecretOutput(message: string, extraSecret?: string | null): string {
  let out = redactApiSecrets(message);
  if (extraSecret && extraSecret.length >= 6) {
    out = out.split(extraSecret).join('[REDACTED]');
  }
  const activePixabay = getActiveKey('pixabay')?.key;
  const activeUnsplash = getActiveKey('unsplash')?.key;
  if (activePixabay && activePixabay.length >= 6) {
    out = out.split(activePixabay).join('[REDACTED]');
  }
  if (activeUnsplash && activeUnsplash.length >= 6) {
    out = out.split(activeUnsplash).join('[REDACTED]');
  }
  return out;
}

export function isSafeHttpsUrl(raw: string | undefined | null, allowedHosts?: Set<string>): boolean {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local')) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return false;
    if (allowedHosts && !allowedHosts.has(host)) return false;
    return true;
  } catch {
    return false;
  }
}

export function appendUnsplashUtm(rawUrl: string): string {
  if (!isSafeHttpsUrl(rawUrl)) return `https://unsplash.com/?${UNSPLASH_UTM}`;
  try {
    const u = new URL(rawUrl);
    u.searchParams.set('utm_source', 'storyframe_ai');
    u.searchParams.set('utm_medium', 'referral');
    return u.toString();
  } catch {
    return `https://unsplash.com/?${UNSPLASH_UTM}`;
  }
}

function getEnvKey(provider: StockProviderId): string | null {
  const val =
    provider === 'pixabay'
      ? process.env.PIXABAY_API_KEY?.trim()
      : process.env.UNSPLASH_ACCESS_KEY?.trim();
  return val && val.length >= 8 ? val : null;
}

function getActiveKey(provider: StockProviderId): { key: string; source: 'admin' | 'env' } | null {
  const entry = adminKeyStore.get(provider);
  if (entry) {
    return { key: decryptSecret(entry.secret), source: 'admin' };
  }
  const envKey = getEnvKey(provider);
  if (envKey) {
    return { key: envKey, source: 'env' };
  }
  return null;
}

export function saveAdminStockKey(provider: StockProviderId, rawKey: string): StockProviderPublicStatus {
  const clean = validateHeaderSafeKey(rawKey);
  const now = new Date().toISOString();
  adminKeyStore.set(provider, {
    provider,
    secret: encryptSecret(clean),
    last4: clean.slice(-4),
    status: 'configured',
    message: 'Key saved securely on the server. Click Test Connection to verify.',
    testedAt: null,
    updatedAt: now,
  });
  return getStockProviderPublicStatus(provider);
}

export function deleteAdminStockKey(provider: StockProviderId): StockProviderPublicStatus {
  adminKeyStore.delete(provider);
  return getStockProviderPublicStatus(provider);
}

function updateStoredProviderStatus(
  provider: StockProviderId,
  status: StockProviderConnectionState,
  message: string,
): void {
  const now = new Date().toISOString();
  const entry = adminKeyStore.get(provider);
  if (entry) {
    entry.status = status;
    entry.message = sanitizeSecretOutput(message);
    entry.testedAt = now;
    return;
  }
  envKeyStatusMap.set(provider, {
    status,
    message: sanitizeSecretOutput(message),
    testedAt: now,
  });
}

export function getStockProviderPublicStatus(provider: StockProviderId): StockProviderPublicStatus {
  const label = provider === 'pixabay' ? 'Pixabay' : 'Unsplash';
  const rateLimitNote =
    provider === 'pixabay'
      ? '100 requests / 60s · 24h response cache'
      : unsplashTier === 'production'
        ? '5,000 requests / hour (production) · hotlink + attribution required'
        : '50 requests / hour (demo limit) · hotlink + attribution required';
  const usage = getStockProviderUsage(provider);
  const tierField = provider === 'unsplash' ? { tier: unsplashTier } : {};
  const entry = adminKeyStore.get(provider);
  if (entry) {
    return {
      provider,
      label,
      configured: true,
      source: 'admin',
      last4: entry.last4,
      status: entry.status,
      message: entry.message,
      testedAt: entry.testedAt,
      updatedAt: entry.updatedAt,
      rateLimitNote,
      ...tierField,
      usage,
    };
  }
  const envKey = getEnvKey(provider);
  if (envKey) {
    const meta = envKeyStatusMap.get(provider);
    return {
      provider,
      label,
      configured: true,
      source: 'env',
      last4: envKey.slice(-4),
      status: meta?.status ?? 'configured',
      message: meta?.message ?? 'Loaded from server environment variable.',
      testedAt: meta?.testedAt ?? null,
      updatedAt: null,
      rateLimitNote,
      ...tierField,
      usage,
    };
  }
  return {
    provider,
    label,
    configured: false,
    source: 'none',
    last4: null,
    status: 'unconfigured',
    message: 'Not configured yet.',
    testedAt: null,
    updatedAt: null,
    rateLimitNote,
    ...tierField,
    usage,
  };
}

export function getAllStockProviderStatuses(): StockProviderPublicStatus[] {
  return [getStockProviderPublicStatus('pixabay'), getStockProviderPublicStatus('unsplash')];
}

export function getEnabledStockProvidersSummary(): Record<StockProviderId, boolean> {
  return {
    pixabay: Boolean(getActiveKey('pixabay')),
    unsplash: Boolean(getActiveKey('unsplash')),
  };
}

// Utility strictly for clearing caches/state in tests
export function __resetStockImageStateForTests(): void {
  adminKeyStore.clear();
  envKeyStatusMap.clear();
  pixabayCache.clear();
  pixabayCallTimestamps.length = 0;
  unsplashCallTimestamps.length = 0;
  unsplashTier = 'demo';
  providerCounters.pixabay = makeBlankCounters();
  providerCounters.unsplash = makeBlankCounters();
}

function consumeSlidingWindow(timestamps: number[], limit: number, windowMs: number): boolean {
  const now = Date.now();
  while (timestamps.length > 0 && now - timestamps[0] >= windowMs) {
    timestamps.shift();
  }
  if (timestamps.length >= limit) {
    return false;
  }
  timestamps.push(now);
  return true;
}

function computeOrientation(width: number, height: number): 'landscape' | 'portrait' | 'square' {
  if (!width || !height) return 'landscape';
  const ratio = width / height;
  if (ratio >= 0.85 && ratio <= 1.18) return 'square';
  return ratio > 1 ? 'landscape' : 'portrait';
}

function setPixabayCache(cacheKey: string, items: StockImageItem[], totalHits: number): CacheEntry {
  if (pixabayCache.size >= PIXABAY_MAX_CACHE_ENTRIES) {
    const oldestKey = pixabayCache.keys().next().value;
    if (oldestKey) pixabayCache.delete(oldestKey);
  }
  const now = Date.now();
  const entry: CacheEntry = {
    expiresAt: now + PIXABAY_CACHE_TTL_MS,
    cachedAtIso: new Date(now).toISOString(),
    items,
    totalHits,
  };
  pixabayCache.set(cacheKey, entry);
  return entry;
}

function getPixabayCache(cacheKey: string): CacheEntry | null {
  const entry = pixabayCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    pixabayCache.delete(cacheKey);
    return null;
  }
  return entry;
}

function mapPixabayHit(hit: Record<string, unknown>, cachedAtIso: string): StockImageItem | null {
  const id = String(hit.id ?? '');
  const webformatURL = typeof hit.webformatURL === 'string' ? hit.webformatURL : '';
  const previewURL = typeof hit.previewURL === 'string' ? hit.previewURL : '';
  const largeImageURL = typeof hit.largeImageURL === 'string' ? hit.largeImageURL : '';
  const pageURL = typeof hit.pageURL === 'string' ? hit.pageURL : 'https://pixabay.com/';

  const thumbnailUrl = isSafeHttpsUrl(webformatURL)
    ? webformatURL
    : isSafeHttpsUrl(previewURL)
      ? previewURL
      : '';
  const fullUrl = isSafeHttpsUrl(largeImageURL) ? largeImageURL : thumbnailUrl;
  if (!id || !thumbnailUrl || !fullUrl) return null;

  const width = Number(hit.imageWidth || hit.webformatWidth || 0) || 1280;
  const height = Number(hit.imageHeight || hit.webformatHeight || 720) || 720;
  const rawType = String(hit.type || 'photo').toLowerCase();
  const type: 'photo' | 'illustration' | 'vector' =
    rawType === 'illustration' ? 'illustration' : rawType === 'vector' ? 'vector' : 'photo';
  const tagsRaw = typeof hit.tags === 'string' ? hit.tags : '';
  const tags = tagsRaw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 8);
  const title = tags.length ? tags.slice(0, 4).join(', ') : `Pixabay ${type}`;
  const user = typeof hit.user === 'string' && hit.user.trim() ? hit.user.trim() : 'Pixabay Contributor';
  const userId = String(hit.user_id ?? '');
  const photographerUrl =
    userId && /^\d+$/.test(userId)
      ? `https://pixabay.com/users/${encodeURIComponent(user)}-${userId}/`
      : 'https://pixabay.com/';
  const expiresAt = new Date(new Date(cachedAtIso).getTime() + PIXABAY_CACHE_TTL_MS).toISOString();

  return {
    id: `pixabay:${id}`,
    externalId: id,
    provider: 'pixabay',
    type,
    title,
    alt: title,
    tags,
    thumbnailUrl,
    previewUrl: fullUrl,
    fullUrl,
    width,
    height,
    orientation: computeOrientation(width, height),
    photographer: user,
    photographerUrl: isSafeHttpsUrl(photographerUrl) ? photographerUrl : 'https://pixabay.com/',
    pageUrl: isSafeHttpsUrl(pageURL) ? pageURL : 'https://pixabay.com/',
    sourceName: 'Pixabay',
    sourceUrl: 'https://pixabay.com/',
    licenseNote: 'Pixabay Content License (free for commercial & non-commercial use)',
    cachedAt: cachedAtIso,
    expiresAt,
  };
}

function mapUnsplashPhoto(photo: Record<string, unknown>, fetchedAtIso: string): StockImageItem | null {
  const id = String(photo.id ?? '');
  const urls = (photo.urls as Record<string, unknown> | undefined) || {};
  const links = (photo.links as Record<string, unknown> | undefined) || {};
  const user = (photo.user as Record<string, unknown> | undefined) || {};
  const userLinks = (user.links as Record<string, unknown> | undefined) || {};

  const small = typeof urls.small === 'string' ? urls.small : '';
  const regular = typeof urls.regular === 'string' ? urls.regular : '';
  const full = typeof urls.full === 'string' ? urls.full : regular;
  const thumb = typeof urls.thumb === 'string' ? urls.thumb : '';

  const thumbnailUrl = isSafeHttpsUrl(small) ? small : isSafeHttpsUrl(thumb) ? thumb : '';
  const previewUrl = isSafeHttpsUrl(regular) ? regular : thumbnailUrl;
  const fullUrl = isSafeHttpsUrl(full) ? full : previewUrl;
  if (!id || !thumbnailUrl || !previewUrl) return null;

  const width = Number(photo.width || 0) || 1280;
  const height = Number(photo.height || 0) || 720;
  const desc =
    (typeof photo.alt_description === 'string' && photo.alt_description.trim()) ||
    (typeof photo.description === 'string' && photo.description.trim()) ||
    'Unsplash photograph';
  const photographer =
    typeof user.name === 'string' && user.name.trim()
      ? user.name.trim()
      : typeof user.username === 'string' && user.username.trim()
        ? user.username.trim()
        : 'Unsplash Photographer';
  const rawProfileUrl = typeof userLinks.html === 'string' ? userLinks.html : 'https://unsplash.com/';
  const rawPageUrl = typeof links.html === 'string' ? links.html : 'https://unsplash.com/';
  const rawDownloadLocation =
    typeof links.download_location === 'string' ? links.download_location : '';

  return {
    id: `unsplash:${id}`,
    externalId: id,
    provider: 'unsplash',
    type: 'photo',
    title: desc.slice(0, 80),
    alt: desc.slice(0, 180),
    tags: [],
    thumbnailUrl,
    previewUrl,
    fullUrl,
    width,
    height,
    orientation: computeOrientation(width, height),
    photographer,
    photographerUrl: appendUnsplashUtm(rawProfileUrl),
    pageUrl: appendUnsplashUtm(rawPageUrl),
    sourceName: 'Unsplash',
    sourceUrl: appendUnsplashUtm('https://unsplash.com/'),
    licenseNote: `Photo by ${photographer} on Unsplash`,
    downloadLocation: isSafeHttpsUrl(rawDownloadLocation, UNSPLASH_ALLOWED_API_HOSTS)
      ? rawDownloadLocation
      : undefined,
    cachedAt: fetchedAtIso,
  };
}

async function searchPixabay(
  params: StockSearchParams,
  fetchImpl: typeof fetch,
): Promise<{ items: StockImageItem[]; status: StockProviderSearchStatus }> {
  const active = getActiveKey('pixabay');
  if (!active) {
    return {
      items: [],
      status: {
        provider: 'pixabay',
        state: 'unconfigured',
        totalHits: 0,
        cached: false,
        message: 'Pixabay API key is not configured by an administrator.',
      },
    };
  }

  const page = Math.max(1, Math.floor(params.page || 1));
  const perPage = Math.max(3, Math.min(40, Math.floor(params.perPage || 18)));
  // Pixabay API allows accessing at most ~500 results via page * per_page
  if ((page - 1) * perPage >= 500) {
    return {
      items: [],
      status: {
        provider: 'pixabay',
        state: 'ok',
        totalHits: 500,
        cached: false,
        message: 'Reached Pixabay maximum pagination window.',
      },
    };
  }

  const imageType = params.imageType || 'all';
  const orientationParam =
    params.orientation === 'landscape'
      ? 'horizontal'
      : params.orientation === 'portrait'
        ? 'vertical'
        : 'all';
  const category =
    params.category && (PIXABAY_CATEGORIES as readonly string[]).includes(params.category)
      ? params.category
      : '';
  const colors =
    params.colors && (PIXABAY_COLORS as readonly string[]).includes(params.colors)
      ? params.colors
      : '';

  const cacheKey = JSON.stringify({
    q: params.query.trim().toLowerCase(),
    imageType,
    orientation: params.orientation || 'all',
    category,
    colors,
    page,
    perPage,
  });

  const cached = getPixabayCache(cacheKey);
  providerCounters.pixabay.totalSearches += 1;
  providerCounters.pixabay.lastRequestAt = new Date().toISOString();
  if (cached) {
    providerCounters.pixabay.cacheHits += 1;
    return {
      items: cached.items,
      status: {
        provider: 'pixabay',
        state: 'ok',
        totalHits: cached.totalHits,
        cached: true,
      },
    };
  }

  if (!consumeSlidingWindow(pixabayCallTimestamps, PIXABAY_RATE_LIMIT, PIXABAY_RATE_WINDOW_MS)) {
    providerCounters.pixabay.rateLimitHits += 1;
    return {
      items: [],
      status: {
        provider: 'pixabay',
        state: 'rate_limited',
        totalHits: 0,
        cached: false,
        message: 'Pixabay limit reached (100 requests per 60 seconds). Please retry shortly.',
      },
    };
  }

  const url = new URL('https://pixabay.com/api/');
  url.searchParams.set('key', active.key);
  url.searchParams.set('q', params.query.trim());
  url.searchParams.set('image_type', imageType);
  url.searchParams.set('orientation', orientationParam);
  url.searchParams.set('safesearch', 'true');
  url.searchParams.set('page', String(page));
  url.searchParams.set('per_page', String(perPage));
  if (category) url.searchParams.set('category', category);
  if (colors) url.searchParams.set('colors', colors);

  try {
    providerCounters.pixabay.upstreamRequests += 1;
    const resp = await fetchImpl(url.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    const pixLimit = Number(resp.headers?.get?.('x-ratelimit-limit'));
    const pixRemaining = Number(resp.headers?.get?.('x-ratelimit-remaining'));
    if (Number.isFinite(pixLimit) && pixLimit > 0) providerCounters.pixabay.liveLimit = pixLimit;
    if (Number.isFinite(pixRemaining) && pixRemaining >= 0) {
      providerCounters.pixabay.liveRemaining = pixRemaining;
    }

    if (resp.status === 429) {
      providerCounters.pixabay.rateLimitHits += 1;
      updateStoredProviderStatus('pixabay', 'rate_limited', 'Pixabay rate limit exceeded (429).');
      return {
        items: [],
        status: {
          provider: 'pixabay',
          state: 'rate_limited',
          totalHits: 0,
          cached: false,
          message: 'Pixabay rate limit reached (100 req/60s). Try again in a minute.',
        },
      };
    }

    if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
      providerCounters.pixabay.errors += 1;
      const bodyText = await resp.text().catch(() => '');
      const invalidKey = /invalid|api key|forbidden|unauthorized/i.test(bodyText) || resp.status !== 400;
      if (invalidKey) {
        updateStoredProviderStatus('pixabay', 'invalid_key', 'Pixabay rejected the configured API key.');
        return {
          items: [],
          status: {
            provider: 'pixabay',
            state: 'invalid_key',
            totalHits: 0,
            cached: false,
            message: 'Pixabay API key is invalid or unauthorized.',
          },
        };
      }
      return {
        items: [],
        status: {
          provider: 'pixabay',
          state: 'error',
          totalHits: 0,
          cached: false,
          message: sanitizeSecretOutput(`Pixabay rejected search request (${resp.status}).`, active.key),
        },
      };
    }

    if (!resp.ok) {
      providerCounters.pixabay.errors += 1;
      return {
        items: [],
        status: {
          provider: 'pixabay',
          state: 'error',
          totalHits: 0,
          cached: false,
          message: sanitizeSecretOutput(`Pixabay returned HTTP ${resp.status}.`, active.key),
        },
      };
    }

    const data = (await resp.json()) as {
      totalHits?: number;
      hits?: Array<Record<string, unknown>>;
    };
    const nowIso = new Date().toISOString();
    let mapped = (Array.isArray(data.hits) ? data.hits : [])
      .map((h) => mapPixabayHit(h, nowIso))
      .filter((x): x is StockImageItem => Boolean(x));

    if (params.orientation === 'square') {
      mapped = mapped.filter((item) => {
        const ratio = item.width / Math.max(1, item.height);
        return ratio >= 0.78 && ratio <= 1.28;
      });
    }

    const totalHits = Math.min(500, Number(data.totalHits || mapped.length) || 0);
    setPixabayCache(cacheKey, mapped, totalHits);
    updateStoredProviderStatus('pixabay', 'connected', 'Connected to Pixabay API.');
    return {
      items: mapped,
      status: {
        provider: 'pixabay',
        state: 'ok',
        totalHits,
        cached: false,
      },
    };
  } catch (err) {
    providerCounters.pixabay.errors += 1;
    return {
      items: [],
      status: {
        provider: 'pixabay',
        state: 'error',
        totalHits: 0,
        cached: false,
        message: sanitizeSecretOutput(
          err instanceof Error ? `Pixabay request failed: ${err.message}` : 'Pixabay request failed.',
          active.key,
        ),
      },
    };
  }
}

async function searchUnsplash(
  params: StockSearchParams,
  fetchImpl: typeof fetch,
): Promise<{ items: StockImageItem[]; status: StockProviderSearchStatus }> {
  const imageType = params.imageType || 'all';
  if (imageType === 'illustration' || imageType === 'vector') {
    return {
      items: [],
      status: {
        provider: 'unsplash',
        state: 'skipped',
        totalHits: 0,
        cached: false,
        message: 'Unsplash provides photography only and was skipped for illustrations/vectors.',
      },
    };
  }

  const active = getActiveKey('unsplash');
  if (!active) {
    return {
      items: [],
      status: {
        provider: 'unsplash',
        state: 'unconfigured',
        totalHits: 0,
        cached: false,
        message: 'Unsplash Access Key is not configured by an administrator.',
      },
    };
  }

  providerCounters.unsplash.totalSearches += 1;
  providerCounters.unsplash.lastRequestAt = new Date().toISOString();

  const limit = getUnsplashRateLimit();
  if (!consumeSlidingWindow(unsplashCallTimestamps, limit, UNSPLASH_RATE_WINDOW_MS)) {
    providerCounters.unsplash.rateLimitHits += 1;
    return {
      items: [],
      status: {
        provider: 'unsplash',
        state: 'rate_limited',
        totalHits: 0,
        cached: false,
        message: `Unsplash ${unsplashTier} limit reached (${limit.toLocaleString()} requests per hour). Please wait before searching again.`,
      },
    };
  }

  const page = Math.max(1, Math.floor(params.page || 1));
  const perPage = Math.max(1, Math.min(30, Math.floor(params.perPage || 18)));
  const url = new URL('https://api.unsplash.com/search/photos');
  url.searchParams.set('query', params.query.trim());
  url.searchParams.set('page', String(page));
  url.searchParams.set('per_page', String(perPage));
  url.searchParams.set('content_filter', 'high');
  if (params.orientation === 'landscape') url.searchParams.set('orientation', 'landscape');
  if (params.orientation === 'portrait') url.searchParams.set('orientation', 'portrait');
  if (params.orientation === 'square') url.searchParams.set('orientation', 'squarish');

  try {
    providerCounters.unsplash.upstreamRequests += 1;
    const resp = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Client-ID ${active.key}`,
        'Accept-Version': 'v1',
      },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    const limitHeader = resp.headers?.get?.('x-ratelimit-limit');
    const remainingHeader = resp.headers?.get?.('x-ratelimit-remaining');
    if (limitHeader !== null && limitHeader !== undefined) {
      const parsedLim = Number(limitHeader);
      if (Number.isFinite(parsedLim) && parsedLim > 0) {
        providerCounters.unsplash.liveLimit = parsedLim;
      }
    }
    if (remainingHeader !== null && remainingHeader !== undefined) {
      const parsedRem = Number(remainingHeader);
      if (Number.isFinite(parsedRem) && parsedRem >= 0) {
        providerCounters.unsplash.liveRemaining = parsedRem;
      }
    }

    if (resp.status === 429 || (resp.status === 403 && remainingHeader === '0')) {
      providerCounters.unsplash.rateLimitHits += 1;
      updateStoredProviderStatus('unsplash', 'rate_limited', 'Unsplash hourly rate limit reached.');
      return {
        items: [],
        status: {
          provider: 'unsplash',
          state: 'rate_limited',
          totalHits: 0,
          cached: false,
          message: `Unsplash hourly rate limit reached (${limit.toLocaleString()} req/hr ${unsplashTier}). Try again later.`,
        },
      };
    }

    if (resp.status === 401 || resp.status === 403) {
      providerCounters.unsplash.errors += 1;
      updateStoredProviderStatus('unsplash', 'invalid_key', 'Unsplash rejected the Access Key.');
      return {
        items: [],
        status: {
          provider: 'unsplash',
          state: 'invalid_key',
          totalHits: 0,
          cached: false,
          message: 'Unsplash Access Key is invalid or unauthorized.',
        },
      };
    }

    if (!resp.ok) {
      providerCounters.unsplash.errors += 1;
      return {
        items: [],
        status: {
          provider: 'unsplash',
          state: 'error',
          totalHits: 0,
          cached: false,
          message: sanitizeSecretOutput(`Unsplash returned HTTP ${resp.status}.`, active.key),
        },
      };
    }

    const data = (await resp.json()) as {
      total?: number;
      results?: Array<Record<string, unknown>>;
    };
    const nowIso = new Date().toISOString();
    const mapped = (Array.isArray(data.results) ? data.results : [])
      .map((p) => mapUnsplashPhoto(p, nowIso))
      .filter((x): x is StockImageItem => Boolean(x));

    const totalHits = Number(data.total || mapped.length) || 0;
    updateStoredProviderStatus('unsplash', 'connected', 'Connected to Unsplash API.');
    return {
      items: mapped,
      status: {
        provider: 'unsplash',
        state: 'ok',
        totalHits,
        cached: false,
      },
    };
  } catch (err) {
    providerCounters.unsplash.errors += 1;
    return {
      items: [],
      status: {
        provider: 'unsplash',
        state: 'error',
        totalHits: 0,
        cached: false,
        message: sanitizeSecretOutput(
          err instanceof Error ? `Unsplash request failed: ${err.message}` : 'Unsplash request failed.',
          active.key,
        ),
      },
    };
  }
}

export async function searchStockImages(
  params: StockSearchParams,
  fetchImpl: typeof fetch = fetch,
): Promise<StockSearchResponse> {
  const query = params.query.trim();
  const providerChoice = params.provider || 'all';
  const page = Math.max(1, Math.floor(params.page || 1));
  const perPage = Math.max(3, Math.min(30, Math.floor(params.perPage || 18)));

  const statuses: Record<StockProviderId, StockProviderSearchStatus> = {
    pixabay: {
      provider: 'pixabay',
      state: 'skipped',
      totalHits: 0,
      cached: false,
    },
    unsplash: {
      provider: 'unsplash',
      state: 'skipped',
      totalHits: 0,
      cached: false,
    },
  };

  const tasks: Array<Promise<{ items: StockImageItem[]; status: StockProviderSearchStatus }>> = [];
  if (providerChoice === 'all' || providerChoice === 'pixabay') {
    tasks.push(searchPixabay({ ...params, query, page, perPage }, fetchImpl));
  }
  if (providerChoice === 'all' || providerChoice === 'unsplash') {
    tasks.push(searchUnsplash({ ...params, query, page, perPage }, fetchImpl));
  }

  const settled = await Promise.all(tasks);
  const buckets: StockImageItem[][] = [];

  for (const res of settled) {
    statuses[res.status.provider] = res.status;
    if (res.items.length) buckets.push(res.items);
  }

  // Interleave providers fairly and deduplicate by id and normalized pageUrl
  const merged: StockImageItem[] = [];
  const seen = new Set<string>();
  const maxLen = buckets.reduce((acc, b) => Math.max(acc, b.length), 0);
  for (let i = 0; i < maxLen; i += 1) {
    for (const bucket of buckets) {
      const item = bucket[i];
      if (!item) continue;
      const dedupKey = item.pageUrl.split('?')[0].toLowerCase();
      if (seen.has(item.id) || seen.has(dedupKey)) continue;
      seen.add(item.id);
      seen.add(dedupKey);
      merged.push(item);
    }
  }

  const notices: string[] = [];
  for (const p of ['pixabay', 'unsplash'] as StockProviderId[]) {
    const st = statuses[p];
    if (st.state !== 'ok' && st.state !== 'skipped' && st.message) {
      notices.push(st.message);
    } else if (st.state === 'skipped' && st.message) {
      notices.push(st.message);
    }
  }

  const totalEstimated = statuses.pixabay.totalHits + statuses.unsplash.totalHits;
  const hasMore =
    (statuses.pixabay.state === 'ok' && statuses.pixabay.totalHits > page * perPage) ||
    (statuses.unsplash.state === 'ok' && statuses.unsplash.totalHits > page * perPage);

  return {
    query,
    page,
    perPage,
    results: merged,
    hasMore,
    totalEstimated,
    providers: statuses,
    notices,
  };
}

export async function testStockProviderConnection(
  provider: StockProviderId,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: StockProviderPublicStatus; message: string }> {
  const active = getActiveKey(provider);
  if (!active) {
    return {
      ok: false,
      status: getStockProviderPublicStatus(provider),
      message: `No ${provider === 'pixabay' ? 'Pixabay' : 'Unsplash'} key is configured.`,
    };
  }

  const res =
    provider === 'pixabay'
      ? await searchPixabay({ query: 'mountain landscape', page: 1, perPage: 3 }, fetchImpl)
      : await searchUnsplash({ query: 'mountain landscape', page: 1, perPage: 1 }, fetchImpl);

  const ok = res.status.state === 'ok';
  const message = ok
    ? `${provider === 'pixabay' ? 'Pixabay' : 'Unsplash'} connection verified (${res.status.totalHits.toLocaleString()} matches available).`
    : res.status.message || 'Connection test failed.';
  return {
    ok,
    status: getStockProviderPublicStatus(provider),
    message: sanitizeSecretOutput(message, active.key),
  };
}

/**
 * Triggers Unsplash's required download_location endpoint via the backend proxy
 * so the Unsplash Access Key stays server-side and SSRF targets are strictly blocked.
 */
export async function trackUnsplashDownload(
  downloadLocation: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  if (!isSafeHttpsUrl(downloadLocation, UNSPLASH_ALLOWED_API_HOSTS)) {
    throw new Error('Invalid Unsplash download tracking URL.');
  }
  const parsed = new URL(downloadLocation);
  if (!/^\/photos\/[a-zA-Z0-9_-]+\/download\/?$/.test(parsed.pathname)) {
    throw new Error('Download tracking path is not permitted.');
  }

  const active = getActiveKey('unsplash');
  if (!active) {
    return { ok: false, message: 'Unsplash Access Key is not configured.' };
  }

  try {
    const resp = await fetchImpl(parsed.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Client-ID ${active.key}`,
        'Accept-Version': 'v1',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (resp.ok || (resp.status >= 300 && resp.status < 400)) {
      providerCounters.unsplash.downloadTracks += 1;
      return { ok: true, message: 'Unsplash download tracked.' };
    }
    return { ok: false, message: `Unsplash tracking returned HTTP ${resp.status}.` };
  } catch (err) {
    return {
      ok: false,
      message: sanitizeSecretOutput(
        err instanceof Error ? err.message : 'Could not track Unsplash download.',
        active.key,
      ),
    };
  }
}

/**
 * Safely fetches an approved Pixabay or Unsplash image on the server so the
 * browser crop/adjust canvas can edit it without CORS taint errors.
 */
export async function fetchStockImageAsDataUrl(
  imageUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ dataUrl: string; mimeType: string }> {
  if (!isSafeHttpsUrl(imageUrl, ALLOWED_IMAGE_PROXY_HOSTS)) {
    throw new Error('Image host is not permitted for server-side download.');
  }

  let currentUrl = imageUrl;
  let resp: Response | null = null;
  for (let hop = 0; hop < 3; hop += 1) {
    resp = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) throw new Error('Redirect missing location header.');
      const nextUrl = new URL(loc, currentUrl).toString();
      if (!isSafeHttpsUrl(nextUrl, ALLOWED_IMAGE_PROXY_HOSTS)) {
        throw new Error('Blocked redirect to non-approved image host.');
      }
      currentUrl = nextUrl;
      continue;
    }
    break;
  }

  if (!resp || !resp.ok) {
    throw new Error(`Could not fetch stock image (${resp?.status ?? 'network error'}).`);
  }

  const contentType = (resp.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) {
    throw new Error(`Unsupported image format: ${contentType}`);
  }

  const arrayBuf = await resp.arrayBuffer();
  if (arrayBuf.byteLength > MAX_PROXY_IMAGE_BYTES) {
    throw new Error('Stock image exceeds the 10 MB size limit.');
  }
  const base64 = Buffer.from(arrayBuf).toString('base64');
  return {
    dataUrl: `data:${contentType};base64,${base64}`,
    mimeType: contentType,
  };
}
