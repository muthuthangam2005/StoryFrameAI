import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_HORDE_ANONYMOUS_KEY,
  AI_HORDE_FREE_PRESET,
  AiHordeError,
  FREE_DEFAULT_SAMPLER,
  FREE_DEFAULT_STEPS,
  FREE_PIXEL_BUDGET,
  cancelAiHordeJob,
  checkAiHordeJob,
  extractRequiredKudos,
  getAiHordeDailyLimit,
  getAiHordeJobStatus,
  getAiHordeModels,
  getAiHordeQuota,
  getRecommendedSamplerForModel,
  isAllowedExternalHttpsUrl,
  isAllowedHordeImageUrl,
  isRequestWithinFreeBudget,
  mapAspectRatioToHordeSize,
  resetAiHordeStateForTests,
  sanitizeHordeDimension,
  sanitizeHordeJobId,
  selectAutoModelsFromActive,
  setAiHordeDailyLimit,
  submitAiHordeJob,
} from '../server/aiHorde';
import {
  FREE_ASPECT_SIZES,
  buildConsistentScenePrompt,
  isSafeUserImageUrl,
} from '../src/lib/aiHordeClient';
import { deleteAllVaultKeysForUser, saveVaultKey, testVaultKey } from '../server/keyVault';
import { configureSqlitePathForTests } from '../server/sqliteStore';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('AI Horde helpers & URL security', () => {
  it('maps supported aspect ratios strictly within the free 576x576 pixel budget', () => {
    const expected: Record<string, { width: number; height: number }> = {
      '1:1': { width: 512, height: 512 },
      '16:9': { width: 576, height: 320 },
      '9:16': { width: 320, height: 576 },
      '4:3': { width: 512, height: 384 },
      '3:4': { width: 384, height: 512 },
    };
    for (const [ratio, dims] of Object.entries(expected)) {
      const mapped = mapAspectRatioToHordeSize(ratio);
      expect(mapped).toEqual(dims);
      expect(mapped.width % 64).toBe(0);
      expect(mapped.height % 64).toBe(0);
      expect(mapped.width * mapped.height).toBeLessThanOrEqual(FREE_PIXEL_BUDGET);
      expect(FREE_ASPECT_SIZES[ratio as keyof typeof FREE_ASPECT_SIZES].width).toBe(dims.width);
      expect(FREE_ASPECT_SIZES[ratio as keyof typeof FREE_ASPECT_SIZES].height).toBe(dims.height);
    }
    expect(isRequestWithinFreeBudget(512, 512, 20, 'k_euler')).toBe(true);
    expect(isRequestWithinFreeBudget(768, 448, 24, 'k_euler')).toBe(false);
    expect(isRequestWithinFreeBudget(512, 512, 20, 'k_dpmpp_2m')).toBe(false);
  });

  it('extracts required kudos and recommends compatible first-order samplers', () => {
    expect(
      extractRequiredKudos(
        'Due to heavy demand... This request requires 8.96 kudos to fulfil.',
      ),
    ).toBe(8.96);
    expect(extractRequiredKudos('Rate limited')).toBeUndefined();
    expect(getRecommendedSamplerForModel('MeinaMix')).toBe('k_euler_a');
    expect(getRecommendedSamplerForModel('AbsoluteReality')).toBe('k_euler');
    expect(getRecommendedSamplerForModel()).toBe(FREE_DEFAULT_SAMPLER);
  });

  it('rounds and clamps arbitrary dimensions safely', () => {
    expect(sanitizeHordeDimension(500, 512)).toBe(512);
    expect(sanitizeHordeDimension(100, 512)).toBe(256);
    expect(sanitizeHordeDimension(4096, 512)).toBe(1024);
    expect(sanitizeHordeDimension('bad', 512)).toBe(512);
  });

  it('validates AI Horde job IDs strictly', () => {
    expect(sanitizeHordeJobId('123e4567-e89b-12d3-a456-426614174000')).toBe(
      '123e4567-e89b-12d3-a456-426614174000',
    );
    expect(() => sanitizeHordeJobId('../etc/passwd')).toThrow();
    expect(() => sanitizeHordeJobId('abc')).toThrow();
  });

  it('allows only trusted HTTPS AI Horde / R2 image download hosts', () => {
    expect(
      isAllowedHordeImageUrl('https://0b012345.r2.cloudflarestorage.com/bucket/img.webp'),
    ).toBe(true);
    expect(isAllowedHordeImageUrl('https://aihorde.net/sample.png')).toBe(true);
    expect(isAllowedHordeImageUrl('http://0b012345.r2.cloudflarestorage.com/bucket/img.webp')).toBe(false);
    expect(isAllowedHordeImageUrl('https://evil.example.com/img.png')).toBe(false);
    expect(isAllowedHordeImageUrl('https://127.0.0.1/img.png')).toBe(false);
  });

  it('blocks private, loopback, metadata, and non-HTTPS URLs in SSRF guard', () => {
    expect(isAllowedExternalHttpsUrl('https://images.unsplash.com/photo-123')).toBe(true);
    expect(isAllowedExternalHttpsUrl('http://images.unsplash.com/photo-123')).toBe(false);
    expect(isAllowedExternalHttpsUrl('https://localhost/admin')).toBe(false);
    expect(isAllowedExternalHttpsUrl('https://127.0.0.1/secret')).toBe(false);
    expect(isAllowedExternalHttpsUrl('https://10.0.0.5/internal')).toBe(false);
    expect(isAllowedExternalHttpsUrl('https://192.168.1.10/router')).toBe(false);
    expect(isAllowedExternalHttpsUrl('https://172.16.0.1/internal')).toBe(false);
    expect(isAllowedExternalHttpsUrl('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedExternalHttpsUrl('https://[::1]/loopback')).toBe(false);
  });

  it('validates client-side safe image URLs', () => {
    expect(isSafeUserImageUrl('https://example.com/scene.png')).toBe(true);
    expect(isSafeUserImageUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(false);
    expect(isSafeUserImageUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUserImageUrl('http://example.com/scene.png')).toBe(false);
    expect(isSafeUserImageUrl('https://[::1]/scene.png')).toBe(false);
  });

  it('builds prompt-guided scene consistency strings cleanly', () => {
    const prompt = buildConsistentScenePrompt(
      'A lantern glows inside a quiet forest cabin',
      'Watercolor',
      [{ name: 'Maya', visualDescription: 'red wool scarf' }],
    );
    expect(prompt).toContain('lantern glows');
    expect(prompt).toContain('Watercolor');
    expect(prompt).toContain('Maya');
    expect(prompt).toContain('red wool scarf');
  });
});

describe('AI Horde job lifecycle, free defaults, quota & error recovery', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    configureSqlitePathForTests(':memory:');
    resetAiHordeStateForTests();
    deleteAllVaultKeysForUser('user-a');
    deleteAllVaultKeysForUser('user-b');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    deleteAllVaultKeysForUser('user-a');
    deleteAllVaultKeysForUser('user-b');
    vi.restoreAllMocks();
  });

  afterAll(() => {
    configureSqlitePathForTests(null);
  });

  it('sends free-tier payload defaults (512x512, 20 steps, n=1, k_euler, allow_downgrade=true)', async () => {
    const jobId = '11111111-2222-3333-4444-555555555555';
    let capturedBody: Record<string, unknown> = {};

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/generate/async')) {
        capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return jsonResponse({ id: jobId, kudos: 4 }, 202);
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const submit = await submitAiHordeJob('user-a', {
      prompt: 'A quiet harbor at sunrise',
    });

    expect(submit.width).toBe(512);
    expect(submit.height).toBe(512);
    expect(submit.steps).toBe(FREE_DEFAULT_STEPS);
    expect(submit.samplerName).toBe(FREE_DEFAULT_SAMPLER);
    expect(submit.allowDowngrade).toBe(true);

    expect(capturedBody.allow_downgrade).toBe(true);
    expect(capturedBody.nsfw).toBe(false);
    const params = capturedBody.params as Record<string, unknown>;
    expect(params.width).toBe(512);
    expect(params.height).toBe(512);
    expect(params.steps).toBe(20);
    expect(params.n).toBe(1);
    expect(params.sampler_name).toBe('k_euler');
    expect(params.hires_fix).toBeUndefined();
    expect(params.karras).toBeUndefined();
  });

  it('filters strictly to active SFW image workers and never fabricates offline models', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse([
        { name: 'ActiveSD', type: 'image', count: 3, queued: 100, eta: 25, performance: 100 },
        { name: 'OfflineModel', type: 'image', count: 0, queued: 0, eta: 0, performance: 50 },
        { name: 'NSFW Model', type: 'image', count: 5, queued: 0, eta: 10, performance: 200 },
        { name: 'TextModel', type: 'text', count: 2, queued: 0, eta: 5, performance: 50 },
        { name: 'AlbedoBase XL (SDXL)', type: 'image', count: 4, queued: 500, eta: 300, performance: 100 },
      ]),
    ) as typeof fetch;

    const res = await getAiHordeModels(true);
    expect(res.live).toBe(true);
    expect(res.models.map((m) => m.name)).toEqual(['AlbedoBase XL (SDXL)', 'ActiveSD']);
    expect(res.totalWorkers).toBe(7);
    expect(selectAutoModelsFromActive(res.models)).toEqual(['ActiveSD']);

    // Requesting an offline model must fail immediately with NO_WORKERS (never submitted upstream)
    await expect(
      submitAiHordeJob('user-a', { prompt: 'Test offline model', model: 'OfflineModel' }),
    ).rejects.toMatchObject({
      code: 'NO_WORKERS',
      httpStatus: 422,
    });

    // When upstream fails completely with no prior cache, return empty list & live=false
    resetAiHordeStateForTests();
    globalThis.fetch = vi.fn(async () => {
      throw new Error('Network down');
    }) as typeof fetch;
    const offline = await getAiHordeModels(true);
    expect(offline.live).toBe(false);
    expect(offline.models).toEqual([]);
    expect(offline.totalWorkers).toBe(0);
  });

  it('parses KudosUpfront errors into structured INSUFFICIENT_KUDOS with free retry preset', async () => {
    let fetchCalls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      fetchCalls += 1;
      if (String(input).endsWith('/generate/async')) {
        return jsonResponse(
          {
            message:
              'Due to heavy demand, for requests over 576x576 or over the applicable first-order-equivalent sampler work budget the client needs to already have the required kudos. This request requires 8.96 kudos to fulfil.',
            rc: 'KudosUpfront',
          },
          403,
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    }) as typeof fetch;

    try {
      await submitAiHordeJob('user-a', {
        prompt: 'A glowing lighthouse',
        width: 768,
        height: 448,
        steps: 24,
        allowDowngrade: false,
      });
      throw new Error('Expected AiHordeError to be thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AiHordeError);
      const hErr = err as AiHordeError;
      expect(hErr.code).toBe('INSUFFICIENT_KUDOS');
      expect(hErr.httpStatus).toBe(422);
      expect(hErr.requiredKudos).toBe(8.96);
      expect(hErr.suggestedConfig).toEqual(AI_HORDE_FREE_PRESET);
    }
    // Must NEVER silently retry rejected requests
    expect(fetchCalls).toBe(1);
  });

  it('submits using anonymous key and charges daily quota once only on valid completion', async () => {
    const jobId = '11111111-2222-3333-4444-555555555555';
    let capturedApiKey = '';
    let capturedAgent = '';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/generate/async')) {
        const headers = new Headers(init?.headers);
        capturedApiKey = headers.get('apikey') || '';
        capturedAgent = headers.get('Client-Agent') || '';
        return jsonResponse({ id: jobId, kudos: 4 }, 202);
      }
      if (url.endsWith(`/generate/check/${jobId}`)) {
        return jsonResponse({
          finished: 1,
          processing: 0,
          restarted: 0,
          waiting: 0,
          done: true,
          faulted: false,
          wait_time: 0,
          queue_position: 0,
          is_possible: true,
        });
      }
      if (url.endsWith(`/generate/status/${jobId}`)) {
        return jsonResponse({
          finished: 1,
          processing: 0,
          restarted: 0,
          waiting: 0,
          done: true,
          faulted: false,
          wait_time: 0,
          queue_position: 0,
          is_possible: true,
          generations: [
            {
              img: 'https://r2.cloudflarestorage.com/test/image.webp',
              seed: '42',
              model: 'Deliberate',
              censored: false,
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    expect(getAiHordeDailyLimit()).toBe(20);
    const submit = await submitAiHordeJob('user-a', {
      prompt: 'A quiet harbor at sunrise',
      aspectRatio: '16:9',
    });

    expect(submit.id).toBe(jobId);
    expect(submit.usesAnonymous).toBe(true);
    expect(submit.width).toBe(576);
    expect(submit.height).toBe(320);
    expect(capturedApiKey).toBe(AI_HORDE_ANONYMOUS_KEY);
    expect(capturedAgent).toContain('StoryFrameAI:');
    // Submitting alone must not consume quota before completion
    expect(getAiHordeQuota('user-a').used).toBe(0);

    const check = await checkAiHordeJob('user-a', jobId);
    expect(check.done).toBe(true);

    const status1 = await getAiHordeJobStatus('user-a', jobId);
    expect(status1.generations).toHaveLength(1);
    expect(status1.quota.used).toBe(1);

    // Calling status again for the same completed job must NOT double-charge
    const status2 = await getAiHordeJobStatus('user-a', jobId);
    expect(status2.quota.used).toBe(1);
    expect(status2.quota.remaining).toBe(19);
  });

  it('does not charge quota for censored, faulted, or cancelled jobs', async () => {
    const jobCensored = 'aaaaaaaa-2222-3333-4444-555555555555';
    const jobCancelled = 'bbbbbbbb-2222-3333-4444-555555555555';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/generate/async')) {
        const parsed = JSON.parse(String(init?.body || '{}'));
        return jsonResponse(
          { id: parsed.prompt.includes('cancel') ? jobCancelled : jobCensored, kudos: 2 },
          202,
        );
      }
      if (url.endsWith(`/generate/status/${jobCensored}`)) {
        if (init?.method === 'DELETE') return jsonResponse({ done: true });
        return jsonResponse({
          done: true,
          faulted: false,
          generations: [{ img: 'https://r2.cloudflarestorage.com/x.webp', censored: true }],
        });
      }
      if (url.endsWith(`/generate/status/${jobCancelled}`) && init?.method === 'DELETE') {
        return jsonResponse({ done: true });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    await submitAiHordeJob('user-a', { prompt: 'censored test image' });
    const censoredStatus = await getAiHordeJobStatus('user-a', jobCensored);
    expect(censoredStatus.quota.used).toBe(0);

    await submitAiHordeJob('user-a', { prompt: 'cancel test image' });
    const cancelRes = await cancelAiHordeJob('user-a', jobCancelled);
    expect(cancelRes.ok).toBe(true);
    expect(cancelRes.quota.used).toBe(0);
  });

  it('enforces strict job ownership between authenticated users', async () => {
    const jobId = 'cccccccc-2222-3333-4444-555555555555';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/generate/async')) {
        return jsonResponse({ id: jobId }, 202);
      }
      throw new Error('Should not reach upstream for unauthorized user');
    }) as typeof fetch;

    await submitAiHordeJob('user-a', { prompt: 'Private user-a scene' });

    await expect(checkAiHordeJob('user-b', jobId)).rejects.toThrow(/another user session/i);
    await expect(getAiHordeJobStatus('user-b', jobId)).rejects.toThrow(/another user session/i);
    await expect(cancelAiHordeJob('user-b', jobId)).rejects.toThrow(/another user session/i);
  });

  it('enforces daily anonymous limit and allows admin override and BYOK bypass', async () => {
    setAiHordeDailyLimit(1);
    const job1 = 'dddddddd-2222-3333-4444-555555555555';
    const job2 = 'eeeeeeee-2222-3333-4444-555555555555';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/find_user')) {
        return jsonResponse({ username: 'tester#1234', kudos: 1000 });
      }
      if (url.endsWith('/generate/async')) {
        const headers = new Headers(init?.headers);
        const id = headers.get('apikey') === AI_HORDE_ANONYMOUS_KEY ? job1 : job2;
        return jsonResponse({ id }, 202);
      }
      if (url.endsWith(`/generate/status/${job1}`)) {
        return jsonResponse({
          done: true,
          faulted: false,
          generations: [{ img: 'https://r2.cloudflarestorage.com/1.webp', censored: false }],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    await submitAiHordeJob('user-a', { prompt: 'First free image' });
    await getAiHordeJobStatus('user-a', job1);
    expect(getAiHordeQuota('user-a').remaining).toBe(0);

    // Second anonymous call must fail explicitly instead of silently falling back to paid provider
    await expect(
      submitAiHordeJob('user-a', { prompt: 'Second free image over limit' }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED', httpStatus: 429 });

    // Saving and verifying a user BYOK AI Horde key bypasses anonymous quota limit
    saveVaultKey('user-a', 'aihorde', 'my-personal-horde-key-123456');
    const verifyRes = await testVaultKey('user-a', 'aihorde');
    expect(verifyRes.ok).toBe(true);

    const byokSubmit = await submitAiHordeJob('user-a', { prompt: 'BYOK priority image' });
    expect(byokSubmit.usesAnonymous).toBe(false);
    expect(byokSubmit.id).toBe(job2);
  });
});
