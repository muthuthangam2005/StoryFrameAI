import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

export interface NeuralVoiceInfo {
  id: string;
  label: string;
  locale: string;
  localeLabel: string;
  gender: 'Male' | 'Female' | 'Neutral';
  categories: string[];
  personalities: string[];
}

export interface NeuralLocaleGroup {
  code: string;
  label: string;
  voiceCount: number;
}

export interface TtsTonePreset {
  id: string;
  label: string;
  description: string;
  stylePrompt: string;
  rateOffsetPct: number;
  pitchOffsetPct: number;
  volumeOffsetPct: number;
}

export const TTS_TONE_PRESETS: TtsTonePreset[] = [
  {
    id: 'storyteller',
    label: 'Warm Storyteller',
    description: 'Balanced narrative pacing with gentle expressiveness',
    stylePrompt: 'Warm, engaging storyteller with natural pauses and clear diction',
    rateOffsetPct: -4,
    pitchOffsetPct: 0,
    volumeOffsetPct: 0,
  },
  {
    id: 'neutral',
    label: 'Neutral Clear',
    description: 'Clean, natural reading voice for articles and notes',
    stylePrompt: 'Clear, neutral, easy-to-follow narration',
    rateOffsetPct: 0,
    pitchOffsetPct: 0,
    volumeOffsetPct: 0,
  },
  {
    id: 'documentary',
    label: 'Documentary',
    description: 'Measured, deeper, authoritative voiceover',
    stylePrompt: 'Calm, authoritative documentary narrator with measured pacing',
    rateOffsetPct: -8,
    pitchOffsetPct: -6,
    volumeOffsetPct: 0,
  },
  {
    id: 'cheerful',
    label: 'Cheerful & Bright',
    description: 'Upbeat, friendly, slightly higher intonation',
    stylePrompt: 'Cheerful, friendly, bright and smiling tone',
    rateOffsetPct: 6,
    pitchOffsetPct: 7,
    volumeOffsetPct: 4,
  },
  {
    id: 'dramatic',
    label: 'Dramatic Cinema',
    description: 'Slow, intense, resonant delivery for climaxes',
    stylePrompt: 'Dramatic, cinematic voice with weight and deliberate pauses',
    rateOffsetPct: -12,
    pitchOffsetPct: -8,
    volumeOffsetPct: 6,
  },
  {
    id: 'calm',
    label: 'Calm & Gentle',
    description: 'Relaxed, soothing cadence for reflection or wellness',
    stylePrompt: 'Calm, soothing, gentle and comforting voice',
    rateOffsetPct: -14,
    pitchOffsetPct: -3,
    volumeOffsetPct: -6,
  },
  {
    id: 'bedtime',
    label: 'Kids Bedtime',
    description: 'Soft, slow, warm fairy-tale pacing',
    stylePrompt: 'Soft, sleepy, tender bedtime story reader for children',
    rateOffsetPct: -18,
    pitchOffsetPct: 2,
    volumeOffsetPct: -10,
  },
  {
    id: 'mystery',
    label: 'Mystery & Suspense',
    description: 'Low, slow, intrigued tone for thrillers',
    stylePrompt: 'Low, hushed, mysterious and suspenseful storytelling tone',
    rateOffsetPct: -14,
    pitchOffsetPct: -10,
    volumeOffsetPct: -8,
  },
  {
    id: 'whisper',
    label: 'Soft Whisper',
    description: 'Quiet, intimate, slow delivery',
    stylePrompt: 'Soft, intimate whispered voice close to the microphone',
    rateOffsetPct: -12,
    pitchOffsetPct: -4,
    volumeOffsetPct: -22,
  },
  {
    id: 'news',
    label: 'News Anchor',
    description: 'Crisp, brisk broadcast clarity',
    stylePrompt: 'Crisp, professional broadcast news anchor delivery',
    rateOffsetPct: 6,
    pitchOffsetPct: -2,
    volumeOffsetPct: 4,
  },
  {
    id: 'energetic',
    label: 'Energetic Presenter',
    description: 'Fast, lively pitch for trailers and shorts',
    stylePrompt: 'Energetic, enthusiastic presenter with lively inflection',
    rateOffsetPct: 14,
    pitchOffsetPct: 8,
    volumeOffsetPct: 8,
  },
  {
    id: 'serious',
    label: 'Serious & Formal',
    description: 'Steady, composed tone for educational or business docs',
    stylePrompt: 'Serious, formal, composed academic or executive tone',
    rateOffsetPct: -6,
    pitchOffsetPct: -5,
    volumeOffsetPct: 0,
  },
  {
    id: 'conversational',
    label: 'Conversational',
    description: 'Casual, natural podcast pacing',
    stylePrompt: 'Casual, friendly conversational podcast tone',
    rateOffsetPct: 4,
    pitchOffsetPct: 2,
    volumeOffsetPct: 0,
  },
  {
    id: 'lyrical',
    label: 'Poetry & Lyrical',
    description: 'Rhythmic, expressive, unhurried reading',
    stylePrompt: 'Poetic, rhythmic, expressive reading with lyrical pauses',
    rateOffsetPct: -15,
    pitchOffsetPct: 1,
    volumeOffsetPct: -2,
  },
];

// Human-friendly locale labels via Intl.DisplayNames (falls back safely to locale code)
const langNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' });
  } catch {
    return null;
  }
})();

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();

function formatLocaleLabel(locale: string): string {
  const parts = locale.split('-');
  const langCode = parts[0];
  const regionCode = parts.length >= 2 ? parts[parts.length - 1] : '';
  const langLabel = langNames?.of(langCode) || langCode;
  const regionLabel =
    regionCode && regionCode.length === 2 ? regionNames?.of(regionCode.toUpperCase()) : '';
  if (regionLabel) {
    return `${langLabel} (${regionLabel})`;
  }
  return `${langLabel} (${locale})`;
}

interface RawEdgeVoice {
  ShortName: string;
  FriendlyName?: string;
  Locale: string;
  Gender?: string;
  VoiceTag?: {
    ContentCategories?: string[];
    VoicePersonalities?: string[];
  };
}

let cachedCatalog: {
  fetchedAt: number;
  locales: NeuralLocaleGroup[];
  voices: NeuralVoiceInfo[];
} | null = null;

const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;

// Popular fallback voices in case upstream voice list fetch times out transiently
const FALLBACK_VOICES: NeuralVoiceInfo[] = [
  { id: 'en-US-AriaNeural', label: 'Aria (US English)', locale: 'en-US', localeLabel: 'English (United States)', gender: 'Female', categories: ['News', 'Novel'], personalities: ['Positive', 'Confident'] },
  { id: 'en-US-GuyNeural', label: 'Guy (US English)', locale: 'en-US', localeLabel: 'English (United States)', gender: 'Male', categories: ['News', 'Novel'], personalities: ['Passion'] },
  { id: 'en-GB-SoniaNeural', label: 'Sonia (UK English)', locale: 'en-GB', localeLabel: 'English (United Kingdom)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'en-IN-NeerjaNeural', label: 'Neerja (Indian English)', locale: 'en-IN', localeLabel: 'English (India)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'ta-IN-PallaviNeural', label: 'Pallavi (Tamil - India)', locale: 'ta-IN', localeLabel: 'Tamil (India)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'ta-IN-ValluvarNeural', label: 'Valluvar (Tamil - India)', locale: 'ta-IN', localeLabel: 'Tamil (India)', gender: 'Male', categories: ['General'], personalities: ['Friendly'] },
  { id: 'hi-IN-SwaraNeural', label: 'Swara (Hindi - India)', locale: 'hi-IN', localeLabel: 'Hindi (India)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'hi-IN-MadhurNeural', label: 'Madhur (Hindi - India)', locale: 'hi-IN', localeLabel: 'Hindi (India)', gender: 'Male', categories: ['General'], personalities: ['Friendly'] },
  { id: 'es-ES-ElviraNeural', label: 'Elvira (Spanish)', locale: 'es-ES', localeLabel: 'Spanish (Spain)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'fr-FR-DeniseNeural', label: 'Denise (French)', locale: 'fr-FR', localeLabel: 'French (France)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'de-DE-KatjaNeural', label: 'Katja (German)', locale: 'de-DE', localeLabel: 'German (Germany)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'ja-JP-NanamiNeural', label: 'Nanami (Japanese)', locale: 'ja-JP', localeLabel: 'Japanese (Japan)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'ko-KR-SunHiNeural', label: 'SunHi (Korean)', locale: 'ko-KR', localeLabel: 'Korean (South Korea)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'zh-CN-XiaoxiaoNeural', label: 'Xiaoxiao (Chinese)', locale: 'zh-CN', localeLabel: 'Chinese (China)', gender: 'Female', categories: ['General'], personalities: ['Warm'] },
  { id: 'ar-SA-ZariyahNeural', label: 'Zariyah (Arabic)', locale: 'ar-SA', localeLabel: 'Arabic (Saudi Arabia)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
  { id: 'pt-BR-FranciscaNeural', label: 'Francisca (Portuguese - Brazil)', locale: 'pt-BR', localeLabel: 'Portuguese (Brazil)', gender: 'Female', categories: ['General'], personalities: ['Friendly'] },
];

function groupLocales(voices: NeuralVoiceInfo[]): NeuralLocaleGroup[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const v of voices) {
    const cur = counts.get(v.locale);
    if (cur) {
      cur.count += 1;
    } else {
      counts.set(v.locale, { label: v.localeLabel, count: 1 });
    }
  }
  return Array.from(counts.entries())
    .map(([code, info]) => ({ code, label: info.label, voiceCount: info.count }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function cleanVoiceLabel(shortName: string, friendlyName?: string): string {
  // e.g. "en-US-AriaNeural" -> "Aria"
  const afterLocale = shortName.split('-').slice(2).join(' ').replace(/Neural$/i, '').replace(/Multilingual/gi, 'Multilingual').trim();
  if (afterLocale) return afterLocale;
  return friendlyName?.replace(/^Microsoft\s+/i, '').replace(/\s+Online.*$/i, '').trim() || shortName;
}

export async function getNeuralTtsCatalog(): Promise<{
  locales: NeuralLocaleGroup[];
  voices: NeuralVoiceInfo[];
  tonePresets: TtsTonePreset[];
  liveFetched: boolean;
}> {
  if (cachedCatalog && Date.now() - cachedCatalog.fetchedAt < CATALOG_TTL_MS) {
    return {
      locales: cachedCatalog.locales,
      voices: cachedCatalog.voices,
      tonePresets: TTS_TONE_PRESETS,
      liveFetched: true,
    };
  }

  const tts = new MsEdgeTTS();
  try {
    const rawVoices = (await Promise.race([
      tts.getVoices(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Voice list timeout')), 8000),
      ),
    ])) as RawEdgeVoice[];

    if (!Array.isArray(rawVoices) || rawVoices.length === 0) {
      throw new Error('Empty voice list');
    }

    const voices: NeuralVoiceInfo[] = rawVoices
      .filter((v) => v && typeof v.ShortName === 'string' && typeof v.Locale === 'string')
      .map((v) => {
        const g = (v.Gender || '').toLowerCase();
        return {
          id: v.ShortName,
          label: cleanVoiceLabel(v.ShortName, v.FriendlyName),
          locale: v.Locale,
          localeLabel: formatLocaleLabel(v.Locale),
          gender: (g === 'male' ? 'Male' : g === 'female' ? 'Female' : 'Neutral') as NeuralVoiceInfo['gender'],
          categories: v.VoiceTag?.ContentCategories || [],
          personalities: v.VoiceTag?.VoicePersonalities || [],
        };
      })
      .sort((a, b) => a.localeLabel.localeCompare(b.localeLabel) || a.label.localeCompare(b.label));

    const locales = groupLocales(voices);
    cachedCatalog = { fetchedAt: Date.now(), locales, voices };
    return { locales, voices, tonePresets: TTS_TONE_PRESETS, liveFetched: true };
  } catch {
    return {
      locales: groupLocales(FALLBACK_VOICES),
      voices: FALLBACK_VOICES,
      tonePresets: TTS_TONE_PRESETS,
      liveFetched: false,
    };
  } finally {
    try {
      tts.close();
    } catch {
      // Ignore close errors
    }
  }
}

export function escapeXmlForSsml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function formatSignedPct(val: number): string {
  const rounded = Math.round(val);
  return `${rounded >= 0 ? '+' : ''}${rounded}%`;
}

function formatSignedHzOrPct(val: number): string {
  // msedge-tts accepts Hz (e.g. +5Hz) safely across locales
  const hz = Math.round(val * 0.8);
  return `${hz >= 0 ? '+' : ''}${hz}Hz`;
}

function inferStyleOffsetsFromPrompt(styleDirection?: string): {
  rate: number;
  pitch: number;
  volume: number;
} {
  if (!styleDirection) return { rate: 0, pitch: 0, volume: 0 };
  const s = styleDirection.toLowerCase();
  let rate = 0;
  let pitch = 0;
  let volume = 0;
  if (/(fast|brisk|quick|hurried|excited|energetic|upbeat)/.test(s)) rate += 8;
  if (/(slow|calm|gentle|bedtime|sleepy|soothing|unhurried|dramatic)/.test(s)) rate -= 8;
  if (/(deep|low|grave|serious|mystery|suspense|dark|documentary)/.test(s)) pitch -= 6;
  if (/(bright|cheerful|happy|high|playful|youthful|excited)/.test(s)) pitch += 6;
  if (/(whisper|quiet|soft|hushed)/.test(s)) volume -= 14;
  if (/(loud|bold|epic|intense|shout)/.test(s)) volume += 6;
  return { rate, pitch, volume };
}

export function splitForNeuralTts(text: string, maxLen = 1600): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  // Split across common multilingual sentence terminators (Latin, Devanagari, Tamil, CJK, Arabic)
  const sentences = clean.split(/(?<=[.!?।。！？؟])\s+/);
  const chunks: string[] = [];
  let current = '';

  const pushOversizedSegment = (seg: string) => {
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
        pushOversizedSegment(s);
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

async function synthesizeSingleChunk(
  voice: string,
  text: string,
  prosody: { rate: string; pitch: string; volume: string },
): Promise<Buffer> {
  const safeText = escapeXmlForSsml(text);
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(safeText, {
      rate: prosody.rate,
      pitch: prosody.pitch,
      volume: prosody.volume,
    });
    const parts: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Free Neural TTS timed out.')), 45_000);
      audioStream.on('data', (chunk: Buffer | Uint8Array) => {
        parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on('end', () => {
        clearTimeout(timeout);
        resolve();
      });
      audioStream.on('close', () => {
        clearTimeout(timeout);
        resolve();
      });
      audioStream.on('error', (err: Error) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
    const out = Buffer.concat(parts);
    if (out.length < 256) {
      throw new Error('Free Neural TTS returned empty audio bytes.');
    }
    return out;
  } finally {
    try {
      tts.close();
    } catch {
      // Ignore socket close error
    }
  }
}

export async function synthesizeNeuralSpeech(params: {
  voice: string;
  text: string;
  tonePreset?: string;
  styleDirection?: string;
  ratePct?: number;
  pitchPct?: number;
  volumePct?: number;
}): Promise<{ audioBase64: string; mimeType: string; voiceUsed: string; appliedProsody: { rate: string; pitch: string; volume: string } }> {
  // Validate voice identifier strictly to prevent SSML injection
  if (!/^[a-zA-Z]{2,3}-[a-zA-Z0-9-]{2,40}Neural$/.test(params.voice)) {
    throw new Error('Selected voice ID is invalid for Free Neural TTS.');
  }

  const preset = TTS_TONE_PRESETS.find((t) => t.id === params.tonePreset);
  // Only apply heuristic offsets from custom text when no preset explicitly chosen
  const customOffsets = preset ? { rate: 0, pitch: 0, volume: 0 } : inferStyleOffsetsFromPrompt(params.styleDirection);

  const totalRate = clamp((params.ratePct ?? 0) + (preset?.rateOffsetPct ?? 0) + customOffsets.rate, -50, 100);
  const totalPitch = clamp((params.pitchPct ?? 0) + (preset?.pitchOffsetPct ?? 0) + customOffsets.pitch, -40, 40);
  const totalVolume = clamp((params.volumePct ?? 0) + (preset?.volumeOffsetPct ?? 0) + customOffsets.volume, -50, 50);

  const prosody = {
    rate: formatSignedPct(totalRate),
    pitch: formatSignedHzOrPct(totalPitch),
    volume: formatSignedPct(totalVolume),
  };

  const chunks = splitForNeuralTts(params.text, 1600);
  if (chunks.length === 0) {
    throw new Error('Enter some narration text before generating audio.');
  }

  const mp3Parts: Buffer[] = [];
  for (const chunk of chunks) {
    let lastErr: unknown;
    let synthesized: Buffer | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        synthesized = await synthesizeSingleChunk(params.voice, chunk, prosody);
        break;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 350));
      }
    }
    if (!synthesized) {
      throw lastErr instanceof Error ? lastErr : new Error('Free Neural TTS failed to synthesize audio.');
    }
    mp3Parts.push(synthesized);
  }

  const merged = Buffer.concat(mp3Parts);
  return {
    audioBase64: merged.toString('base64'),
    mimeType: 'audio/mpeg',
    voiceUsed: params.voice,
    appliedProsody: prosody,
  };
}
