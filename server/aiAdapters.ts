import { GoogleGenAI } from '@google/genai';
import {
  SCENE_MAX_DURATION_SEC,
  SCENE_MIN_DURATION_SEC,
  STORY_BATCH_SIZE,
  VIDEO_MAX_SCENES,
} from '../shared/studioLimits.ts';
import { findModel, findProvider, type ProviderId } from './modelRegistry.ts';
import { getVaultCredentials, redactApiSecrets } from './keyVault.ts';
import {
  estimateCloudflareNeurons,
  recordProviderUsage,
  type QuotaSnapshot,
} from './usageTracker.ts';

// Lazy-initialized default Gemini clients (avoids stderr warnings/errors before GEMINI_API_KEY is configured)
let cachedDefaultGeminiAi: GoogleGenAI | null = null;
let cachedDefaultAudioAi: GoogleGenAI | null = null;

function getDefaultGeminiClient(v1beta: boolean): GoogleGenAI {
  if (v1beta) {
    if (!cachedDefaultAudioAi) {
      cachedDefaultAudioAi = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY,
        apiVersion: 'v1beta',
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
    }
    return cachedDefaultAudioAi;
  }
  if (!cachedDefaultGeminiAi) {
    cachedDefaultGeminiAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedDefaultGeminiAi;
}

// Strict allowlisted HTTPS chat-completion endpoints for OpenAI-compatible providers
const OPENAI_COMPAT_ENDPOINTS: Partial<Record<ProviderId, string>> = {
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  mistral: 'https://api.mistral.ai/v1/chat/completions',
  zai: 'https://api.z.ai/api/paas/v4/chat/completions',
  pollinations: 'https://gen.pollinations.ai/v1/chat/completions',
  github: 'https://models.github.ai/inference/chat/completions',
  huggingface: 'https://router.huggingface.co/v1/chat/completions',
};

function getGeminiClientForUser(
  uid: string,
  allowPlatformDefault: boolean,
  v1beta = false,
): {
  client: GoogleGenAI;
  usedByok: boolean;
} {
  const creds = getVaultCredentials(uid, 'gemini');
  if (creds && creds.verified) {
    return {
      client: new GoogleGenAI({
        apiKey: creds.apiKey,
        ...(v1beta ? { apiVersion: 'v1beta' } : {}),
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      }),
      usedByok: true,
    };
  }
  if (!allowPlatformDefault) {
    throw new Error(
      'This model requires your own verified Google AI Studio API key in the API Key Vault.',
    );
  }
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('Server Gemini key is not configured. Add your own Google AI Studio key in API Key Vault.');
  }
  return { client: getDefaultGeminiClient(v1beta), usedByok: false };
}

function safeParseJsonObject<T>(raw: string, providerLabel: string): T {
  let clean = raw.trim();
  if (clean.startsWith('```')) {
    clean = clean.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  try {
    return JSON.parse(clean) as T;
  } catch {
    const start = clean.indexOf('{');
    const end = clean.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(clean.slice(start, end + 1)) as T;
      } catch {
        // Fall through
      }
    }
    throw new Error(`${providerLabel} returned text that could not be parsed as valid JSON. Try another model or retry.`);
  }
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function formatUpstreamError(provider: ProviderId, status: number, errBody: string, headers: Headers): string {
  const label = findProvider(provider)?.name || provider;
  const safeBody = redactApiSecrets(errBody).replace(/\s+/g, ' ').slice(0, 220);
  if (status === 429) {
    const retry = headers.get('retry-after');
    return `${label} rate limit reached (HTTP 429)${retry ? ` — retry after ${retry}s` : ''}. Try another free provider or wait briefly.`;
  }
  if (status === 401 || status === 403) {
    return `${label} rejected your API key (HTTP ${status}). Verify your key in API Key Vault.`;
  }
  return `${label} error (${status}): ${safeBody || 'Upstream request failed'}`;
}

async function callOpenAICompatibleChat(
  uid: string,
  provider: ProviderId,
  model: string,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  opts: { maxTokens?: number; jsonMode?: boolean } = {},
): Promise<{ content: string; usedByok: boolean; quota: QuotaSnapshot }> {
  const endpoint = OPENAI_COMPAT_ENDPOINTS[provider];
  if (!endpoint) {
    throw new Error(`Provider "${provider}" does not support OpenAI-compatible chat.`);
  }
  const meta = findProvider(provider)!;
  const creds = getVaultCredentials(uid, provider);
  const allowAnon = Boolean(meta.optionalKey);
  if (!allowAnon && (!creds || !creds.verified)) {
    throw new Error(`Connect and verify your ${meta.name} API key in API Key Vault (or click Connect Key) to use this model.`);
  }
  const usedByok = Boolean(creds && creds.verified);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (usedByok && creds) {
    headers.Authorization = `Bearer ${creds.apiKey}`;
  }
  if (provider === 'openrouter') {
    headers['X-Title'] = 'StoryFrame AI';
    if (process.env.APP_URL) {
      headers['HTTP-Referer'] = process.env.APP_URL;
    }
  }

  const body: Record<string, unknown> = {
    model,
    messages,
    max_tokens: opts.maxTokens ?? 3200,
  };
  if (opts.jsonMode && provider !== 'huggingface' && provider !== 'pollinations') {
    body.response_format = { type: 'json_object' };
  }

  let resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });

  // Fallback once without response_format if a specific free model rejects json_object mode
  if (!resp.ok && resp.status === 400 && body.response_format) {
    delete body.response_format;
    resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    let errCode: string | undefined;
    if (provider === 'zai') {
      const codeMatch = errText.match(/"code"\s*:\s*"?(1302|1308)"?/);
      errCode = codeMatch?.[1];
    }
    recordProviderUsage(uid, provider, model, {
      headers: resp.headers,
      status: resp.status,
      errorCode: errCode,
    });
    throw new Error(formatUpstreamError(provider, resp.status, errText, resp.headers));
  }

  const data = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    usage?: { total_tokens?: number; prompt_tokens?: number; completion_tokens?: number };
    error?: { code?: string | number; message?: string };
  };

  if (data.error?.message) {
    const errCode = data.error.code !== undefined ? String(data.error.code) : undefined;
    recordProviderUsage(uid, provider, model, { headers: resp.headers, status: 429, errorCode: errCode });
    throw new Error(`${meta.name}: ${redactApiSecrets(data.error.message)}`);
  }

  const rawContent = data.choices?.[0]?.message?.content;
  const content = Array.isArray(rawContent)
    ? rawContent.map((p) => p.text || '').join('').trim()
    : (rawContent || '').trim();

  if (!content) {
    throw new Error(`${meta.name} returned an empty response. Try again or pick another model.`);
  }

  const inputChars = messages.reduce((sum, m) => sum + m.content.length, 0);
  const tokensUsed =
    data.usage?.total_tokens ??
    ((data.usage?.prompt_tokens || estimateTokens('x'.repeat(inputChars))) +
      (data.usage?.completion_tokens || estimateTokens(content)));

  const quota = recordProviderUsage(uid, provider, model, {
    headers: resp.headers,
    status: resp.status,
    tokensUsed,
  });

  return { content, usedByok, quota };
}

async function callCohereChat(
  uid: string,
  model: string,
  system: string,
  user: string,
  maxTokens = 3200,
): Promise<{ content: string; usedByok: boolean; quota: QuotaSnapshot }> {
  const creds = getVaultCredentials(uid, 'cohere');
  if (!creds || !creds.verified) {
    throw new Error('Connect and verify your Cohere API key in API Key Vault to use this model.');
  }
  const resp = await fetch('https://api.cohere.com/v2/chat', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${creds.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      max_tokens: maxTokens,
    }),
    signal: AbortSignal.timeout(90_000),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    recordProviderUsage(uid, 'cohere', model, { headers: resp.headers, status: resp.status });
    throw new Error(formatUpstreamError('cohere', resp.status, errText, resp.headers));
  }

  const data = (await resp.json()) as {
    message?: { content?: Array<{ type?: string; text?: string }> };
    usage?: { tokens?: { input_tokens?: number; output_tokens?: number } };
  };

  const content =
    data.message?.content?.map((c) => c.text || '').join('').trim() || '';
  if (!content) {
    throw new Error('Cohere returned an empty response.');
  }
  const tokensUsed =
    (data.usage?.tokens?.input_tokens || estimateTokens(system + user)) +
    (data.usage?.tokens?.output_tokens || estimateTokens(content));

  const quota = recordProviderUsage(uid, 'cohere', model, {
    headers: resp.headers,
    status: resp.status,
    tokensUsed,
  });

  return { content, usedByok: true, quota };
}

async function callCloudflareChat(
  uid: string,
  model: string,
  system: string,
  user: string,
  maxTokens = 3000,
): Promise<{ content: string; usedByok: boolean; quota: QuotaSnapshot }> {
  const creds = getVaultCredentials(uid, 'cloudflare');
  if (!creds || !creds.verified || !creds.accountId) {
    throw new Error('Connect and verify your Cloudflare Account ID & API token in API Key Vault.');
  }
  const resp = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.accountId)}/ai/run/${model}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: maxTokens,
      }),
      signal: AbortSignal.timeout(90_000),
    },
  );
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    recordProviderUsage(uid, 'cloudflare', model, { headers: resp.headers, status: resp.status });
    throw new Error(formatUpstreamError('cloudflare', resp.status, errText, resp.headers));
  }
  const data = (await resp.json()) as {
    result?: { response?: string | Record<string, unknown> };
  };
  const rawResp = data.result?.response;
  const content = typeof rawResp === 'string' ? rawResp.trim() : rawResp ? JSON.stringify(rawResp) : '';
  if (!content) {
    throw new Error('Cloudflare Workers AI returned an empty response.');
  }
  const totalTokens = estimateTokens(system + user + content);
  const neurons = estimateCloudflareNeurons('text', model, totalTokens);
  const quota = recordProviderUsage(uid, 'cloudflare', model, {
    headers: resp.headers,
    status: resp.status,
    tokensUsed: totalTokens,
    estimatedNeurons: neurons,
  });
  return { content, usedByok: true, quota };
}

export function detectServerImageMime(
  buf: Buffer,
): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (buf.length < 12) return null;
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export async function runImageOcr(
  uid: string,
  base64Data: string,
  mimeType: string,
): Promise<{ text: string; provider: ProviderId; model: string; quota: QuotaSnapshot }> {
  const allowedMimes = ['image/png', 'image/jpeg', 'image/webp'];
  if (!allowedMimes.includes(mimeType)) {
    throw new Error('Unsupported image format for OCR. Use PNG, JPEG, or WebP.');
  }
  const headerBuf = Buffer.from(base64Data.slice(0, 32), 'base64');
  const detected = detectServerImageMime(headerBuf);
  if (!detected || detected !== mimeType) {
    throw new Error('Uploaded file bytes do not match a valid PNG, JPEG, or WebP image.');
  }
  const { client } = getGeminiClientForUser(uid, true, false);
  const interaction = await client.interactions.create({
    model: 'gemini-helium',
    input: [
      { type: 'image', mime_type: mimeType, data: base64Data },
      {
        type: 'text',
        text: 'Extract all readable text from this image accurately, preserving paragraphs and headings. Do not invent or summarize.',
      },
    ],
    store: false,
  });

  const text = interaction.output_text?.trim() || '';
  if (!text) {
    throw new Error('No readable text could be extracted from the uploaded image.');
  }
  const quota = recordProviderUsage(uid, 'gemini', 'gemini-helium', {
    tokensUsed: estimateTokens(text) + 300,
  });
  return { text, provider: 'gemini', model: 'gemini-helium', quota };
}

export interface StoryGenerationParams {
  idea?: string;
  sourceText?: string;
  fidelity?: 'faithful' | 'creative';
  style: string;
  length: 'Short' | 'Medium' | 'Long' | 'Epic' | 'Custom';
  customWordCount?: number;
  audience: string;
  language: string;
  tone: string;
  sceneCount: number;
  characterCount: number;
  narrationStyle: string;
  mainCharacter?: string;
  setting?: string;
  desiredEnding?: string;
  additionalInstructions?: string;
  provider: ProviderId;
  model: string;
}

export interface AppendStoryScenesParams {
  title: string;
  summary: string;
  setting?: string;
  characters: Array<{ name: string; role: string; visualDescription: string }>;
  beginning?: string;
  mainEvents?: string;
  climax?: string;
  ending?: string;
  existingScenes: Array<{
    sceneNumber: number;
    title: string;
    location?: string;
    description?: string;
    narration?: string;
  }>;
  additionalCount: number;
  direction?: string;
  style: string;
  tone: string;
  audience: string;
  language: string;
  narrationStyle: string;
  provider: ProviderId;
  model: string;
}

export interface GeneratedStoryResult {
  title: string;
  summary: string;
  setting: string;
  characters: Array<{ name: string; role: string; visualDescription: string }>;
  beginning: string;
  mainEvents: string;
  climax: string;
  ending: string;
  storyBody: string;
  narrationScript: string;
  scenes: Array<{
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
  }>;
  providerMeta: {
    provider: ProviderId;
    model: string;
    usedByok: boolean;
  };
  quota: QuotaSnapshot;
}

const STORY_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    summary: { type: 'string' },
    setting: { type: 'string' },
    characters: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          role: { type: 'string' },
          visualDescription: { type: 'string' },
        },
        required: ['name', 'role', 'visualDescription'],
      },
    },
    beginning: { type: 'string' },
    mainEvents: { type: 'string' },
    climax: { type: 'string' },
    ending: { type: 'string' },
    storyBody: { type: 'string' },
    narrationScript: { type: 'string' },
    scenes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          sceneNumber: { type: 'integer' },
          title: { type: 'string' },
          description: { type: 'string' },
          characters: { type: 'array', items: { type: 'string' } },
          location: { type: 'string' },
          cameraAngle: { type: 'string' },
          visualComposition: { type: 'string' },
          dialogue: { type: 'string' },
          narration: { type: 'string' },
          imagePrompt: { type: 'string' },
          durationSec: { type: 'integer' },
        },
        required: [
          'sceneNumber',
          'title',
          'description',
          'characters',
          'location',
          'cameraAngle',
          'visualComposition',
          'dialogue',
          'narration',
          'imagePrompt',
          'durationSec',
        ],
      },
    },
  },
  required: [
    'title',
    'summary',
    'setting',
    'characters',
    'beginning',
    'mainEvents',
    'climax',
    'ending',
    'storyBody',
    'narrationScript',
    'scenes',
  ],
};

const STORY_BATCH_SCENES_SCHEMA = {
  type: 'object',
  properties: {
    storyContinuation: { type: 'string' },
    scenes: STORY_JSON_SCHEMA.properties.scenes,
  },
  required: ['scenes'],
};

export interface StoryBatchRange {
  batchIndex: number;
  totalBatches: number;
  startScene: number;
  endScene: number;
  count: number;
}

export function planStorySceneBatches(
  totalScenes: number,
  batchSize = STORY_BATCH_SIZE,
): StoryBatchRange[] {
  const safeTotal = Math.max(1, Math.min(VIDEO_MAX_SCENES, Math.round(totalScenes)));
  const safeBatch = Math.max(4, Math.min(20, Math.round(batchSize)));
  const totalBatches = Math.max(1, Math.ceil(safeTotal / safeBatch));
  const ranges: StoryBatchRange[] = [];
  for (let i = 0; i < totalBatches; i++) {
    const startScene = i * safeBatch + 1;
    const endScene = Math.min(safeTotal, startScene + safeBatch - 1);
    ranges.push({
      batchIndex: i + 1,
      totalBatches,
      startScene,
      endScene,
      count: endScene - startScene + 1,
    });
  }
  return ranges;
}

export function getStoryPacingBreakdown(totalScenes: number): {
  beginningEnd: number;
  risingEnd: number;
  climaxEnd: number;
  endingEnd: number;
  summaryText: string;
} {
  const n = Math.max(2, Math.min(VIDEO_MAX_SCENES, Math.round(totalScenes)));
  const beginningEnd = Math.max(1, Math.round(n * 0.2));
  const risingEnd = Math.max(beginningEnd + 1, Math.round(n * 0.6));
  const climaxEnd = Math.max(risingEnd, Math.min(n - 1, Math.round(n * 0.85)));
  const endingEnd = n;
  return {
    beginningEnd,
    risingEnd,
    climaxEnd,
    endingEnd,
    summaryText: `Act I Setup: Scenes 1-${beginningEnd}; Act II Rising Action: Scenes ${beginningEnd + 1}-${risingEnd}; Act III Climax: Scenes ${risingEnd + 1}-${climaxEnd}; Act IV Resolution: Scenes ${climaxEnd + 1}-${endingEnd}.`,
  };
}

function getTargetWordCount(params: StoryGenerationParams): number {
  if (params.length === 'Short') return Math.max(450, params.sceneCount * 55);
  if (params.length === 'Medium') return Math.max(900, params.sceneCount * 75);
  if (params.length === 'Long') return Math.max(1600, params.sceneCount * 95);
  if (params.length === 'Epic') return Math.max(2800, params.sceneCount * 115);
  return Math.min(8000, Math.max(200, params.customWordCount || Math.max(700, params.sceneCount * 75)));
}

function buildStoryPrompts(
  params: StoryGenerationParams,
  batch?: StoryBatchRange,
): { system: string; user: string } {
  const targetWords = getTargetWordCount(params);
  const pacing = getStoryPacingBreakdown(params.sceneCount);
  const batchCount = batch ? batch.count : params.sceneCount;
  const batchRangeNote = batch && batch.totalBatches > 1
    ? `This is Part 1 of ${batch.totalBatches} for a ${params.sceneCount}-scene story. Generate the full overarching story architecture (title, summary, setting, characters, beginning, mainEvents, climax, ending, opening prose) AND produce ONLY scenes ${batch.startScene} through ${batch.endScene} (${batchCount} scenes in total in the "scenes" array, numbered ${batch.startScene}..${batch.endScene}). Follow this overall pacing plan: ${pacing.summaryText}`
    : `Produce exactly ${params.sceneCount} well-paced scenes following this arc (${pacing.summaryText}) and up to ${params.characterCount} distinct characters with consistent visual descriptions for illustration prompts.`;

  const fidelityInstruction =
    params.sourceText && params.fidelity === 'faithful'
      ? 'CRITICAL: Preserve the exact factual meaning, data, names, and chronology of the source document. Do NOT invent unsupported facts or fictionalize factual claims.'
      : 'Adapt the concept creatively with vivid storytelling while honoring the prompt intent.';

  const system = [
    'You are StoryFrame AI, a master story architect and visual director.',
    `Write in ${params.language}.`,
    `Style/Genre: ${params.style}. Tone: ${params.tone}. Target audience: ${params.audience}.`,
    `Narration style: ${params.narrationStyle}.`,
    `Target overall story scale: approximately ${targetWords} words across ${params.sceneCount} scenes and up to ${params.characterCount} distinct recurring characters with detailed visual descriptions.`,
    batchRangeNote,
    fidelityInstruction,
    'Every scene must have vivid narration, editable visual descriptions, smooth transition from the prior scene, realistic suggested durationSec (between 4 and 25 seconds per scene based on narration length), and a self-contained imagePrompt referencing character appearance.',
    'Return ONLY valid JSON strictly matching the schema keys: title, summary, setting, characters ([{name,role,visualDescription}]), beginning, mainEvents, climax, ending, storyBody, narrationScript, scenes ([{sceneNumber,title,description,characters,location,cameraAngle,visualComposition,dialogue,narration,imagePrompt,durationSec}]).',
  ].join(' ');

  const userParts = [
    params.idea ? `Story Idea / Prompt:\n${params.idea}` : '',
    params.mainCharacter ? `Main Character(s): ${params.mainCharacter}` : '',
    params.setting ? `Setting: ${params.setting}` : '',
    params.desiredEnding ? `Desired Ending: ${params.desiredEnding}` : '',
    params.additionalInstructions ? `Additional Instructions: ${params.additionalInstructions}` : '',
    params.sourceText ? `Source Document Content:\n${params.sourceText.slice(0, 48000)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return { system, user: userParts };
}

function normalizeSceneList(
  rawScenes: unknown,
  startNumber = 1,
): GeneratedStoryResult['scenes'] {
  if (!Array.isArray(rawScenes)) return [];
  return rawScenes.map((item, idx) => {
    const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const dur = Number(s.durationSec);
    return {
      sceneNumber: startNumber + idx,
      title: typeof s.title === 'string' && s.title.trim() ? s.title.trim() : `Scene ${startNumber + idx}`,
      description: typeof s.description === 'string' ? s.description : '',
      characters: Array.isArray(s.characters) ? s.characters.map((c) => String(c)) : [],
      location: typeof s.location === 'string' ? s.location : '',
      cameraAngle: typeof s.cameraAngle === 'string' && s.cameraAngle.trim() ? s.cameraAngle : 'Medium shot',
      visualComposition: typeof s.visualComposition === 'string' ? s.visualComposition : '',
      dialogue: typeof s.dialogue === 'string' ? s.dialogue : '',
      narration: typeof s.narration === 'string' ? s.narration : '',
      imagePrompt:
        typeof s.imagePrompt === 'string' && s.imagePrompt.trim()
          ? s.imagePrompt
          : typeof s.description === 'string'
            ? s.description
            : '',
      durationSec: Math.max(
        SCENE_MIN_DURATION_SEC,
        Math.min(Math.min(60, SCENE_MAX_DURATION_SEC), Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 8),
      ),
    };
  });
}

function normalizeStoryResult(
  parsed: Partial<Omit<GeneratedStoryResult, 'providerMeta' | 'quota'>>,
): Omit<GeneratedStoryResult, 'providerMeta' | 'quota'> {
  return {
    title: parsed.title || 'Untitled Story',
    summary: parsed.summary || '',
    setting: parsed.setting || '',
    characters: Array.isArray(parsed.characters) ? parsed.characters : [],
    beginning: parsed.beginning || '',
    mainEvents: parsed.mainEvents || '',
    climax: parsed.climax || '',
    ending: parsed.ending || '',
    storyBody: parsed.storyBody || [parsed.beginning, parsed.mainEvents, parsed.climax, parsed.ending].filter(Boolean).join('\n\n'),
    narrationScript: parsed.narrationScript || parsed.storyBody || '',
    scenes: normalizeSceneList(parsed.scenes, 1),
  };
}

async function runStructuredJsonWithProvider<T>(
  uid: string,
  provider: ProviderId,
  model: string,
  system: string,
  user: string,
  geminiSchema: Record<string, unknown>,
  maxTokens = 6500,
): Promise<{ parsed: T; usedByok: boolean; quota: QuotaSnapshot }> {
  const modelMeta = findModel(model, 'text', provider);
  if (!modelMeta) {
    throw new Error(`Model "${model}" is not supported for provider "${provider}".`);
  }

  if (provider === 'gemini') {
    const { client, usedByok } = getGeminiClientForUser(uid, !modelMeta.requiresUserKey, false);
    try {
      const interaction = await client.interactions.create({
        model,
        system_instruction: system,
        input: user,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: geminiSchema,
        },
      });
      const raw = interaction.output_text?.trim();
      if (!raw) {
        throw new Error('Google AI Studio returned an empty response. Please try again.');
      }
      const parsed = safeParseJsonObject<T>(raw, 'Google AI Studio');
      const quota = recordProviderUsage(uid, 'gemini', model, {
        tokensUsed: estimateTokens(system + user + raw),
      });
      return { parsed, usedByok, quota };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Story generation failed.';
      if (msg.includes('429') || msg.toLowerCase().includes('quota')) {
        recordProviderUsage(uid, 'gemini', model, { status: 429 });
      }
      throw new Error(redactApiSecrets(msg));
    }
  }

  if (provider === 'cohere') {
    const { content, usedByok, quota } = await callCohereChat(uid, model, system, user, maxTokens);
    return { parsed: safeParseJsonObject<T>(content, 'Cohere'), usedByok, quota };
  }

  if (provider === 'cloudflare') {
    const { content, usedByok, quota } = await callCloudflareChat(
      uid,
      model,
      system,
      user,
      Math.min(4096, maxTokens),
    );
    return { parsed: safeParseJsonObject<T>(content, 'Cloudflare Workers AI'), usedByok, quota };
  }

  const { content, usedByok, quota } = await callOpenAICompatibleChat(
    uid,
    provider,
    model,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { maxTokens, jsonMode: true },
  );
  const label = findProvider(provider)?.name || provider;
  return { parsed: safeParseJsonObject<T>(content, label), usedByok, quota };
}

function buildContinuationPrompts(opts: {
  title: string;
  summary: string;
  setting?: string;
  characters: Array<{ name: string; role: string; visualDescription: string }>;
  beginning?: string;
  mainEvents?: string;
  climax?: string;
  ending?: string;
  priorScenes: Array<{
    sceneNumber: number;
    title: string;
    location?: string;
    description?: string;
    narration?: string;
  }>;
  startScene: number;
  endScene: number;
  totalTargetScenes: number;
  style: string;
  tone: string;
  audience: string;
  language: string;
  narrationStyle: string;
  direction?: string;
  sourceText?: string;
  fidelity?: 'faithful' | 'creative';
}): { system: string; user: string } {
  const count = opts.endScene - opts.startScene + 1;
  const pacing = getStoryPacingBreakdown(opts.totalTargetScenes);
  const system = [
    'You are StoryFrame AI, a master story architect and visual director continuing a multi-scene storyboard.',
    `Write in ${opts.language}. Style/Genre: ${opts.style}. Tone: ${opts.tone}. Audience: ${opts.audience}. Narration style: ${opts.narrationStyle}.`,
    `Overall pacing guide: ${pacing.summaryText}`,
    `Produce ONLY scenes ${opts.startScene} through ${opts.endScene} (${count} scenes) of ${opts.totalTargetScenes} total scenes, numbered sequentially starting at sceneNumber ${opts.startScene}.`,
    'Maintain strict continuity with the story arc, recurring character appearances, visual style, and immediate transition from the preceding scene.',
    opts.sourceText && opts.fidelity === 'faithful'
      ? 'CRITICAL: Preserve factual accuracy from the source material without inventing unsupported claims.'
      : '',
    'Return ONLY valid JSON with keys: storyContinuation (optional prose paragraph(s) for this segment) and scenes ([{sceneNumber,title,description,characters,location,cameraAngle,visualComposition,dialogue,narration,imagePrompt,durationSec}]).',
  ]
    .filter(Boolean)
    .join(' ');

  const characterLines = opts.characters.length
    ? opts.characters
        .map((c) => `- ${c.name} (${c.role}): ${c.visualDescription}`)
        .join('\n')
    : 'None explicitly defined; stay consistent with established cast.';

  const recentContext = opts.priorScenes
    .slice(-3)
    .map(
      (s) =>
        `Scene ${s.sceneNumber} (${s.title}${s.location ? ` @ ${s.location}` : ''}): ${
          s.narration || s.description || ''
        }`.slice(0, 400),
    )
    .join('\n');

  const user = [
    `Story Title: ${opts.title}`,
    `Summary: ${opts.summary}`,
    opts.setting ? `Setting: ${opts.setting}` : '',
    `Characters & Visual Descriptions:\n${characterLines}`,
    `Story Arc:\nBeginning: ${opts.beginning || ''}\nMain Events: ${opts.mainEvents || ''}\nClimax: ${opts.climax || ''}\nEnding: ${opts.ending || ''}`,
    recentContext ? `Most Recent Prior Scenes (continue smoothly from here):\n${recentContext}` : '',
    opts.direction ? `Continuation Direction from Creator:\n${opts.direction}` : '',
    opts.sourceText ? `Source Material Excerpt:\n${opts.sourceText.slice(0, 24000)}` : '',
    `Generate scenes ${opts.startScene} to ${opts.endScene} (${count} scenes) now.`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return { system, user };
}

export async function generateStory(
  uid: string,
  params: StoryGenerationParams,
): Promise<GeneratedStoryResult> {
  const safeSceneCount = Math.max(2, Math.min(VIDEO_MAX_SCENES, Math.round(params.sceneCount)));
  const safeParams: StoryGenerationParams = { ...params, sceneCount: safeSceneCount };
  const batches = planStorySceneBatches(safeSceneCount, STORY_BATCH_SIZE);
  const firstBatch = batches[0];

  const { system, user } = buildStoryPrompts(safeParams, firstBatch);
  const firstResp = await runStructuredJsonWithProvider<
    Partial<Omit<GeneratedStoryResult, 'providerMeta' | 'quota'>>
  >(uid, safeParams.provider, safeParams.model, system, user, STORY_JSON_SCHEMA, 6500);

  const base = normalizeStoryResult(firstResp.parsed);
  let collectedScenes = base.scenes.slice(0, firstBatch.count).map((s, idx) => ({
    ...s,
    sceneNumber: idx + 1,
  }));
  const storyChunks = [base.storyBody].filter(Boolean);
  let lastQuota = firstResp.quota;
  const usedByok = firstResp.usedByok;

  for (let b = 1; b < batches.length; b++) {
    const batch = batches[b];
    const remainingNeeded = safeSceneCount - collectedScenes.length;
    if (remainingNeeded <= 0) break;
    const targetStart = collectedScenes.length + 1;
    const targetEnd = Math.min(safeSceneCount, targetStart + Math.min(batch.count, remainingNeeded) - 1);

    const contPrompts = buildContinuationPrompts({
      title: base.title,
      summary: base.summary,
      setting: base.setting,
      characters: base.characters,
      beginning: base.beginning,
      mainEvents: base.mainEvents,
      climax: base.climax,
      ending: base.ending,
      priorScenes: collectedScenes,
      startScene: targetStart,
      endScene: targetEnd,
      totalTargetScenes: safeSceneCount,
      style: safeParams.style,
      tone: safeParams.tone,
      audience: safeParams.audience,
      language: safeParams.language,
      narrationStyle: safeParams.narrationStyle,
      sourceText: safeParams.sourceText,
      fidelity: safeParams.fidelity,
    });

    const batchResp = await runStructuredJsonWithProvider<{
      storyContinuation?: string;
      scenes?: unknown[];
    }>(
      uid,
      safeParams.provider,
      safeParams.model,
      contPrompts.system,
      contPrompts.user,
      STORY_BATCH_SCENES_SCHEMA,
      6500,
    );

    lastQuota = batchResp.quota;
    if (batchResp.parsed.storyContinuation?.trim()) {
      storyChunks.push(batchResp.parsed.storyContinuation.trim());
    }
    const nextScenes = normalizeSceneList(batchResp.parsed.scenes, collectedScenes.length + 1).slice(
      0,
      targetEnd - targetStart + 1,
    );
    collectedScenes = collectedScenes.concat(nextScenes);
  }

  // Ensure exact sequential numbering 1..N
  collectedScenes = collectedScenes.slice(0, VIDEO_MAX_SCENES).map((s, idx) => ({
    ...s,
    sceneNumber: idx + 1,
  }));

  const combinedBody = storyChunks.join('\n\n');
  const combinedNarration =
    batches.length > 1
      ? collectedScenes.map((s) => s.narration || s.description).filter(Boolean).join('\n\n')
      : base.narrationScript || combinedBody;

  return {
    ...base,
    storyBody: combinedBody || base.storyBody,
    narrationScript: combinedNarration || base.narrationScript,
    scenes: collectedScenes,
    providerMeta: {
      provider: safeParams.provider,
      model: safeParams.model,
      usedByok,
    },
    quota: lastQuota,
  };
}

export async function appendStoryScenes(
  uid: string,
  params: AppendStoryScenesParams,
): Promise<{
  scenes: GeneratedStoryResult['scenes'];
  storyContinuation: string;
  providerMeta: { provider: ProviderId; model: string; usedByok: boolean };
  quota: QuotaSnapshot;
}> {
  const existingCount = params.existingScenes.length;
  const maxAddable = Math.max(0, VIDEO_MAX_SCENES - existingCount);
  if (maxAddable <= 0) {
    throw new Error(`This story already has ${VIDEO_MAX_SCENES} scenes (the maximum capacity).`);
  }
  const targetAdd = Math.max(1, Math.min(maxAddable, Math.round(params.additionalCount)));
  const batches = planStorySceneBatches(targetAdd, STORY_BATCH_SIZE);

  let appended: GeneratedStoryResult['scenes'] = [];
  const priorCombined = [...params.existingScenes];
  const continuationChunks: string[] = [];
  let lastQuota!: QuotaSnapshot;
  let usedByok = false;

  for (const batch of batches) {
    const startScene = existingCount + appended.length + 1;
    const endScene = Math.min(
      existingCount + targetAdd,
      startScene + batch.count - 1,
    );
    const { system, user } = buildContinuationPrompts({
      title: params.title,
      summary: params.summary,
      setting: params.setting,
      characters: params.characters,
      beginning: params.beginning,
      mainEvents: params.mainEvents,
      climax: params.climax,
      ending: params.ending,
      priorScenes: priorCombined,
      startScene,
      endScene,
      totalTargetScenes: existingCount + targetAdd,
      style: params.style,
      tone: params.tone,
      audience: params.audience,
      language: params.language,
      narrationStyle: params.narrationStyle,
      direction: params.direction,
    });

    const resp = await runStructuredJsonWithProvider<{
      storyContinuation?: string;
      scenes?: unknown[];
    }>(uid, params.provider, params.model, system, user, STORY_BATCH_SCENES_SCHEMA, 6000);

    lastQuota = resp.quota;
    usedByok = resp.usedByok;
    if (resp.parsed.storyContinuation?.trim()) {
      continuationChunks.push(resp.parsed.storyContinuation.trim());
    }
    const normalized = normalizeSceneList(resp.parsed.scenes, startScene).slice(
      0,
      endScene - startScene + 1,
    );
    appended = appended.concat(normalized);
    priorCombined.push(
      ...normalized.map((s) => ({
        sceneNumber: s.sceneNumber,
        title: s.title,
        location: s.location,
        description: s.description,
        narration: s.narration,
      })),
    );
  }

  return {
    scenes: appended.map((s, idx) => ({ ...s, sceneNumber: existingCount + idx + 1 })),
    storyContinuation: continuationChunks.join('\n\n'),
    providerMeta: {
      provider: params.provider,
      model: params.model,
      usedByok,
    },
    quota: lastQuota,
  };
}

// =========================================================================
// BOOK CREATION STUDIO: Outline, Chapter-by-Chapter & Writing Assistant
// =========================================================================

async function runTextProviderPrompt(
  uid: string,
  provider: ProviderId,
  model: string,
  system: string,
  user: string,
  opts: { maxTokens?: number; jsonMode?: boolean; taskLabel?: string } = {},
): Promise<{ raw: string; usedByok: boolean; quota: QuotaSnapshot }> {
  const modelMeta = findModel(model, 'text', provider);
  if (!modelMeta) {
    const providerName = findProvider(provider)?.name || provider;
    throw new Error(
      `Model "${model}" is not supported for text generation on ${providerName}. Choose a supported model and retry.`,
    );
  }
  const maxTokens = opts.maxTokens ?? 4096;

  if (provider === 'gemini') {
    const { client, usedByok } = getGeminiClientForUser(uid, !modelMeta.requiresUserKey, false);
    try {
      const interaction = await client.interactions.create({
        model,
        system_instruction: system,
        input: user,
        store: false,
      });
      const raw = interaction.output_text?.trim();
      if (!raw) {
        throw new Error('Google AI Studio returned an empty response. Please try again or switch models.');
      }
      const quota = recordProviderUsage(uid, 'gemini', model, {
        tokensUsed: estimateTokens(system + user + raw),
      });
      return { raw, usedByok, quota };
    } catch (err) {
      const msg = err instanceof Error ? err.message : `${opts.taskLabel || 'Generation'} failed.`;
      if (msg.includes('429') || msg.toLowerCase().includes('quota')) {
        recordProviderUsage(uid, 'gemini', model, { status: 429 });
        throw new Error(
          'Google AI Studio rate limit or quota reached (HTTP 429). Wait briefly or switch to another AI model.',
        );
      }
      if (/401|403|api[_ ]?key/i.test(msg)) {
        throw new Error(
          'Google AI Studio rejected the API key. Check your key in Provider Settings or switch to another model.',
        );
      }
      throw new Error(redactApiSecrets(msg));
    }
  }

  if (provider === 'cohere') {
    const { content, usedByok, quota } = await callCohereChat(uid, model, system, user, maxTokens);
    return { raw: content, usedByok, quota };
  }

  if (provider === 'cloudflare') {
    const { content, usedByok, quota } = await callCloudflareChat(uid, model, system, user, maxTokens);
    return { raw: content, usedByok, quota };
  }

  const { content, usedByok, quota } = await callOpenAICompatibleChat(
    uid,
    provider,
    model,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { maxTokens, jsonMode: Boolean(opts.jsonMode) },
  );
  return { raw: content, usedByok, quota };
}

export interface BookOutlineRequest {
  title?: string;
  idea?: string;
  description?: string;
  sourceText?: string;
  genre: string;
  audience: string;
  language: string;
  style: string;
  tone: string;
  chapterCount: number;
  chapterLength: 'Short' | 'Medium' | 'Long';
  perspective: string;
  mainCharacters?: string;
  setting?: string;
  provider: ProviderId;
  model: string;
}

export interface BookOutlineResult {
  title: string;
  subtitle: string;
  description: string;
  setting: string;
  beginning: string;
  middle: string;
  ending: string;
  characters: Array<{ name: string; role: string; visualDescription: string }>;
  chapters: Array<{
    chapterNumber: number;
    title: string;
    summary: string;
    keyEvents: string;
    characterFocus: string;
    imagePrompt: string;
  }>;
  providerMeta: { provider: ProviderId; model: string; usedByok: boolean };
  quota: QuotaSnapshot;
}

export async function generateBookOutline(
  uid: string,
  params: BookOutlineRequest,
): Promise<BookOutlineResult> {
  const providerName = findProvider(params.provider)?.name || params.provider;
  const wordHint =
    params.chapterLength === 'Short' ? '600–900' : params.chapterLength === 'Long' ? '1,500–2,200' : '900–1,400';

  const system = [
    `You are a senior book architect and developmental editor writing in ${params.language}.`,
    `Design a cohesive, well-structured ${params.genre} book for ${params.audience} readers.`,
    `Tone: ${params.tone}. Writing style: ${params.style}. Narrative perspective: ${params.perspective}.`,
    `Target ${params.chapterCount} distinct chapters (~${wordHint} words each).`,
    'Ensure clear narrative progression with zero duplicate chapter ideas.',
    'Return ONLY valid JSON with keys: title, subtitle, description, setting, beginning, middle, ending, characters ([{name, role, visualDescription}]), chapters ([{chapterNumber, title, summary, keyEvents, characterFocus, imagePrompt}]).',
  ].join(' ');

  const user = [
    params.title ? `Preferred Title: ${params.title}` : '',
    params.idea ? `Book Concept / Idea:\n${params.idea}` : '',
    params.description ? `Short Description:\n${params.description}` : '',
    params.mainCharacters ? `Main Characters:\n${params.mainCharacters}` : '',
    params.setting ? `Setting & World-Building:\n${params.setting}` : '',
    params.sourceText ? `Reference Source Material (excerpt):\n${params.sourceText.slice(0, 24000)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { raw, usedByok, quota } = await runTextProviderPrompt(
    uid,
    params.provider,
    params.model,
    system,
    user,
    { maxTokens: 4096, jsonMode: true, taskLabel: 'Book outline generation' },
  );

  const parsed = safeParseJsonObject<Partial<BookOutlineResult>>(raw, providerName);
  const rawChapters = Array.isArray(parsed.chapters) ? parsed.chapters : [];
  const chapters = rawChapters.slice(0, 40).map((ch, idx) => ({
    chapterNumber: idx + 1,
    title: typeof ch.title === 'string' && ch.title.trim() ? ch.title.trim() : `Chapter ${idx + 1}`,
    summary: typeof ch.summary === 'string' ? ch.summary.trim() : '',
    keyEvents: typeof ch.keyEvents === 'string' ? ch.keyEvents.trim() : '',
    characterFocus: typeof ch.characterFocus === 'string' ? ch.characterFocus.trim() : '',
    imagePrompt:
      typeof ch.imagePrompt === 'string' && ch.imagePrompt.trim()
        ? ch.imagePrompt.trim()
        : `${parsed.title || 'Book'} — ${ch.title || `Chapter ${idx + 1}`} illustration`,
  }));

  return {
    title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : params.title || 'Untitled Book',
    subtitle: typeof parsed.subtitle === 'string' ? parsed.subtitle.trim() : '',
    description: typeof parsed.description === 'string' ? parsed.description.trim() : params.description || '',
    setting: typeof parsed.setting === 'string' ? parsed.setting.trim() : params.setting || '',
    beginning: typeof parsed.beginning === 'string' ? parsed.beginning.trim() : '',
    middle: typeof parsed.middle === 'string' ? parsed.middle.trim() : '',
    ending: typeof parsed.ending === 'string' ? parsed.ending.trim() : '',
    characters: Array.isArray(parsed.characters)
      ? parsed.characters.slice(0, 20).map((c) => ({
          name: String(c?.name || 'Character').slice(0, 80),
          role: String(c?.role || 'Supporting').slice(0, 120),
          visualDescription: String(c?.visualDescription || '').slice(0, 400),
        }))
      : [],
    chapters:
      chapters.length > 0
        ? chapters
        : Array.from({ length: Math.min(40, Math.max(1, params.chapterCount)) }, (_, i) => ({
            chapterNumber: i + 1,
            title: `Chapter ${i + 1}`,
            summary: '',
            keyEvents: '',
            characterFocus: '',
            imagePrompt: '',
          })),
    providerMeta: { provider: params.provider, model: params.model, usedByok },
    quota,
  };
}

export interface BookChapterRequest {
  bookTitle: string;
  subtitle?: string;
  bookDescription?: string;
  genre: string;
  audience: string;
  language: string;
  style: string;
  tone: string;
  perspective: string;
  setting?: string;
  characters?: Array<{ name: string; role: string; visualDescription?: string }>;
  totalChapters: number;
  chapterNumber: number;
  chapterTitle: string;
  chapterSummary: string;
  keyEvents?: string;
  previousSummaries?: Array<{ chapterNumber: number; title: string; summary: string }>;
  targetWords: number;
  additionalNotes?: string;
  provider: ProviderId;
  model: string;
}

export async function generateBookChapter(
  uid: string,
  params: BookChapterRequest,
): Promise<{
  chapterTitle: string;
  content: string;
  summary: string;
  imagePrompt: string;
  providerMeta: { provider: ProviderId; model: string; usedByok: boolean };
  quota: QuotaSnapshot;
}> {
  const providerName = findProvider(params.provider)?.name || params.provider;
  const allPrev = params.previousSummaries || [];
  const earlierRecap = allPrev.length > 8 ? allPrev.slice(0, allPrev.length - 8) : [];
  const recentContext = allPrev.slice(-8);

  const system = [
    `You are an accomplished ${params.genre} author writing Chapter ${params.chapterNumber} of ${params.totalChapters} in ${params.language}.`,
    `Target audience: ${params.audience}. Tone: ${params.tone}. Style: ${params.style}. Perspective: ${params.perspective}.`,
    `Write engaging, publication-ready prose of approximately ${params.targetWords} words organized into clear paragraphs (separate paragraphs with blank lines).`,
    'Maintain continuity with previous chapters and character descriptions without repeating already-covered exposition.',
    'Return ONLY valid JSON with keys: chapterTitle, content (full chapter prose without markdown code fences), summary (2-sentence continuity summary for later chapters), imagePrompt (concise visual description for a chapter illustration).',
  ].join(' ');

  const user = [
    `Book: ${params.bookTitle}${params.subtitle ? ` — ${params.subtitle}` : ''}`,
    params.bookDescription ? `Premise: ${params.bookDescription.slice(0, 1200)}` : '',
    params.setting ? `Setting: ${params.setting.slice(0, 1000)}` : '',
    params.characters?.length
      ? `Characters:\n${params.characters
          .slice(0, 16)
          .map((c) => `- ${c.name} (${c.role})${c.visualDescription ? `: ${c.visualDescription}` : ''}`)
          .join('\n')}`
      : '',
    earlierRecap.length
      ? `Earlier Story Thread:\n${earlierRecap
          .map((p) => `Ch ${p.chapterNumber} "${p.title}": ${p.summary.slice(0, 160)}`)
          .join('\n')}`
      : '',
    recentContext.length
      ? `Recent Chapter Summaries (maintain continuity, do not repeat):\n${recentContext
          .map((p) => `Ch ${p.chapterNumber} "${p.title}": ${p.summary}`)
          .join('\n')}`
      : '',
    `Current Assignment — Chapter ${params.chapterNumber}: "${params.chapterTitle}"`,
    params.chapterSummary ? `Planned Summary: ${params.chapterSummary}` : '',
    params.keyEvents ? `Key Events to Cover: ${params.keyEvents}` : '',
    params.additionalNotes ? `Author Notes: ${params.additionalNotes}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { raw, usedByok, quota } = await runTextProviderPrompt(
    uid,
    params.provider,
    params.model,
    system,
    user,
    { maxTokens: 4096, jsonMode: true, taskLabel: 'Chapter generation' },
  );

  let chapterTitle = params.chapterTitle;
  let content = raw;
  let summary = params.chapterSummary;
  let imagePrompt = `${params.bookTitle} ${params.chapterTitle}`;

  try {
    const parsed = safeParseJsonObject<{
      chapterTitle?: string;
      content?: string;
      summary?: string;
      imagePrompt?: string;
    }>(raw, providerName);
    if (typeof parsed.content === 'string' && parsed.content.trim()) {
      content = parsed.content.trim();
      chapterTitle =
        typeof parsed.chapterTitle === 'string' && parsed.chapterTitle.trim()
          ? parsed.chapterTitle.trim()
          : params.chapterTitle;
      summary =
        typeof parsed.summary === 'string' && parsed.summary.trim()
          ? parsed.summary.trim()
          : params.chapterSummary;
      imagePrompt =
        typeof parsed.imagePrompt === 'string' && parsed.imagePrompt.trim()
          ? parsed.imagePrompt.trim()
          : imagePrompt;
    }
  } catch {
    // If provider returned clean prose instead of JSON wrapper, preserve it directly
    content = raw.trim();
  }

  return {
    chapterTitle,
    content,
    summary,
    imagePrompt,
    providerMeta: { provider: params.provider, model: params.model, usedByok },
    quota,
  };
}

export async function assistBookWriting(
  uid: string,
  params: {
    action: 'continue' | 'rewrite' | 'expand' | 'summarize' | 'grammar';
    text: string;
    context?: string;
    language: string;
    tone: string;
    style: string;
    provider: ProviderId;
    model: string;
  },
): Promise<{
  text: string;
  providerMeta: { provider: ProviderId; model: string; usedByok: boolean };
  quota: QuotaSnapshot;
}> {
  const instructions: Record<typeof params.action, string> = {
    continue:
      'Continue the narrative seamlessly from the final sentence with 2–4 well-paced paragraphs matching voice, POV, and tone. Return ONLY the continuation text.',
    rewrite:
      'Rewrite the provided passage to be clearer, sharper, and more vivid while preserving its meaning and voice. Return ONLY the rewritten text.',
    expand:
      'Expand the provided passage with richer sensory details, deeper emotion, and stronger pacing without inventing contradictory plot facts. Return ONLY the expanded text.',
    summarize:
      'Summarize the provided passage into a crisp 2–3 sentence summary suitable for chapter notes and continuity tracking. Return ONLY the summary.',
    grammar:
      'Correct grammar, spelling, punctuation, and awkward phrasing while preserving the author’s voice and meaning. Return ONLY the corrected text.',
  };

  const system = `You are an expert book editor working in ${params.language} (${params.style} style, ${params.tone} tone). Follow the instruction strictly with zero preamble or commentary.`;
  const user = [
    `Instruction: ${instructions[params.action]}`,
    params.context ? `Book / Chapter Context:\n${params.context.slice(0, 2800)}` : '',
    `Text:\n${params.text}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const { raw, usedByok, quota } = await runTextProviderPrompt(
    uid,
    params.provider,
    params.model,
    system,
    user,
    { maxTokens: 4096, jsonMode: false, taskLabel: `Writing assist (${params.action})` },
  );

  return {
    text: raw.trim(),
    providerMeta: { provider: params.provider, model: params.model, usedByok },
    quota,
  };
}

export async function refineStorySection(
  uid: string,
  params: {
    action: 'regenerate' | 'expand' | 'shorten' | 'polish';
    sectionName: string;
    currentText: string;
    contextSummary: string;
    language: string;
    tone: string;
    provider?: ProviderId;
    model?: string;
  },
): Promise<{ text: string; provider: ProviderId; model: string; quota: QuotaSnapshot }> {
  const provider: ProviderId = params.provider || 'gemini';
  const model = params.model || (provider === 'gemini' ? 'gemini-3.5-flash-lite' : '');
  const modelMeta = findModel(model, 'text', provider);
  if (!modelMeta) {
    throw new Error(`Model "${model}" is not supported for text refinement on "${provider}".`);
  }

  const instructionMap = {
    regenerate: 'Rewrite this section fresh with vivid detail while keeping plot consistency.',
    expand: 'Expand this section with richer sensory details, pacing, and character emotion.',
    shorten: 'Tighten and condense this section while keeping every essential plot point.',
    polish: 'Improve prose flow, clarity, and rhythm without altering the plot.',
  };
  const system = `You are a professional story editor writing in ${params.language} with a ${params.tone} tone. Return only the revised text without extra commentary.`;
  const user = `Action: ${instructionMap[params.action]}\nSection: ${params.sectionName}\nStory Context: ${params.contextSummary}\n\nCurrent Text:\n${params.currentText}`;

  if (provider === 'gemini') {
    const { client } = getGeminiClientForUser(uid, !modelMeta.requiresUserKey, false);
    const interaction = await client.interactions.create({
      model,
      system_instruction: system,
      input: user,
      store: false,
    });
    const text = interaction.output_text?.trim();
    if (!text) {
      throw new Error('No refined text was returned.');
    }
    const quota = recordProviderUsage(uid, 'gemini', model, {
      tokensUsed: estimateTokens(system + user + text),
    });
    return { text, provider: 'gemini', model, quota };
  }

  if (provider === 'cohere') {
    const { content, quota } = await callCohereChat(uid, model, system, user, 2200);
    return { text: content, provider, model, quota };
  }

  if (provider === 'cloudflare') {
    const { content, quota } = await callCloudflareChat(uid, model, system, user, 2200);
    return { text: content, provider, model, quota };
  }

  const { content, quota } = await callOpenAICompatibleChat(
    uid,
    provider,
    model,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { maxTokens: 2200, jsonMode: false },
  );
  return { text: content, provider, model, quota };
}

export async function generateComicScript(
  uid: string,
  params: {
    storyTitle: string;
    storyBody: string;
    style: string;
    pageCount: number;
    panelsPerPage: number;
    provider?: ProviderId;
    model?: string;
  },
): Promise<{
  pages: Array<{
    pageNumber: number;
    layout: string;
    panels: Array<{
      panelNumber: number;
      caption: string;
      dialogue: string;
      speaker: string;
      visualPrompt: string;
    }>;
  }>;
  providerMeta: { provider: ProviderId; model: string };
  quota: QuotaSnapshot;
}> {
  const provider: ProviderId = params.provider || 'gemini';
  const model = params.model || (provider === 'gemini' ? 'gemini-helium' : '');
  const modelMeta = findModel(model, 'text', provider);
  if (!modelMeta) {
    throw new Error(`Model "${model}" is not supported for comic scripting on "${provider}".`);
  }

  const system = `Convert the story into a ${params.pageCount}-page comic book script with ${params.panelsPerPage} panels per page in ${params.style} style. Avoid any copyrighted character names or living artist names. Return ONLY valid JSON with key "pages": [{pageNumber, layout, panels: [{panelNumber, caption, dialogue, speaker, visualPrompt}]}].`;
  const user = `Title: ${params.storyTitle}\n\nStory:\n${params.storyBody.slice(0, 18000)}`;

  if (provider === 'gemini') {
    const { client } = getGeminiClientForUser(uid, !modelMeta.requiresUserKey, false);
    const interaction = await client.interactions.create({
      model,
      system_instruction: system,
      input: user,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            pages: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  pageNumber: { type: 'integer' },
                  layout: { type: 'string' },
                  panels: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        panelNumber: { type: 'integer' },
                        caption: { type: 'string' },
                        dialogue: { type: 'string' },
                        speaker: { type: 'string' },
                        visualPrompt: { type: 'string' },
                      },
                      required: ['panelNumber', 'caption', 'dialogue', 'speaker', 'visualPrompt'],
                    },
                  },
                },
                required: ['pageNumber', 'layout', 'panels'],
              },
            },
          },
          required: ['pages'],
        },
      },
    });
    const raw = interaction.output_text?.trim();
    if (!raw) throw new Error('Failed to generate comic script.');
    const parsed = safeParseJsonObject<{ pages: Array<{ pageNumber: number; layout: string; panels: Array<{ panelNumber: number; caption: string; dialogue: string; speaker: string; visualPrompt: string }> }> }>(
      raw,
      'Google AI Studio',
    );
    const quota = recordProviderUsage(uid, 'gemini', model, {
      tokensUsed: estimateTokens(system + user + raw),
    });
    return { ...parsed, providerMeta: { provider, model }, quota };
  }

  const label = findProvider(provider)?.name || provider;
  let content: string;
  let quota: QuotaSnapshot;
  if (provider === 'cohere') {
    const res = await callCohereChat(uid, model, system, user, 3200);
    content = res.content;
    quota = res.quota;
  } else if (provider === 'cloudflare') {
    const res = await callCloudflareChat(uid, model, system, user, 3200);
    content = res.content;
    quota = res.quota;
  } else {
    const res = await callOpenAICompatibleChat(
      uid,
      provider,
      model,
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      { maxTokens: 3200, jsonMode: true },
    );
    content = res.content;
    quota = res.quota;
  }

  const parsed = safeParseJsonObject<{ pages: Array<{ pageNumber: number; layout: string; panels: Array<{ panelNumber: number; caption: string; dialogue: string; speaker: string; visualPrompt: string }> }> }>(
    content,
    label,
  );
  return { ...parsed, providerMeta: { provider, model }, quota };
}

export async function generateStudioImage(
  uid: string,
  params: {
    prompt: string;
    negativePrompt?: string;
    style: string;
    aspectRatio: string;
    resolution?: string;
    provider: ProviderId;
    model: string;
  },
): Promise<{ dataUrl: string; provider: ProviderId; model: string; usedByok: boolean; quota: QuotaSnapshot }> {
  const modelMeta = findModel(params.model, 'image', params.provider);
  if (!modelMeta) {
    throw new Error(`Model "${params.model}" is not supported for image generation on "${params.provider}".`);
  }

  const fullPrompt = [
    params.prompt.trim(),
    params.style ? `Art style: ${params.style}.` : '',
    params.negativePrompt ? `Avoid: ${params.negativePrompt}.` : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (params.provider === 'gemini') {
    const { client } = getGeminiClientForUser(uid, false, false);
    const responseFormat: Record<string, string> = {
      type: 'image',
      aspect_ratio: params.aspectRatio || '1:1',
    };
    if (params.model === 'gemini-nano-banana-3' && params.resolution) {
      responseFormat.image_size = params.resolution;
    }
    const interaction = await client.interactions.create({
      model: params.model,
      input: fullPrompt,
      response_format: responseFormat as { type: 'image' },
      store: false,
    });
    const img = interaction.output_image;
    if (!img?.data) {
      throw new Error('Google AI Studio did not return an image output.');
    }
    const quota = recordProviderUsage(uid, 'gemini', params.model);
    const mime = img.mime_type || 'image/png';
    return {
      dataUrl: `data:${mime};base64,${img.data}`,
      provider: 'gemini',
      model: params.model,
      usedByok: true,
      quota,
    };
  }

  if (params.provider === 'huggingface') {
    const creds = getVaultCredentials(uid, 'huggingface');
    if (!creds || !creds.verified) {
      throw new Error('Save and verify your Hugging Face API token in API Key Vault to generate images.');
    }
    const resp = await fetch(`https://router.huggingface.co/hf-inference/models/${params.model}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        inputs: fullPrompt,
        parameters: params.negativePrompt ? { negative_prompt: params.negativePrompt } : undefined,
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      recordProviderUsage(uid, 'huggingface', params.model, { headers: resp.headers, status: resp.status });
      throw new Error(formatUpstreamError('huggingface', resp.status, errText, resp.headers));
    }
    const quota = recordProviderUsage(uid, 'huggingface', params.model, { headers: resp.headers, status: resp.status });
    const contentType = resp.headers.get('content-type') || 'image/png';
    const arrBuf = await resp.arrayBuffer();
    const b64 = Buffer.from(arrBuf).toString('base64');
    return {
      dataUrl: `data:${contentType};base64,${b64}`,
      provider: 'huggingface',
      model: params.model,
      usedByok: true,
      quota,
    };
  }

  if (params.provider === 'cloudflare') {
    const creds = getVaultCredentials(uid, 'cloudflare');
    if (!creds || !creds.verified || !creds.accountId) {
      throw new Error('Save and verify your Cloudflare Account ID & token in API Key Vault to generate images.');
    }
    const resp = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.accountId)}/ai/run/${params.model}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prompt: fullPrompt }),
        signal: AbortSignal.timeout(90_000),
      },
    );
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      recordProviderUsage(uid, 'cloudflare', params.model, { headers: resp.headers, status: resp.status });
      throw new Error(formatUpstreamError('cloudflare', resp.status, errText, resp.headers));
    }
    const quota = recordProviderUsage(uid, 'cloudflare', params.model, {
      headers: resp.headers,
      status: resp.status,
      estimatedNeurons: estimateCloudflareNeurons('image', params.model),
    });
    const ct = resp.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const json = (await resp.json()) as { result?: { image?: string } };
      if (!json.result?.image) {
        throw new Error('Cloudflare returned no image payload.');
      }
      return {
        dataUrl: `data:image/png;base64,${json.result.image}`,
        provider: 'cloudflare',
        model: params.model,
        usedByok: true,
        quota,
      };
    }
    const arrBuf = await resp.arrayBuffer();
    const b64 = Buffer.from(arrBuf).toString('base64');
    return {
      dataUrl: `data:image/png;base64,${b64}`,
      provider: 'cloudflare',
      model: params.model,
      usedByok: true,
      quota,
    };
  }

  throw new Error('Unsupported image provider.');
}

export function splitTextIntoSafeChunks(text: string, maxLen = 1100): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const sentences = clean.split(/(?<=[.!?।。！？؟])\s+/);
  const chunks: string[] = [];
  let current = '';

  const pushOversizedSentence = (seg: string) => {
    const words = seg.trim().split(/\s+/);
    let buf = '';
    for (const word of words) {
      if (word.length > maxLen) {
        if (buf) {
          chunks.push(buf);
          buf = '';
        }
        for (let i = 0; i < word.length; i += maxLen) {
          chunks.push(word.slice(i, i + maxLen));
        }
      } else if (!buf) {
        buf = word;
      } else if (buf.length + 1 + word.length <= maxLen) {
        buf = `${buf} ${word}`;
      } else {
        chunks.push(buf);
        buf = word;
      }
    }
    if (buf) chunks.push(buf);
  };

  for (const rawSentence of sentences) {
    const s = rawSentence.trim();
    if (!s) continue;
    const candidate = current ? `${current} ${s}` : s;
    if (candidate.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      if (s.length > maxLen) {
        pushOversizedSentence(s);
      } else {
        current = s;
      }
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function createWavHeader(
  pcmByteLength: number,
  sampleRate = 24000,
  numChannels = 1,
  bitsPerSample = 16,
): Buffer {
  const header = Buffer.alloc(44);
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmByteLength, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmByteLength, 40);
  return header;
}

export function extractWavPcmAndFormat(buf: Buffer): {
  pcm: Buffer;
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
  isRiffWav: boolean;
} {
  if (buf.length >= 44 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    let offset = 12;
    let sampleRate = 24000;
    let numChannels = 1;
    let bitsPerSample = 16;
    while (offset + 8 <= buf.length) {
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      const dataStart = offset + 8;
      if (chunkId === 'fmt ' && dataStart + 16 <= buf.length) {
        numChannels = buf.readUInt16LE(dataStart + 2) || 1;
        sampleRate = buf.readUInt32LE(dataStart + 4) || 24000;
        bitsPerSample = buf.readUInt16LE(dataStart + 14) || 16;
      } else if (chunkId === 'data') {
        const end = Math.min(buf.length, dataStart + chunkSize);
        return {
          pcm: buf.subarray(dataStart, end),
          sampleRate,
          numChannels,
          bitsPerSample,
          isRiffWav: true,
        };
      }
      offset = dataStart + chunkSize + (chunkSize % 2);
    }
    return {
      pcm: buf.subarray(44),
      sampleRate,
      numChannels,
      bitsPerSample,
      isRiffWav: true,
    };
  }
  return {
    pcm: buf,
    sampleRate: 24000,
    numChannels: 1,
    bitsPerSample: 16,
    isRiffWav: false,
  };
}

export function mergeWavBuffers(buffers: Buffer[]): Buffer {
  if (buffers.length === 0) {
    throw new Error('No audio buffers returned to merge.');
  }
  if (buffers.length === 1) {
    const info = extractWavPcmAndFormat(buffers[0]);
    if (info.isRiffWav) return buffers[0];
    return Buffer.concat([createWavHeader(info.pcm.length, info.sampleRate, info.numChannels, info.bitsPerSample), info.pcm]);
  }
  const parsed = buffers.map((b) => extractWavPcmAndFormat(b));
  const ref = parsed[0];
  const pcmParts = parsed.map((p) => p.pcm);
  const totalPcmLen = pcmParts.reduce((acc, part) => acc + part.length, 0);
  const header = createWavHeader(totalPcmLen, ref.sampleRate, ref.numChannels, ref.bitsPerSample);
  return Buffer.concat([header, ...pcmParts]);
}

function buildGeminiStyleDirection(styleDirection?: string, ratePct?: number, pitchPct?: number): string {
  const parts = [styleDirection?.trim() || 'Clear, expressive storytelling voice'];
  if (typeof ratePct === 'number' && Math.abs(ratePct) >= 8) {
    parts.push(ratePct > 0 ? 'Speak slightly faster with brisk pacing.' : 'Speak slowly with deliberate pacing.');
  }
  if (typeof pitchPct === 'number' && Math.abs(pitchPct) >= 8) {
    parts.push(pitchPct > 0 ? 'Use a brighter, slightly higher pitch.' : 'Use a deeper, lower pitch.');
  }
  return parts.join(' ');
}

export async function synthesizeSpeech(
  uid: string,
  params: {
    provider: ProviderId;
    model: string;
    language: string;
    voice: string;
    styleDirection?: string;
    ratePct?: number;
    pitchPct?: number;
    text: string;
    multiSpeaker?: boolean;
    speaker2Name?: string;
    speaker2Voice?: string;
    speaker2Text?: string;
  },
): Promise<{
  audioBase64: string;
  mimeType: string;
  provider: ProviderId;
  model: string;
  usedByok: boolean;
  quota: QuotaSnapshot;
}> {
  const modelMeta = findModel(params.model, 'tts', params.provider);
  if (!modelMeta) {
    throw new Error(`Model "${params.model}" is not supported for Text-to-Speech on "${params.provider}".`);
  }

  const langSupported = modelMeta.supportedLanguages.some((l) => l.code === params.language);
  if (!langSupported) {
    throw new Error(`Language "${params.language}" is not supported by ${modelMeta.label}.`);
  }

  const voiceValid = modelMeta.supportedVoices?.some(
    (v) => v.id === params.voice && v.languages.includes(params.language),
  );
  if (!voiceValid) {
    throw new Error(`Voice "${params.voice}" is not supported for ${params.language} on ${modelMeta.label}.`);
  }

  if (params.provider === 'gemini') {
    const { client, usedByok } = getGeminiClientForUser(uid, true, true);
    const fullStyle = buildGeminiStyleDirection(params.styleDirection, params.ratePct, params.pitchPct);

    try {
      if (params.multiSpeaker && params.model === 'gemini-3.8-flash-tts' && params.speaker2Text?.trim()) {
        if (params.text.length > 6000 || params.speaker2Text.length > 6000) {
          throw new Error('Dual-speaker scripts support up to 6,000 characters per speaker without truncation.');
        }
        const interaction = await client.interactions.create({
          model: 'gemini-3.8-flash-tts',
          input: [
            {
              type: 'text',
              text: params.text.trim(),
              annotations: [
                {
                  type: 'speech_metadata',
                  speaker: 'Narrator',
                  style: fullStyle,
                },
              ],
            },
            {
              type: 'text',
              text: params.speaker2Text.trim(),
              annotations: [
                {
                  type: 'speech_metadata',
                  speaker: params.speaker2Name || 'CoHost',
                  style: 'Engaging conversational tone',
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: {
              speakers: [
                { speaker: 'Narrator', voice: params.voice },
                { speaker: params.speaker2Name || 'CoHost', voice: params.speaker2Voice || 'Puck' },
              ],
            },
          },
          store: false,
        });
        const audio = interaction.output_audio;
        if (!audio?.data) throw new Error('Gemini TTS returned no audio output.');
        const merged = mergeWavBuffers([Buffer.from(audio.data, 'base64')]);
        const quota = recordProviderUsage(uid, 'gemini', params.model, {
          tokensUsed: estimateTokens(params.text + (params.speaker2Text || '')),
        });
        return {
          audioBase64: merged.toString('base64'),
          mimeType: 'audio/wav',
          provider: 'gemini',
          model: params.model,
          usedByok,
          quota,
        };
      }

      const chunks = splitTextIntoSafeChunks(params.text, 1100);
      const wavBuffers: Buffer[] = [];
      for (const chunk of chunks) {
        const interaction = await client.interactions.create({
          model: params.model,
          input: [
            {
              type: 'text',
              text: chunk,
              annotations: [
                {
                  type: 'speech_metadata',
                  style: fullStyle,
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [
              {
                language: params.language,
                voice: params.voice,
              },
            ],
          },
          store: false,
        });
        const audio = interaction.output_audio;
        if (!audio?.data) throw new Error('Gemini TTS returned no audio chunk.');
        wavBuffers.push(Buffer.from(audio.data, 'base64'));
      }

      const merged = mergeWavBuffers(wavBuffers);
      const quota = recordProviderUsage(uid, 'gemini', params.model, {
        tokensUsed: estimateTokens(params.text),
      });
      return {
        audioBase64: merged.toString('base64'),
        mimeType: 'audio/wav',
        provider: 'gemini',
        model: params.model,
        usedByok,
        quota,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini TTS failed.';
      if (msg.includes('429') || msg.toLowerCase().includes('quota')) {
        recordProviderUsage(uid, 'gemini', params.model, { status: 429 });
      }
      throw new Error(redactApiSecrets(msg));
    }
  }

  if (params.provider === 'huggingface') {
    const creds = getVaultCredentials(uid, 'huggingface');
    if (!creds || !creds.verified) {
      throw new Error('Save and verify your Hugging Face token in API Key Vault first.');
    }
    const chunks = splitTextIntoSafeChunks(params.text, 1100);
    const audioParts: Buffer[] = [];
    let ct = 'audio/wav';
    let lastQuota: QuotaSnapshot | undefined;
    for (const chunk of chunks) {
      const resp = await fetch(`https://router.huggingface.co/hf-inference/models/${params.model}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ inputs: chunk }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        recordProviderUsage(uid, 'huggingface', params.model, { headers: resp.headers, status: resp.status });
        throw new Error(formatUpstreamError('huggingface', resp.status, errText, resp.headers));
      }
      lastQuota = recordProviderUsage(uid, 'huggingface', params.model, { headers: resp.headers, status: resp.status });
      ct = resp.headers.get('content-type') || 'audio/wav';
      const arrBuf = await resp.arrayBuffer();
      audioParts.push(Buffer.from(arrBuf));
    }
    let combinedBuf: Buffer;
    if (audioParts.length === 1) {
      combinedBuf = audioParts[0];
    } else if (ct.includes('wav')) {
      combinedBuf = mergeWavBuffers(audioParts);
    } else if (ct.includes('mpeg') || ct.includes('mp3')) {
      combinedBuf = Buffer.concat(audioParts);
    } else {
      throw new Error(
        `This Hugging Face speech model returned ${ct}, which cannot be merged cleanly past 1,100 characters. Shorten the clip or switch to Free Neural / Gemini TTS.`,
      );
    }
    return {
      audioBase64: combinedBuf.toString('base64'),
      mimeType: ct,
      provider: 'huggingface',
      model: params.model,
      usedByok: true,
      quota: lastQuota || recordProviderUsage(uid, 'huggingface', params.model, { status: 200 }),
    };
  }

  throw new Error('Unsupported TTS provider.');
}
