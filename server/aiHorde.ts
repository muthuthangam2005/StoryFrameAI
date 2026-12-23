import { getVaultCredentials, redactApiSecrets } from './keyVault.ts';

export const AI_HORDE_BASE_URL = 'https://aihorde.net/api/v2';
export const AI_HORDE_ANONYMOUS_KEY = '0000000000';
export const AI_HORDE_CLIENT_AGENT =
  process.env.AI_HORDE_CLIENT_AGENT?.trim() ||
  'StoryFrameAI:1.0.0:https://storyframe-ai.ai.studio';

const DEFAULT_DAILY_FREE_LIMIT = 20;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const JOB_TTL_MS = 30 * 60 * 1000;

export const FREE_PIXEL_BUDGET = 576 * 576; // 331,776 px
export const FREE_DEFAULT_STEPS = 20;
export const FREE_DEFAULT_SAMPLER = 'k_euler';
export const FIRST_ORDER_SAMPLERS = new Set([
  'k_euler',
  'k_euler_a',
  'k_lms',
  'k_dpm_fast',
  'DDIM',
]);

export interface AiHordeSuggestedConfig {
  aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  width: number;
  height: number;
  steps: number;
  samplerName: string;
  model: string;
  allowDowngrade: boolean;
}

export const AI_HORDE_FREE_PRESET: AiHordeSuggestedConfig = {
  aspectRatio: '1:1',
  width: 512,
  height: 512,
  steps: FREE_DEFAULT_STEPS,
  samplerName: FREE_DEFAULT_SAMPLER,
  model: 'auto',
  allowDowngrade: true,
};

export type AiHordeErrorCode =
  | 'INSUFFICIENT_KUDOS'
  | 'NO_WORKERS'
  | 'RATE_LIMIT'
  | 'QUOTA_EXCEEDED'
  | 'AUTH_ERROR'
  | 'UPSTREAM_UNAVAILABLE'
  | 'INVALID_REQUEST';

export class AiHordeError extends Error {
  readonly code: AiHordeErrorCode;
  readonly httpStatus: number;
  readonly requiredKudos?: number;
  readonly suggestedConfig?: AiHordeSuggestedConfig;

  constructor(
    message: string,
    opts: {
      code: AiHordeErrorCode;
      httpStatus: number;
      requiredKudos?: number;
      suggestedConfig?: AiHordeSuggestedConfig;
    },
  ) {
    super(message);
    this.name = 'AiHordeError';
    this.code = opts.code;
    this.httpStatus = opts.httpStatus;
    this.requiredKudos = opts.requiredKudos;
    this.suggestedConfig = opts.suggestedConfig;
  }
}

export interface AiHordeModelInfo {
  name: string;
  count: number;
  queued: number;
  eta: number;
  performance: number;
  recommendedSampler: string;
  isSdxl: boolean;
}

export interface AiHordeModelsResponse {
  models: AiHordeModelInfo[];
  live: boolean;
  totalWorkers: number;
  fetchedAt: string;
}

export interface AiHordeQuotaInfo {
  uid: string;
  dateUtc: string;
  used: number;
  limit: number;
  remaining: number;
  usingByok: boolean;
}

export interface AiHordeSubmitInput {
  prompt: string;
  negativePrompt?: string;
  style?: string;
  aspectRatio?: string;
  model?: string;
  steps?: number;
  cfgScale?: number;
  samplerName?: string;
  seed?: string;
  width?: number;
  height?: number;
  allowDowngrade?: boolean;
  dryRun?: boolean;
}

export interface AiHordeCheckResult {
  id: string;
  done: boolean;
  faulted: boolean;
  waiting: number;
  processing: number;
  restarted: number;
  finished: number;
  queuePosition: number | null;
  waitTimeSec: number | null;
  isPossible: boolean;
  usesAnonymous: boolean;
  quota: AiHordeQuotaInfo;
}

export interface AiHordeGenerationItem {
  img: string;
  seed: string;
  model: string;
  workerName?: string;
  censored: boolean;
  isDataUrl: boolean;
}

export interface AiHordeStatusResult extends AiHordeCheckResult {
  generations: AiHordeGenerationItem[];
  message?: string;
}

interface TrackedJob {
  id: string;
  uid: string;
  usesAnonymous: boolean;
  apiKeyUsed: string;
  counted: boolean;
  model: string;
  prompt: string;
  createdAt: number;
}

let dailyFreeLimit = Math.max(
  1,
  Math.min(500, Number(process.env.AI_HORDE_DAILY_LIMIT) || DEFAULT_DAILY_FREE_LIMIT),
);

const dailyUsage = new Map<string, number>(); // key: `${uid}::${dateUtc}`
const trackedJobs = new Map<string, TrackedJob>();
let cachedModels: { items: AiHordeModelInfo[]; totalWorkers: number; fetchedAt: number; live: boolean } | null = null;

function todayUtcKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function usageKey(uid: string, dateUtc = todayUtcKey()): string {
  return `${uid}::${dateUtc}`;
}

function pruneOldJobs(): void {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [id, job] of trackedJobs.entries()) {
    if (job.createdAt < cutoff) {
      trackedJobs.delete(id);
    }
  }
}

export function getAiHordeDailyLimit(): number {
  return dailyFreeLimit;
}

export function setAiHordeDailyLimit(nextLimit: number): number {
  const clamped = Math.max(1, Math.min(500, Math.round(nextLimit)));
  dailyFreeLimit = clamped;
  return dailyFreeLimit;
}

export function resolveAiHordeApiKey(uid: string): { apiKey: string; usesAnonymous: boolean } {
  const vault = getVaultCredentials(uid, 'aihorde');
  if (vault?.verified && vault.apiKey.trim().length >= 6) {
    return { apiKey: vault.apiKey.trim(), usesAnonymous: false };
  }
  return { apiKey: AI_HORDE_ANONYMOUS_KEY, usesAnonymous: true };
}

export function getAiHordeQuota(uid: string): AiHordeQuotaInfo {
  const dateUtc = todayUtcKey();
  const used = dailyUsage.get(usageKey(uid, dateUtc)) || 0;
  const { usesAnonymous } = resolveAiHordeApiKey(uid);
  return {
    uid,
    dateUtc,
    used,
    limit: dailyFreeLimit,
    remaining: Math.max(0, dailyFreeLimit - used),
    usingByok: !usesAnonymous,
  };
}

function incrementAnonymousUsage(uid: string): AiHordeQuotaInfo {
  const dateUtc = todayUtcKey();
  const key = usageKey(uid, dateUtc);
  const next = (dailyUsage.get(key) || 0) + 1;
  dailyUsage.set(key, next);
  return getAiHordeQuota(uid);
}

export function mapAspectRatioToHordeSize(aspectRatio?: string): { width: number; height: number } {
  // Multiples of 64 kept strictly within AI Horde's free 576x576 (331,776 px) budget
  switch (aspectRatio) {
    case '16:9':
      return { width: 576, height: 320 };
    case '9:16':
      return { width: 320, height: 576 };
    case '4:3':
      return { width: 512, height: 384 };
    case '3:4':
      return { width: 384, height: 512 };
    case '1:1':
    default:
      return { width: 512, height: 512 };
  }
}

export function isRequestWithinFreeBudget(width: number, height: number, steps: number, samplerName: string): boolean {
  return (
    width * height <= FREE_PIXEL_BUDGET &&
    steps <= 22 &&
    FIRST_ORDER_SAMPLERS.has(samplerName)
  );
}

export function getRecommendedSamplerForModel(modelName?: string): string {
  if (!modelName) return FREE_DEFAULT_SAMPLER;
  const lower = modelName.toLowerCase();
  if (/anime|meina|counterfeit|anything|pastel|illust|comic|toon|dreamshaper/.test(lower)) {
    return 'k_euler_a';
  }
  return FREE_DEFAULT_SAMPLER;
}

export function extractRequiredKudos(message: string): number | undefined {
  const match = message.match(/requires?\s+([0-9]+(?:\.[0-9]+)?)\s+kudos/i);
  if (!match) return undefined;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : undefined;
}

export function sanitizeHordeDimension(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(256, Math.min(1024, Math.round(n / 64) * 64));
  return clamped;
}

export function sanitizeHordeJobId(rawId: string): string {
  const clean = rawId.trim();
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(clean)) {
    throw new Error('Invalid AI Horde job identifier.');
  }
  return clean;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h === '::1' || h === '::' || h === '0.0.0.0' || h.endsWith('.local')) {
    return true;
  }
  const normalized = h.startsWith('::ffff:') ? h.slice(7) : h;
  if (/^127\./.test(normalized)) return true;
  if (/^10\./.test(normalized)) return true;
  if (/^192\.168\./.test(normalized)) return true;
  if (/^169\.254\./.test(normalized)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(normalized)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(h) || /^fe80:/i.test(h)) return true;
  return false;
}

const ALLOWED_HORDE_IMAGE_HOST_SUFFIXES = [
  '.r2.cloudflarestorage.com',
  '.aihorde.net',
  '.stablehorde.net',
  '.dbzer0.com',
  'aihorde.net',
  'stablehorde.net',
];

export function isAllowedHordeImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (isPrivateOrLoopbackHost(host)) return false;
    return ALLOWED_HORDE_IMAGE_HOST_SUFFIXES.some((suffix) =>
      suffix.startsWith('.') ? host.endsWith(suffix) : host === suffix,
    );
  } catch {
    return false;
  }
}

export function isAllowedExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (isPrivateOrLoopbackHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

const NSFW_MODEL_PATTERN = /\b(nsfw|hentai|porn|xxx|erotic|furry|yiff|explicit|lewd)\b/i;
const INCOMPATIBLE_T2I_PATTERN = /\b(inpainting|inpaint|pix2pix|controlnet|depth|upscal|outpaint)\b/i;
const SDXL_LIKE_PATTERN = /\b(sdxl|xl|flux|pony|turbo|krea|z-image)\b/i;

const ALLOWED_SAMPLERS = new Set([
  'k_euler',
  'k_euler_a',
  'k_dpm_2_a',
  'k_dpm_2',
  'k_heun',
  'k_lms',
  'k_dpm_fast',
  'k_dpm_adaptive',
  'k_dpmpp_2s_a',
  'k_dpmpp_2m',
  'k_dpmpp_sde',
  'dpmsolver',
  'DDIM',
]);

function hordeHeaders(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    apikey: apiKey,
    'Client-Agent': AI_HORDE_CLIENT_AGENT,
  };
}

function buildFinalPrompt(prompt: string, style?: string, negativePrompt?: string): string {
  const cleanPrompt = prompt.trim();
  const cleanStyle = style?.trim();
  const styled =
    cleanStyle && cleanStyle.toLowerCase() !== 'none' && !cleanPrompt.toLowerCase().includes(cleanStyle.toLowerCase())
      ? `${cleanPrompt}, ${cleanStyle}`
      : cleanPrompt;
  const cleanNeg = negativePrompt?.trim() || 'blurry, low quality, watermark, signature, distorted anatomy';
  return `${styled} ### ${cleanNeg}`;
}

function parseHordeError(rawText: string, status: number): AiHordeError {
  let upstreamMsg = '';
  let rc = '';
  try {
    const parsed = JSON.parse(rawText) as { message?: string; rc?: string };
    if (parsed.message) upstreamMsg = redactApiSecrets(parsed.message);
    if (parsed.rc) rc = String(parsed.rc);
  } catch {
    // plain text
  }

  const isKudosError =
    rc === 'KudosUpfront' ||
    /requires?\s+[0-9.]+\s+kudos|kudosupfront|insufficient\s+kudos|not enough kudos/i.test(upstreamMsg);

  if (isKudosError) {
    const requiredKudos = extractRequiredKudos(upstreamMsg);
    const friendly =
      upstreamMsg ||
      'AI Horde rejected this request because its resolution or sampler budget exceeded the free anonymous allowance.';
    return new AiHordeError(friendly, {
      code: 'INSUFFICIENT_KUDOS',
      httpStatus: 422,
      requiredKudos,
      suggestedConfig: { ...AI_HORDE_FREE_PRESET },
    });
  }

  if (status === 429 || rc === 'TooManyRequests') {
    return new AiHordeError(
      upstreamMsg || 'AI Horde is busy right now (rate limit reached). Wait a few seconds and try again.',
      { code: 'RATE_LIMIT', httpStatus: 429 },
    );
  }

  if (status === 401 || status === 403 || rc === 'InvalidAPIKey') {
    return new AiHordeError(
      upstreamMsg ||
        'AI Horde rejected the API key. Switch to free anonymous access or re-verify your key in Provider Settings.',
      { code: 'AUTH_ERROR', httpStatus: 401 },
    );
  }

  if (status === 503 || status === 502 || status === 504) {
    return new AiHordeError(
      upstreamMsg || 'AI Horde is temporarily unavailable. Please retry shortly.',
      { code: 'UPSTREAM_UNAVAILABLE', httpStatus: 503 },
    );
  }

  if (rc === 'NoWorkersAvailable' || /no.*worker/i.test(upstreamMsg)) {
    return new AiHordeError(
      upstreamMsg || 'No active AI Horde workers are currently available for this request.',
      { code: 'NO_WORKERS', httpStatus: 422, suggestedConfig: { ...AI_HORDE_FREE_PRESET } },
    );
  }

  return new AiHordeError(
    upstreamMsg || (rc ? `AI Horde rejected the request (${rc}).` : `AI Horde returned HTTP ${status}.`),
    { code: 'INVALID_REQUEST', httpStatus: status >= 400 && status < 600 ? status : 400 },
  );
}

export function selectAutoModelsFromActive(models: AiHordeModelInfo[]): string[] | undefined {
  const active = models.filter((m) => m.count > 0 && !INCOMPATIBLE_T2I_PATTERN.test(m.name));
  if (active.length === 0) return undefined;
  // Prefer active non-SDXL SFW models with low queue ETA and healthy worker count
  const standard = active.filter((m) => !m.isSdxl && m.eta <= 600);
  const pool = standard.length > 0 ? standard : active;
  const ranked = [...pool].sort(
    (a, b) =>
      // Prefer models with >= 2 workers and realistic non-zero ETA over idle ghost workers
      Number(b.count >= 2) - Number(a.count >= 2) ||
      a.eta - b.eta ||
      b.count - a.count ||
      b.performance - a.performance,
  );
  const chosen = ranked.slice(0, 3).map((m) => m.name);
  return chosen.length > 0 ? chosen : undefined;
}

export async function getAiHordeModels(forceRefresh = false): Promise<AiHordeModelsResponse> {
  if (!forceRefresh && cachedModels && Date.now() - cachedModels.fetchedAt < MODEL_CACHE_TTL_MS) {
    return {
      models: cachedModels.items,
      live: cachedModels.live,
      totalWorkers: cachedModels.totalWorkers,
      fetchedAt: new Date(cachedModels.fetchedAt).toISOString(),
    };
  }

  try {
    const resp = await fetch(`${AI_HORDE_BASE_URL}/status/models?type=image`, {
      method: 'GET',
      headers: {
        'Client-Agent': AI_HORDE_CLIENT_AGENT,
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const raw = (await resp.json()) as Array<{
      name?: string;
      count?: number;
      queued?: number;
      eta?: number;
      performance?: number;
      type?: string;
    }>;
    const filtered: AiHordeModelInfo[] = (Array.isArray(raw) ? raw : [])
      .filter((m) => {
        if (typeof m.name !== 'string' || m.name.trim().length === 0) return false;
        if (m.type && m.type !== 'image') return false;
        if (Number(m.count) <= 0) return false;
        if (NSFW_MODEL_PATTERN.test(m.name)) return false;
        if (INCOMPATIBLE_T2I_PATTERN.test(m.name)) return false;
        return true;
      })
      .map((m) => {
        const name = String(m.name).trim();
        return {
          name,
          count: Math.max(0, Number(m.count) || 0),
          queued: Math.max(0, Number(m.queued) || 0),
          eta: Math.max(0, Math.round(Number(m.eta) || 0)),
          performance: Number(m.performance) || 0,
          recommendedSampler: getRecommendedSamplerForModel(name),
          isSdxl: SDXL_LIKE_PATTERN.test(name),
        };
      })
      .sort((a, b) => b.count - a.count || a.eta - b.eta)
      .slice(0, 40);

    const totalWorkers = filtered.reduce((acc, m) => acc + m.count, 0);
    cachedModels = {
      items: filtered,
      totalWorkers,
      fetchedAt: Date.now(),
      live: true,
    };
    return {
      models: filtered,
      live: true,
      totalWorkers,
      fetchedAt: new Date(cachedModels.fetchedAt).toISOString(),
    };
  } catch {
    // Do NOT fabricate offline fallback models — report live: false truthfully
    const staleItems = cachedModels?.items || [];
    const staleWorkers = cachedModels?.totalWorkers || 0;
    return {
      models: staleItems,
      live: false,
      totalWorkers: staleWorkers,
      fetchedAt: new Date(cachedModels?.fetchedAt || Date.now()).toISOString(),
    };
  }
}

export async function submitAiHordeJob(
  uid: string,
  input: AiHordeSubmitInput,
): Promise<{
  id: string;
  usesAnonymous: boolean;
  model: string;
  width: number;
  height: number;
  steps: number;
  samplerName: string;
  allowDowngrade: boolean;
  message?: string;
  quota: AiHordeQuotaInfo;
}> {
  pruneOldJobs();
  const { apiKey, usesAnonymous } = resolveAiHordeApiKey(uid);
  const quotaBefore = getAiHordeQuota(uid);

  if (usesAnonymous && quotaBefore.remaining <= 0) {
    throw new AiHordeError(
      `Daily free image allowance reached (${quotaBefore.used}/${quotaBefore.limit}). Try again tomorrow (UTC) or add an optional AI Horde key in Provider Settings.`,
      { code: 'QUOTA_EXCEEDED', httpStatus: 429 },
    );
  }

  const defaults = mapAspectRatioToHordeSize(input.aspectRatio);
  const width = input.width ? sanitizeHordeDimension(input.width, defaults.width) : defaults.width;
  const height = input.height ? sanitizeHordeDimension(input.height, defaults.height) : defaults.height;
  // Free-tier defaults: 20 sampling steps, single image (n: 1), compatible first-order sampler
  const maxSteps = usesAnonymous ? 30 : 50;
  const steps = Math.max(10, Math.min(maxSteps, Math.round(Number(input.steps) || FREE_DEFAULT_STEPS)));
  const cfgScale = Math.max(1, Math.min(20, Number(input.cfgScale) || 7));
  const requestedModel = input.model?.trim();
  const isAutoModel = !requestedModel || requestedModel === 'auto' || requestedModel === 'aihorde-auto';

  // Validate explicit model choice against live active workers when cache is populated
  if (!isAutoModel && cachedModels && cachedModels.live) {
    const match = cachedModels.items.find((m) => m.name === requestedModel);
    if (!match || match.count <= 0) {
      throw new AiHordeError(
        `No active AI Horde workers are currently running "${requestedModel}". Switch to Auto or pick an active model.`,
        {
          code: 'NO_WORKERS',
          httpStatus: 422,
          suggestedConfig: { ...AI_HORDE_FREE_PRESET },
        },
      );
    }
  }

  const models = !isAutoModel
    ? [requestedModel]
    : cachedModels?.live
      ? selectAutoModelsFromActive(cachedModels.items)
      : undefined;

  const recommendedSampler = getRecommendedSamplerForModel(models?.[0]);
  const samplerName =
    input.samplerName && ALLOWED_SAMPLERS.has(input.samplerName)
      ? input.samplerName
      : recommendedSampler;
  const allowDowngrade = input.allowDowngrade !== false;

  const params: Record<string, unknown> = {
    sampler_name: samplerName,
    cfg_scale: cfgScale,
    width,
    height,
    steps,
    n: 1,
  };
  if (input.seed && input.seed.trim()) {
    params.seed = input.seed.trim().slice(0, 32);
  }

  const payload: Record<string, unknown> = {
    prompt: buildFinalPrompt(input.prompt, input.style, input.negativePrompt),
    params,
    nsfw: false,
    censor_nsfw: true,
    trusted_workers: false,
    slow_workers: true,
    r2: true,
    shared: false,
    allow_downgrade: allowDowngrade,
    ...(input.dryRun ? { dry_run: true } : {}),
    ...(models ? { models } : {}),
  };

  const resp = await fetch(`${AI_HORDE_BASE_URL}/generate/async`, {
    method: 'POST',
    headers: hordeHeaders(apiKey),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });

  const rawText = await resp.text();
  if (!resp.ok) {
    throw parseHordeError(rawText, resp.status);
  }

  const parsed = JSON.parse(rawText) as { id?: string; message?: string };
  if (input.dryRun) {
    return {
      id: 'dry-run',
      usesAnonymous,
      model: models?.[0] || 'auto',
      width,
      height,
      steps,
      samplerName,
      allowDowngrade,
      message: parsed.message,
      quota: getAiHordeQuota(uid),
    };
  }
  if (!parsed.id) {
    throw new AiHordeError('AI Horde did not return a job ID.', {
      code: 'UPSTREAM_UNAVAILABLE',
      httpStatus: 502,
    });
  }

  const jobId = sanitizeHordeJobId(parsed.id);
  const chosenModel = models?.[0] || 'auto';
  trackedJobs.set(jobId, {
    id: jobId,
    uid,
    usesAnonymous,
    apiKeyUsed: apiKey,
    counted: false,
    model: chosenModel,
    prompt: input.prompt.trim().slice(0, 400),
    createdAt: Date.now(),
  });

  return {
    id: jobId,
    usesAnonymous,
    model: chosenModel,
    width,
    height,
    steps,
    samplerName,
    allowDowngrade,
    message: parsed.message,
    quota: getAiHordeQuota(uid),
  };
}

function getOwnedJob(uid: string, rawJobId: string): TrackedJob {
  const id = sanitizeHordeJobId(rawJobId);
  const job = trackedJobs.get(id);
  if (!job || job.uid !== uid) {
    throw new Error('Generation job not found or belongs to another user session.');
  }
  return job;
}

export async function checkAiHordeJob(uid: string, rawJobId: string): Promise<AiHordeCheckResult> {
  const job = getOwnedJob(uid, rawJobId);
  const resp = await fetch(`${AI_HORDE_BASE_URL}/generate/check/${encodeURIComponent(job.id)}`, {
    method: 'GET',
    headers: {
      'Client-Agent': AI_HORDE_CLIENT_AGENT,
      apikey: job.apiKeyUsed,
    },
    signal: AbortSignal.timeout(15_000),
  });

  const rawText = await resp.text();
  if (!resp.ok) {
    throw parseHordeError(rawText, resp.status);
  }
  const data = JSON.parse(rawText) as {
    done?: boolean;
    faulted?: boolean;
    waiting?: number;
    processing?: number;
    restarted?: number;
    finished?: number;
    queue_position?: number;
    wait_time?: number;
    is_possible?: boolean;
  };

  return {
    id: job.id,
    done: Boolean(data.done),
    faulted: Boolean(data.faulted),
    waiting: Math.max(0, Number(data.waiting) || 0),
    processing: Math.max(0, Number(data.processing) || 0),
    restarted: Math.max(0, Number(data.restarted) || 0),
    finished: Math.max(0, Number(data.finished) || 0),
    queuePosition: typeof data.queue_position === 'number' ? data.queue_position : null,
    waitTimeSec: typeof data.wait_time === 'number' ? Math.max(0, data.wait_time) : null,
    isPossible: data.is_possible !== false,
    usesAnonymous: job.usesAnonymous,
    quota: getAiHordeQuota(uid),
  };
}

export async function getAiHordeJobStatus(uid: string, rawJobId: string): Promise<AiHordeStatusResult> {
  const job = getOwnedJob(uid, rawJobId);
  const resp = await fetch(`${AI_HORDE_BASE_URL}/generate/status/${encodeURIComponent(job.id)}`, {
    method: 'GET',
    headers: {
      'Client-Agent': AI_HORDE_CLIENT_AGENT,
      apikey: job.apiKeyUsed,
    },
    signal: AbortSignal.timeout(20_000),
  });

  const rawText = await resp.text();
  if (!resp.ok) {
    throw parseHordeError(rawText, resp.status);
  }
  const data = JSON.parse(rawText) as {
    done?: boolean;
    faulted?: boolean;
    waiting?: number;
    processing?: number;
    restarted?: number;
    finished?: number;
    queue_position?: number;
    wait_time?: number;
    is_possible?: boolean;
    message?: string;
    generations?: Array<{
      img?: string;
      seed?: string | number;
      model?: string;
      worker_name?: string;
      censored?: boolean;
    }>;
  };

  const generations: AiHordeGenerationItem[] = (Array.isArray(data.generations) ? data.generations : [])
    .filter((g) => typeof g.img === 'string' && g.img.length > 0)
    .map((g) => {
      const rawImg = String(g.img);
      const isHttps = rawImg.startsWith('https://');
      const img = isHttps
        ? rawImg
        : rawImg.startsWith('data:image/')
          ? rawImg
          : `data:image/webp;base64,${rawImg}`;
      return {
        img,
        seed: String(g.seed ?? ''),
        model: String(g.model ?? job.model),
        workerName: g.worker_name ? String(g.worker_name) : undefined,
        censored: Boolean(g.censored),
        isDataUrl: !isHttps,
      };
    });

  // Charge anonymous daily quota ONLY once on a completed, uncensored, non-faulted output
  let quota = getAiHordeQuota(uid);
  const hasUsableImage = generations.some((g) => !g.censored);
  if (job.usesAnonymous && !job.counted && data.done && !data.faulted && hasUsableImage) {
    job.counted = true;
    quota = incrementAnonymousUsage(uid);
  }

  return {
    id: job.id,
    done: Boolean(data.done),
    faulted: Boolean(data.faulted),
    waiting: Math.max(0, Number(data.waiting) || 0),
    processing: Math.max(0, Number(data.processing) || 0),
    restarted: Math.max(0, Number(data.restarted) || 0),
    finished: Math.max(0, Number(data.finished) || 0),
    queuePosition: typeof data.queue_position === 'number' ? data.queue_position : null,
    waitTimeSec: typeof data.wait_time === 'number' ? Math.max(0, data.wait_time) : null,
    isPossible: data.is_possible !== false,
    usesAnonymous: job.usesAnonymous,
    quota,
    generations,
    message: data.message ? redactApiSecrets(data.message) : undefined,
  };
}

export async function cancelAiHordeJob(uid: string, rawJobId: string): Promise<{ ok: boolean; quota: AiHordeQuotaInfo }> {
  const job = getOwnedJob(uid, rawJobId);
  try {
    await fetch(`${AI_HORDE_BASE_URL}/generate/status/${encodeURIComponent(job.id)}`, {
      method: 'DELETE',
      headers: {
        'Client-Agent': AI_HORDE_CLIENT_AGENT,
        apikey: job.apiKeyUsed,
      },
      signal: AbortSignal.timeout(12_000),
    });
  } finally {
    trackedJobs.delete(job.id);
  }
  return { ok: true, quota: getAiHordeQuota(uid) };
}

export async function fetchAiHordeImageAsDataUrl(
  uid: string,
  imageUrl: string,
): Promise<{ dataUrl: string; mimeType: string }> {
  // Require authenticated user
  if (!uid) {
    throw new Error('Authentication required.');
  }
  if (!isAllowedHordeImageUrl(imageUrl)) {
    throw new Error('Image URL host is not an allowlisted AI Horde storage domain.');
  }

  const resp = await fetch(imageUrl, {
    method: 'GET',
    headers: { 'Client-Agent': AI_HORDE_CLIENT_AGENT },
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) {
    throw new Error(`Could not download generated image (HTTP ${resp.status}).`);
  }
  const contentType = (resp.headers.get('content-type') || 'image/webp').split(';')[0].trim().toLowerCase();
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
    throw new Error('Generated asset did not return a supported image format.');
  }
  const arr = await resp.arrayBuffer();
  if (arr.byteLength === 0 || arr.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('Generated image exceeded the maximum allowed size (10 MB).');
  }
  const base64 = Buffer.from(arr).toString('base64');
  return {
    dataUrl: `data:${contentType};base64,${base64}`,
    mimeType: contentType,
  };
}

export function resetAiHordeStateForTests(): void {
  dailyUsage.clear();
  trackedJobs.clear();
  cachedModels = null;
  dailyFreeLimit = DEFAULT_DAILY_FREE_LIMIT;
}
