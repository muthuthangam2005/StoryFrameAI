import { apiRequest } from './apiClient';
import type { SceneItem, StockImageAttribution } from '../types/storyframe';

export type StockProviderId = 'pixabay' | 'unsplash';
export type StockImageTypeFilter = 'all' | 'photo' | 'illustration' | 'vector';
export type StockOrientationFilter = 'all' | 'landscape' | 'portrait' | 'square';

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

export interface StockProviderSearchStatus {
  provider: StockProviderId;
  state: 'ok' | 'unconfigured' | 'skipped' | 'rate_limited' | 'invalid_key' | 'error';
  totalHits: number;
  cached: boolean;
  message?: string;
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
  status: 'unconfigured' | 'configured' | 'connected' | 'invalid_key' | 'rate_limited' | 'error';
  message: string | null;
  testedAt: string | null;
  updatedAt: string | null;
  rateLimitNote: string;
  tier?: UnsplashTier;
  usage?: StockProviderUsageMetrics;
}

export interface StockStatusResponse {
  enabled: Record<StockProviderId, boolean>;
  categories: string[];
  colors: string[];
}

const PIXABAY_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function isSafeExternalHref(raw: string | undefined | null): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function toStockAttribution(item: StockImageItem): StockImageAttribution {
  return {
    provider: item.provider,
    externalId: item.externalId,
    originalUrl: item.fullUrl,
    thumbnailUrl: item.thumbnailUrl,
    photographer: item.photographer,
    photographerUrl: item.photographerUrl,
    pageUrl: item.pageUrl,
    sourceName: item.sourceName,
    sourceUrl: item.sourceUrl,
    licenseNote: item.licenseNote,
    downloadLocation: item.downloadLocation,
    cachedAt: item.cachedAt,
    expiresAt: item.expiresAt,
  };
}

export function isPixabayCacheExpired(attr: StockImageAttribution | undefined): boolean {
  if (!attr || attr.provider !== 'pixabay') return false;
  const cachedTs = attr.cachedAt ? new Date(attr.cachedAt).getTime() : 0;
  if (!cachedTs || Number.isNaN(cachedTs)) return false;
  return Date.now() - cachedTs > PIXABAY_CACHE_MAX_AGE_MS;
}

const QUERY_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'under', 'then',
  'when', 'while', 'where', 'there', 'their', 'they', 'them', 'were', 'was', 'are', 'is',
  'his', 'her', 'its', 'our', 'your', 'you', 'she', 'him', 'has', 'have', 'had', 'not',
  'but', 'can', 'will', 'would', 'could', 'should', 'about', 'after', 'before', 'across',
  'through', 'around', 'scene', 'shot', 'wide', 'medium', 'close', 'camera', 'angle',
  'illustration', 'style', 'matching', 'project', 'atmospheric', 'describe', 'action',
  'visual', 'beat', 'showing', 'appears', 'looks', 'like', 'very', 'some', 'just',
]);

/**
 * Extracts a concise, high-signal visual search query (3–6 keywords) from a scene
 * or book page without calling a paid LLM.
 */
export function extractVisualSearchQuery(
  source: Partial<Pick<SceneItem, 'title' | 'location' | 'description' | 'imagePrompt' | 'narration'>>,
  variant = 0,
): string {
  const buckets = [
    source.imagePrompt || '',
    source.location || '',
    source.title || '',
    source.description || '',
    source.narration || '',
  ];

  // Filter out generic placeholder titles/prompts
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const text of buckets) {
    const clean = text
      .replace(/^scene\s*\d+\s*[:.-]?/i, '')
      .replace(/main setting/i, '')
      .replace(/[^a-zA-Z0-9\s-]/g, ' ')
      .toLowerCase();
    for (const word of clean.split(/\s+/)) {
      if (word.length < 3 || word.length > 22) continue;
      if (QUERY_STOP_WORDS.has(word)) continue;
      if (/^\d+$/.test(word)) continue;
      if (seen.has(word)) continue;
      seen.add(word);
      tokens.push(word);
    }
  }

  if (tokens.length === 0) {
    return variant % 2 === 0 ? 'storytelling landscape' : 'dramatic sky horizon';
  }

  const windowSize = 4;
  if (tokens.length <= windowSize) {
    return tokens.join(' ');
  }
  const maxStart = Math.max(1, tokens.length - windowSize + 1);
  const start = (variant * 2) % maxStart;
  return tokens.slice(start, start + windowSize).join(' ');
}

export async function fetchStockStatus(signal?: AbortSignal): Promise<StockStatusResponse> {
  return apiRequest<StockStatusResponse>('/api/stock-images/status', { signal });
}

export async function searchStockImagesClient(
  params: {
    q: string;
    provider?: 'all' | StockProviderId;
    type?: StockImageTypeFilter;
    orientation?: StockOrientationFilter;
    category?: string;
    colors?: string;
    page?: number;
    perPage?: number;
  },
  signal?: AbortSignal,
): Promise<StockSearchResponse> {
  const qs = new URLSearchParams();
  qs.set('q', params.q.trim());
  if (params.provider) qs.set('provider', params.provider);
  if (params.type) qs.set('type', params.type);
  if (params.orientation) qs.set('orientation', params.orientation);
  if (params.category) qs.set('category', params.category);
  if (params.colors) qs.set('colors', params.colors);
  if (params.page) qs.set('page', String(params.page));
  if (params.perPage) qs.set('perPage', String(params.perPage));
  return apiRequest<StockSearchResponse>(`/api/stock-images/search?${qs.toString()}`, { signal });
}

export async function trackUnsplashDownloadClient(downloadLocation: string): Promise<void> {
  if (!downloadLocation) return;
  try {
    await apiRequest('/api/stock-images/unsplash/track-download', {
      method: 'POST',
      body: { downloadLocation },
    });
  } catch {
    // Non-blocking compliance ping; never interrupt user insertion if offline
  }
}

export async function fetchStockImageDataUrlClient(url: string): Promise<{ dataUrl: string; mimeType: string }> {
  return apiRequest<{ dataUrl: string; mimeType: string }>('/api/stock-images/fetch', {
    method: 'POST',
    body: { url },
  });
}

export async function fetchAdminStockProviders(): Promise<{
  providers: StockProviderPublicStatus[];
  unsplashTier?: UnsplashTier;
}> {
  return apiRequest<{ providers: StockProviderPublicStatus[]; unsplashTier?: UnsplashTier }>(
    '/api/admin/stock-providers',
  );
}

export async function setAdminUnsplashTier(tier: UnsplashTier): Promise<{
  ok: boolean;
  status: StockProviderPublicStatus;
  unsplashTier: UnsplashTier;
  providers: StockProviderPublicStatus[];
}> {
  return apiRequest('/api/admin/stock-providers/tier', {
    method: 'POST',
    body: { provider: 'unsplash', tier },
  });
}

export async function saveAdminStockProviderKey(
  provider: StockProviderId,
  apiKey: string,
): Promise<{ ok: boolean; status: StockProviderPublicStatus; providers: StockProviderPublicStatus[] }> {
  return apiRequest('/api/admin/stock-providers/save', {
    method: 'POST',
    body: { provider, apiKey },
  });
}

export async function testAdminStockProvider(
  provider: StockProviderId,
): Promise<{ ok: boolean; message: string; status: StockProviderPublicStatus; providers: StockProviderPublicStatus[] }> {
  return apiRequest('/api/admin/stock-providers/test', {
    method: 'POST',
    body: { provider },
  });
}

export async function removeAdminStockProviderKey(
  provider: StockProviderId,
): Promise<{ ok: boolean; status: StockProviderPublicStatus; providers: StockProviderPublicStatus[] }> {
  return apiRequest(`/api/admin/stock-providers/${provider}`, {
    method: 'DELETE',
  });
}
