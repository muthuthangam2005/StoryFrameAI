import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetStockImageStateForTests,
  deleteAdminStockKey,
  fetchStockImageAsDataUrl,
  getAllStockProviderStatuses,
  getStockProviderUsage,
  getUnsplashTier,
  isSafeHttpsUrl,
  sanitizeSecretOutput,
  saveAdminStockKey,
  searchStockImages,
  setUnsplashTier,
  testStockProviderConnection,
  trackUnsplashDownload,
} from '../server/stockImages';
import { requireAdmin } from '../server/authMiddleware';
import type { Request, Response as ExpressResponse } from 'express';
import {
  extractVisualSearchQuery,
  isPixabayCacheExpired,
} from '../src/lib/stockImageClient';

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('Stock Image Integration (Pixabay & Unsplash)', () => {
  beforeEach(() => {
    __resetStockImageStateForTests();
    delete process.env.PIXABAY_API_KEY;
    delete process.env.UNSPLASH_ACCESS_KEY;
  });

  describe('Admin key store & secret safety', () => {
    it('encrypts, masks, and removes admin-saved keys without exposing full values', () => {
      const saved = saveAdminStockKey('pixabay', '12345678-secretpixabaykey9999');
      expect(saved.configured).toBe(true);
      expect(saved.source).toBe('admin');
      expect(saved.last4).toBe('9999');
      expect(JSON.stringify(saved)).not.toContain('secretpixabaykey');

      const sanitized = sanitizeSecretOutput('upstream error with 12345678-secretpixabaykey9999');
      expect(sanitized).not.toContain('secretpixabaykey');
      expect(sanitized).toContain('[REDACTED]');

      const removed = deleteAdminStockKey('pixabay');
      expect(removed.configured).toBe(false);
      expect(removed.source).toBe('none');
    });

    it('falls back to environment variables when no admin key is saved', () => {
      process.env.UNSPLASH_ACCESS_KEY = 'unsplash-env-key-abcd1234';
      const statuses = getAllStockProviderStatuses();
      const unsplash = statuses.find((s) => s.provider === 'unsplash')!;
      expect(unsplash.configured).toBe(true);
      expect(unsplash.source).toBe('env');
      expect(unsplash.last4).toBe('1234');
      expect(JSON.stringify(unsplash)).not.toContain('unsplash-env-key');
    });

    it('rejects malformed keys containing spaces or newlines', () => {
      expect(() => saveAdminStockKey('pixabay', 'bad key with spaces')).toThrow();
      expect(() => saveAdminStockKey('unsplash', 'bad\nkey12345')).toThrow();
      expect(() => saveAdminStockKey('pixabay', 'short')).toThrow();
    });
  });

  describe('Pixabay adapter', () => {
    it('searches with safesearch=true, caches results for 24h, and maps attribution metadata', async () => {
      saveAdminStockKey('pixabay', 'pixabay-valid-key-0001');
      const fetchMock = vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        expect(url.origin).toBe('https://pixabay.com');
        expect(url.searchParams.get('safesearch')).toBe('true');
        expect(url.searchParams.get('key')).toBe('pixabay-valid-key-0001');
        return makeJsonResponse({
          totalHits: 60,
          hits: [
            {
              id: 101,
              type: 'illustration',
              tags: 'forest, sunrise, misty, nature',
              webformatURL: 'https://pixabay.com/get/forest-small.jpg',
              largeImageURL: 'https://pixabay.com/get/forest-large.jpg',
              imageWidth: 1920,
              imageHeight: 1080,
              pageURL: 'https://pixabay.com/illustrations/forest-101/',
              user: 'NatureArtist',
              user_id: 5511,
            },
          ],
        });
      });

      const first = await searchStockImages(
        { query: 'misty forest', provider: 'pixabay', imageType: 'illustration', page: 1, perPage: 18 },
        fetchMock as unknown as typeof fetch,
      );
      expect(first.results).toHaveLength(1);
      expect(first.results[0].provider).toBe('pixabay');
      expect(first.results[0].type).toBe('illustration');
      expect(first.results[0].photographer).toBe('NatureArtist');
      expect(first.results[0].expiresAt).toBeTruthy();
      expect(first.hasMore).toBe(true);
      expect(first.providers.pixabay.cached).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Repeat identical query should hit 24h cache without calling Pixabay again
      const second = await searchStockImages(
        { query: 'misty forest', provider: 'pixabay', imageType: 'illustration', page: 1, perPage: 18 },
        fetchMock as unknown as typeof fetch,
      );
      expect(second.providers.pixabay.cached).toBe(true);
      expect(second.results).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('handles Pixabay empty results, rate limit (429), and invalid keys cleanly', async () => {
      saveAdminStockKey('pixabay', 'pixabay-key-rate-test');

      const emptyRes = await searchStockImages(
        { query: 'xyznonexistent999', provider: 'pixabay' },
        vi.fn(async () => makeJsonResponse({ totalHits: 0, hits: [] })) as unknown as typeof fetch,
      );
      expect(emptyRes.results).toHaveLength(0);
      expect(emptyRes.providers.pixabay.state).toBe('ok');

      const rateRes = await searchStockImages(
        { query: 'ocean waves', provider: 'pixabay' },
        vi.fn(async () => makeJsonResponse({ error: 'too many requests' }, 429)) as unknown as typeof fetch,
      );
      expect(rateRes.providers.pixabay.state).toBe('rate_limited');
      expect(rateRes.notices.join(' ')).toMatch(/rate limit/i);

      const invalidRes = await testStockProviderConnection(
        'pixabay',
        vi.fn(async () => new Response('Invalid API key', { status: 400 })) as unknown as typeof fetch,
      );
      expect(invalidRes.ok).toBe(false);
      expect(invalidRes.status.status).toBe('invalid_key');
    });
  });

  describe('Unsplash adapter', () => {
    it('sends Client-ID header, hotlinks urls.*, adds UTM attribution, and handles demo limits', async () => {
      saveAdminStockKey('unsplash', 'unsplash-access-key-123456');
      const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        expect(headers.get('Authorization')).toBe('Client-ID unsplash-access-key-123456');
        expect(headers.get('Accept-Version')).toBe('v1');
        return makeJsonResponse({
          total: 42,
          results: [
            {
              id: 'abc123',
              width: 1600,
              height: 1000,
              alt_description: 'golden mountain ridge',
              urls: {
                small: 'https://images.unsplash.com/photo-1?w=400',
                regular: 'https://images.unsplash.com/photo-1?w=1080',
                full: 'https://images.unsplash.com/photo-1',
              },
              links: {
                html: 'https://unsplash.com/photos/abc123',
                download_location: 'https://api.unsplash.com/photos/abc123/download?ixid=test',
              },
              user: {
                name: 'Alex Rivera',
                links: { html: 'https://unsplash.com/@alex' },
              },
            },
          ],
        });
      });

      const res = await searchStockImages(
        { query: 'mountain ridge', provider: 'unsplash', orientation: 'landscape', page: 1, perPage: 12 },
        fetchMock as unknown as typeof fetch,
      );
      expect(res.results).toHaveLength(1);
      const item = res.results[0];
      expect(item.provider).toBe('unsplash');
      expect(item.thumbnailUrl).toBe('https://images.unsplash.com/photo-1?w=400');
      expect(item.photographerUrl).toContain('utm_source=storyframe_ai');
      expect(item.pageUrl).toContain('utm_medium=referral');
      expect(item.downloadLocation).toBe('https://api.unsplash.com/photos/abc123/download?ixid=test');

      // Demo limit response (403 with x-ratelimit-remaining: 0)
      const limited = await searchStockImages(
        { query: 'desert dunes', provider: 'unsplash' },
        vi.fn(async () =>
          makeJsonResponse({ errors: ['Rate Limit Exceeded'] }, 403, { 'x-ratelimit-remaining': '0' }),
        ) as unknown as typeof fetch,
      );
      expect(limited.providers.unsplash.state).toBe('rate_limited');
    });

    it('tracks valid Unsplash download_location URLs and blocks unsafe SSRF targets', async () => {
      saveAdminStockKey('unsplash', 'unsplash-track-key-7890');
      const fetchMock = vi.fn(async () => new Response('', { status: 302, headers: { location: 'https://images.unsplash.com/file.jpg' } }));

      const ok = await trackUnsplashDownload(
        'https://api.unsplash.com/photos/abc123/download?ixid=test',
        fetchMock as unknown as typeof fetch,
      );
      expect(ok.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await expect(
        trackUnsplashDownload('http://127.0.0.1:8080/admin', fetchMock as unknown as typeof fetch),
      ).rejects.toThrow();
      await expect(
        trackUnsplashDownload('https://evil.example.com/photos/abc/download', fetchMock as unknown as typeof fetch),
      ).rejects.toThrow();
    });
  });

  describe('Combined search & fallback', () => {
    it('merges results from both providers and falls back gracefully when one fails or is unconfigured', async () => {
      saveAdminStockKey('pixabay', 'pixabay-combo-key-1111');
      saveAdminStockKey('unsplash', 'unsplash-combo-key-2222');

      const bothFetch = vi.fn(async (input: string | URL) => {
        const s = String(input);
        if (s.includes('pixabay.com')) {
          return makeJsonResponse({
            totalHits: 10,
            hits: [
              {
                id: 1,
                type: 'photo',
                tags: 'city, night',
                webformatURL: 'https://pixabay.com/get/city.jpg',
                largeImageURL: 'https://pixabay.com/get/city-lg.jpg',
                imageWidth: 1200,
                imageHeight: 800,
                pageURL: 'https://pixabay.com/photos/city-1/',
                user: 'PixUser',
                user_id: 1,
              },
            ],
          });
        }
        return makeJsonResponse({
          total: 10,
          results: [
            {
              id: 'u1',
              width: 1200,
              height: 800,
              alt_description: 'city skyline',
              urls: {
                small: 'https://images.unsplash.com/city-sm',
                regular: 'https://images.unsplash.com/city-rg',
              },
              links: { html: 'https://unsplash.com/photos/u1' },
              user: { name: 'UnsUser', links: { html: 'https://unsplash.com/@uns' } },
            },
          ],
        });
      });

      const both = await searchStockImages(
        { query: 'city skyline', provider: 'all' },
        bothFetch as unknown as typeof fetch,
      );
      expect(both.results).toHaveLength(2);
      expect(both.results.map((r) => r.provider)).toEqual(['pixabay', 'unsplash']);

      // When Unsplash fails with 500, Pixabay results still return cleanly
      const partialFetch = vi.fn(async (input: string | URL) => {
        if (String(input).includes('pixabay.com')) {
          return makeJsonResponse({
            totalHits: 5,
            hits: [
              {
                id: 2,
                type: 'photo',
                tags: 'river, canyon',
                webformatURL: 'https://pixabay.com/get/river.jpg',
                largeImageURL: 'https://pixabay.com/get/river-lg.jpg',
                imageWidth: 1280,
                imageHeight: 720,
                pageURL: 'https://pixabay.com/photos/river-2/',
                user: 'RiverCam',
                user_id: 2,
              },
            ],
          });
        }
        return new Response('server error', { status: 500 });
      });

      const partial = await searchStockImages(
        { query: 'river canyon', provider: 'all' },
        partialFetch as unknown as typeof fetch,
      );
      expect(partial.results).toHaveLength(1);
      expect(partial.results[0].provider).toBe('pixabay');
      expect(partial.providers.unsplash.state).toBe('error');
      expect(partial.notices.length).toBeGreaterThan(0);

      // When illustrations are requested, Unsplash is skipped automatically
      const illus = await searchStockImages(
        { query: 'river canyon', provider: 'all', imageType: 'illustration' },
        partialFetch as unknown as typeof fetch,
      );
      expect(illus.providers.unsplash.state).toBe('skipped');
    });

    it('blocks unsafe image proxy URLs and validates helpers', async () => {
      expect(isSafeHttpsUrl('https://images.unsplash.com/photo-1')).toBe(true);
      expect(isSafeHttpsUrl('http://images.unsplash.com/photo-1')).toBe(false);
      expect(isSafeHttpsUrl('https://localhost/secret')).toBe(false);
      await expect(fetchStockImageAsDataUrl('https://169.254.169.254/latest/meta-data')).rejects.toThrow();

      const q1 = extractVisualSearchQuery({
        title: 'Scene 1: Arrival at the Harbor',
        location: 'Foggy Harbor Dock',
        imagePrompt: 'Wide cinematic shot of a foggy harbor dock with wooden sailboats at dawn',
      });
      expect(q1.length).toBeGreaterThan(3);
      expect(q1.toLowerCase()).toContain('foggy');

      const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      expect(
        isPixabayCacheExpired({
          provider: 'pixabay',
          externalId: '1',
          originalUrl: 'https://pixabay.com/get/a.jpg',
          photographer: 'A',
          photographerUrl: 'https://pixabay.com/',
          pageUrl: 'https://pixabay.com/',
          sourceName: 'Pixabay',
          sourceUrl: 'https://pixabay.com/',
          licenseNote: 'Pixabay',
          cachedAt: oldTime,
        }),
      ).toBe(true);
    });
  });

  describe('Usage tracking, Unsplash tiers & admin access protection', () => {
    it('tracks Pixabay and Unsplash usage separately and captures live rate-limit headers', async () => {
      saveAdminStockKey('pixabay', 'pixabay-usage-key-1111');
      saveAdminStockKey('unsplash', 'unsplash-usage-key-2222');

      const pixFetch = vi.fn(async () =>
        makeJsonResponse(
          {
            totalHits: 1,
            hits: [
              {
                id: 77,
                type: 'photo',
                tags: 'sky, clouds',
                webformatURL: 'https://pixabay.com/get/sky.jpg',
                largeImageURL: 'https://pixabay.com/get/sky-lg.jpg',
                imageWidth: 1200,
                imageHeight: 800,
                pageURL: 'https://pixabay.com/photos/sky-77/',
                user: 'SkyGuy',
                user_id: 77,
              },
            ],
          },
          200,
          { 'x-ratelimit-limit': '100', 'x-ratelimit-remaining': '99' },
        ),
      );
      await searchStockImages({ query: 'blue sky', provider: 'pixabay' }, pixFetch as unknown as typeof fetch);
      // Repeat search hits 24h cache
      await searchStockImages({ query: 'blue sky', provider: 'pixabay' }, pixFetch as unknown as typeof fetch);

      const pixUsage = getStockProviderUsage('pixabay');
      expect(pixUsage.totalSearches).toBe(2);
      expect(pixUsage.upstreamRequests).toBe(1);
      expect(pixUsage.cacheHits).toBe(1);
      expect(pixUsage.cacheEntries).toBe(1);
      expect(pixUsage.liveLimit).toBe(100);
      expect(pixUsage.liveRemaining).toBe(99);

      const unsFetch = vi.fn(async () =>
        makeJsonResponse(
          {
            total: 1,
            results: [
              {
                id: 'u77',
                width: 1200,
                height: 800,
                alt_description: 'sunset clouds',
                urls: {
                  small: 'https://images.unsplash.com/u77-sm',
                  regular: 'https://images.unsplash.com/u77-rg',
                },
                links: {
                  html: 'https://unsplash.com/photos/u77',
                  download_location: 'https://api.unsplash.com/photos/u77/download?ixid=x',
                },
                user: { name: 'SunUser', links: { html: 'https://unsplash.com/@sun' } },
              },
            ],
          },
          200,
          { 'x-ratelimit-limit': '50', 'x-ratelimit-remaining': '49' },
        ),
      );
      await searchStockImages({ query: 'sunset clouds', provider: 'unsplash' }, unsFetch as unknown as typeof fetch);
      await trackUnsplashDownload(
        'https://api.unsplash.com/photos/u77/download?ixid=x',
        vi.fn(async () => new Response('', { status: 302 })) as unknown as typeof fetch,
      );

      const unsUsage = getStockProviderUsage('unsplash');
      expect(unsUsage.totalSearches).toBe(1);
      expect(unsUsage.upstreamRequests).toBe(1);
      expect(unsUsage.downloadTracks).toBe(1);
      expect(unsUsage.liveLimit).toBe(50);
      expect(unsUsage.liveRemaining).toBe(49);
      expect(unsUsage.windowLimit).toBe(50);
    });

    it('switches Unsplash rate-limit enforcement between Demo (50/hr) and Production (5,000/hr)', () => {
      expect(getUnsplashTier()).toBe('demo');
      expect(getStockProviderUsage('unsplash').windowLimit).toBe(50);

      const updated = setUnsplashTier('production');
      expect(updated.tier).toBe('production');
      expect(getUnsplashTier()).toBe('production');
      expect(updated.usage.windowLimit).toBe(5000);
      expect(updated.rateLimitNote).toContain('5,000');

      const backToDemo = setUnsplashTier('demo');
      expect(backToDemo.usage.windowLimit).toBe(50);
    });

    it('blocks unauthenticated, ordinary, and unverified users from admin credential routes', () => {
      const makeMockRes = () => {
        const res = {
          statusCode: 200,
          body: null as unknown,
          status(code: number) {
            this.statusCode = code;
            return this;
          },
          json(payload: unknown) {
            this.body = payload;
            return this;
          },
        };
        return res;
      };

      // Unauthenticated -> 401
      const resUnauth = makeMockRes();
      const nextUnauth = vi.fn();
      requireAdmin({} as Request, resUnauth as unknown as ExpressResponse, nextUnauth);
      expect(resUnauth.statusCode).toBe(401);
      expect(nextUnauth).not.toHaveBeenCalled();

      // Ordinary signed-in user -> 403
      const resUser = makeMockRes();
      const nextUser = vi.fn();
      requireAdmin(
        { user: { uid: 'u1', email: 'creator@example.com', email_verified: true } } as Request,
        resUser as unknown as ExpressResponse,
        nextUser,
      );
      expect(resUser.statusCode).toBe(403);
      expect(nextUser).not.toHaveBeenCalled();

      // Admin email but NOT verified -> 403
      const resUnverified = makeMockRes();
      const nextUnverified = vi.fn();
      requireAdmin(
        { user: { uid: 'u2', email: 'muthuthangam2005@gmail.com', email_verified: false } } as Request,
        resUnverified as unknown as ExpressResponse,
        nextUnverified,
      );
      expect(resUnverified.statusCode).toBe(403);
      expect(nextUnverified).not.toHaveBeenCalled();

      // Verified admin -> allowed
      const resAdmin = makeMockRes();
      const nextAdmin = vi.fn();
      requireAdmin(
        { user: { uid: 'admin1', email: 'muthuthangam2005@gmail.com', email_verified: true } } as Request,
        resAdmin as unknown as ExpressResponse,
        nextAdmin,
      );
      expect(nextAdmin).toHaveBeenCalledTimes(1);
    });
  });
});
