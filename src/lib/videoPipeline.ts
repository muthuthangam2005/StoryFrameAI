import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';
import {
  SCENE_MAX_DURATION_SEC,
  SCENE_MIN_DURATION_SEC,
  VIDEO_MAX_DURATION_SEC,
  VIDEO_MAX_SCENES,
} from '../../shared/studioLimits';
import { auth } from './firebase';
import type { SceneItem, VideoSettings } from '../types/storyframe';

export interface NeuralLocaleGroup {
  code: string;
  label: string;
  voiceCount: number;
}

export interface NeuralVoiceInfo {
  id: string;
  label: string;
  locale: string;
  localeLabel: string;
  gender: 'Male' | 'Female' | 'Neutral';
  categories: string[];
  personalities: string[];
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

export interface TimelineEntry {
  scene: SceneItem;
  index: number;
  startSec: number;
  durationSec: number;
  endSec: number;
  narrationDurationSec: number;
}

export interface AudioAssetRef {
  id: string;
  dataUrl: string;
  name: string;
}

export interface RenderProgress {
  stage: 'preparing' | 'uploading' | 'mixing_audio' | 'loading_ffmpeg' | 'rendering_frames' | 'encoding_mp4' | 'finalizing';
  message: string;
  percent: number;
  engine?: 'server' | 'browser';
}

export interface ServerRenderCapabilities {
  serverFfmpegAvailable: boolean;
  maxScenes: number;
  maxDurationSec: number;
}

export function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getVideoDimensions(
  aspectRatio: VideoSettings['aspectRatio'],
  resolutionPreset: '720p' | '1080p' = '720p',
): { w: number; h: number } {
  const is1080 = resolutionPreset === '1080p';
  if (aspectRatio === '9:16') return is1080 ? { w: 1080, h: 1920 } : { w: 720, h: 1280 };
  if (aspectRatio === '1:1') return is1080 ? { w: 1080, h: 1080 } : { w: 720, h: 720 };
  return is1080 ? { w: 1920, h: 1080 } : { w: 1280, h: 720 };
}

export function sanitizeDurationSec(value: unknown, fallback = 6): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.max(SCENE_MIN_DURATION_SEC, Math.min(SCENE_MAX_DURATION_SEC, num));
}

export function isSceneIncluded(scene: SceneItem): boolean {
  return scene.includeInVideo !== false;
}

export function getIncludedScenes(scenes: SceneItem[]): SceneItem[] {
  return scenes.filter(isSceneIncluded);
}

export function renumberScenes(scenes: SceneItem[]): SceneItem[] {
  return scenes.map((s, idx) => ({ ...s, sceneNumber: idx + 1 }));
}

export function shuffleScenes(scenes: SceneItem[]): SceneItem[] {
  if (scenes.length <= 1) return renumberScenes([...scenes]);
  const copy = [...scenes];
  // Fisher-Yates shuffle
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  // Guarantee a visible change when there are at least 2 scenes
  const unchanged = copy.every((s, idx) => s.id === scenes[idx].id);
  if (unchanged) {
    const first = copy.shift()!;
    copy.push(first);
  }
  return renumberScenes(copy);
}

export function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 3,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines - 1) {
        break;
      }
    } else {
      line = test;
    }
  }
  const usedWords = lines.join(' ').split(/\s+/).filter(Boolean).length;
  const remaining = words.slice(usedWords).join(' ');
  if (remaining) {
    let finalLine = remaining;
    while (finalLine.length > 3 && ctx.measureText(finalLine).width > maxWidth) {
      finalLine = finalLine.slice(0, -4).trimEnd() + '…';
    }
    lines.push(finalLine);
  }
  return lines.slice(0, maxLines);
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(dw / iw, dh / ih);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

export function drawSceneBackground(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | undefined,
  w: number,
  h: number,
  sceneIndex: number,
  offsetX = 0,
) {
  ctx.save();
  ctx.translate(offsetX, 0);
  if (img) {
    drawImageCover(ctx, img, 0, 0, w, h);
  } else {
    const palettes: Array<[string, string]> = [
      ['#0f172a', '#312e81'],
      ['#0b1120', '#1e3a5f'],
      ['#141925', '#3b1d5e'],
      ['#0c1222', '#0f4c5c'],
    ];
    const [c1, c2] = palettes[sceneIndex % palettes.length];
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}

export function drawSceneOverlays(
  ctx: CanvasRenderingContext2D,
  scene: SceneItem,
  w: number,
  h: number,
  settings: VideoSettings,
) {
  if (settings.showTextOverlay) {
    const padX = Math.round(w * 0.032);
    const titleText = `Scene ${scene.sceneNumber}: ${scene.title || 'Untitled'}`;
    ctx.font = `700 ${Math.round(Math.min(w, h) * 0.034)}px sans-serif`;
    const maxTitleW = w - padX * 2 - 36;
    const titleLines = wrapCanvasLines(ctx, titleText, maxTitleW, 1);
    const boxW = Math.min(w - padX * 2, ctx.measureText(titleLines[0] || '').width + 40);
    const boxH = Math.round(Math.min(w, h) * 0.068);
    ctx.fillStyle = 'rgba(7, 11, 20, 0.72)';
    ctx.fillRect(padX, padX, boxW, boxH);
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    ctx.fillText(titleLines[0] || '', padX + 20, padX + boxH / 2);
  }

  const captionRaw = (scene.narration || scene.dialogue || scene.description || '').trim();
  if (settings.showCaptions && captionRaw) {
    const padX = Math.round(w * 0.032);
    const fontSize = Math.round(Math.min(w, h) * 0.03);
    const lineH = Math.round(fontSize * 1.38);
    ctx.font = `500 ${fontSize}px sans-serif`;
    const lines = wrapCanvasLines(ctx, captionRaw, w - padX * 2 - 44, 3);
    const boxH = lines.length * lineH + 28;
    const boxY = h - boxH - Math.round(h * 0.045);

    // Measured contrast scrim so white captions remain WCAG-readable across bright imagery
    const scrim = ctx.createLinearGradient(0, boxY - 40, 0, h);
    scrim.addColorStop(0, 'rgba(7, 11, 20, 0)');
    scrim.addColorStop(1, 'rgba(7, 11, 20, 0.75)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, boxY - 40, w, h - (boxY - 40));

    ctx.fillStyle = 'rgba(7, 11, 20, 0.80)';
    ctx.fillRect(padX, boxY, w - padX * 2, boxH);
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'top';
    lines.forEach((line, idx) => {
      ctx.fillText(line, padX + 22, boxY + 14 + idx * lineH);
    });
  }
}

export function drawCompleteSceneFrame(
  ctx: CanvasRenderingContext2D,
  scene: SceneItem,
  img: HTMLImageElement | undefined,
  w: number,
  h: number,
  sceneIndex: number,
  settings: VideoSettings,
) {
  ctx.clearRect(0, 0, w, h);
  drawSceneBackground(ctx, img, w, h, sceneIndex, 0);
  drawSceneOverlays(ctx, scene, w, h, settings);
}

export function computeSceneTimeline(
  scenes: SceneItem[],
  sceneAudioDurations: Map<string, number>,
  fullStoryDurationSec: number,
  settings: VideoSettings,
): { entries: TimelineEntry[]; totalDurationSec: number } {
  const mixMode = settings.audioMixMode || 'both';
  const autoFit = settings.autoFitDurations !== false;
  const includePerScene = mixMode === 'per_scene' || mixMode === 'both';
  const includeFullStory = mixMode === 'full_story' || mixMode === 'both';

  let cursor = 0;
  const entries: TimelineEntry[] = scenes.map((scene, index) => {
    const baseDur = sanitizeDurationSec(scene.durationSec, 6);
    const audioDur = includePerScene ? sceneAudioDurations.get(scene.id) || scene.audioDurationSec || 0 : 0;
    const durationSec = autoFit && audioDur > 0 ? Math.max(baseDur, audioDur + 0.35) : baseDur;
    const entry: TimelineEntry = {
      scene,
      index,
      startSec: cursor,
      durationSec,
      endSec: cursor + durationSec,
      narrationDurationSec: audioDur,
    };
    cursor += durationSec;
    return entry;
  });

  // If full-story audio is longer than sum of scene durations and autoFit is enabled, extend the final scene
  if (includeFullStory && autoFit && fullStoryDurationSec > cursor + 0.25 && entries.length > 0) {
    const extra = fullStoryDurationSec + 0.35 - cursor;
    const last = entries[entries.length - 1];
    last.durationSec += extra;
    last.endSec += extra;
    cursor += extra;
  }

  return { entries, totalDurationSec: Math.max(1, cursor) };
}

export function computeFitToMaxDurationPlan(
  allScenes: SceneItem[],
  sceneAudioDurations: Map<string, number>,
  fullStoryDurationSec: number,
  settings: VideoSettings,
  maxSec = VIDEO_MAX_DURATION_SEC,
): {
  fittedScenes: SceneItem[];
  achievable: boolean;
  newTotalSec: number;
  reason?: string;
} {
  const included = getIncludedScenes(allScenes);
  if (!included.length) {
    return { fittedScenes: allScenes, achievable: true, newTotalSec: 0 };
  }

  const mixMode = settings.audioMixMode || 'both';
  const autoFit = settings.autoFitDurations !== false;
  const includePerScene = mixMode === 'per_scene' || mixMode === 'both';

  const floors = new Map<string, number>();
  let minPossibleTotal = 0;
  for (const sc of included) {
    const audioDur = includePerScene
      ? sceneAudioDurations.get(sc.id) || sc.audioDurationSec || 0
      : 0;
    const floor =
      autoFit && audioDur > 0
        ? Math.max(SCENE_MIN_DURATION_SEC, Math.ceil((audioDur + 0.35) * 2) / 2)
        : SCENE_MIN_DURATION_SEC;
    floors.set(sc.id, floor);
    minPossibleTotal += floor;
  }

  const fullAudioFloor =
    (mixMode === 'full_story' || mixMode === 'both') && autoFit ? fullStoryDurationSec : 0;

  if (minPossibleTotal > maxSec || fullAudioFloor > maxSec) {
    return {
      fittedScenes: allScenes,
      achievable: false,
      newTotalSec: Math.max(minPossibleTotal, fullAudioFloor),
      reason:
        fullAudioFloor > maxSec
          ? `Full-story audio (${Math.round(fullAudioFloor)}s) alone exceeds ${maxSec}s.`
          : `Minimum scene durations + attached narration (${Math.round(minPossibleTotal)}s) exceed ${maxSec}s. Exclude or trim some frames first.`,
    };
  }

  const currentTimeline = computeSceneTimeline(included, sceneAudioDurations, fullAudioFloor, settings);
  if (currentTimeline.totalDurationSec <= maxSec) {
    return {
      fittedScenes: allScenes,
      achievable: true,
      newTotalSec: currentTimeline.totalDurationSec,
    };
  }

  const availablePool = Math.max(0, maxSec - minPossibleTotal);
  const currentExcess = Math.max(
    1,
    currentTimeline.entries.reduce(
      (sum, e) => sum + Math.max(0, e.durationSec - (floors.get(e.scene.id) || SCENE_MIN_DURATION_SEC)),
      0,
    ),
  );

  const scaleRatio = availablePool / currentExcess;
  const targetBySceneId = new Map<string, number>();

  for (const entry of currentTimeline.entries) {
    const floor = floors.get(entry.scene.id) || SCENE_MIN_DURATION_SEC;
    const excess = Math.max(0, entry.durationSec - floor);
    // Floor to 0.5s increments so total never overshoots maxSec
    const scaled = Math.max(floor, Math.floor((floor + excess * scaleRatio) * 2) / 2);
    targetBySceneId.set(entry.scene.id, Math.min(SCENE_MAX_DURATION_SEC, scaled));
  }

  const fittedScenes = allScenes.map((sc) => {
    const nextDur = targetBySceneId.get(sc.id);
    return nextDur !== undefined ? { ...sc, durationSec: nextDur } : sc;
  });

  const recomputed = computeSceneTimeline(
    getIncludedScenes(fittedScenes),
    sceneAudioDurations,
    fullAudioFloor,
    settings,
  );

  return {
    fittedScenes,
    achievable: recomputed.totalDurationSec <= maxSec,
    newTotalSec: recomputed.totalDurationSec,
  };
}

export async function measureBlobAudioDuration(blob: Blob): Promise<number> {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      try {
        const ab = await blob.arrayBuffer();
        const decoded = await ctx.decodeAudioData(ab.slice(0));
        return Math.round(decoded.duration * 100) / 100;
      } finally {
        void ctx.close().catch(() => {});
      }
    }
  } catch {
    // Fall through to HTMLAudioElement probe
  }

  return new Promise<number>((resolve) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio();
    audio.preload = 'metadata';
    const done = (val: number) => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(val) && val > 0 ? Math.round(val * 100) / 100 : 0);
    };
    audio.onloadedmetadata = () => done(audio.duration);
    audio.onerror = () => done(0);
    audio.src = url;
  });
}

async function decodeDataUrlToAudioBuffer(ctx: BaseAudioContext, dataUrl: string): Promise<AudioBuffer> {
  const resp = await fetch(dataUrl);
  const buf = await resp.arrayBuffer();
  return ctx.decodeAudioData(buf);
}

function encodeAudioBufferToWav(buffer: AudioBuffer): Uint8Array {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataByteLength = numFrames * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Uint8Array(arrayBuffer);
}

let cachedFfmpeg: FFmpeg | null = null;
let activeProgressHandler: ((p: number) => void) | null = null;

export function terminateActiveFfmpeg(): void {
  activeProgressHandler = null;
  if (cachedFfmpeg) {
    try {
      cachedFfmpeg.terminate();
    } catch {
      // Ignore worker termination errors
    }
    cachedFfmpeg = null;
  }
}

async function getLoadedFFmpeg(onProgress?: (p: number) => void): Promise<FFmpeg> {
  activeProgressHandler = onProgress || null;
  if (cachedFfmpeg && cachedFfmpeg.loaded) {
    return cachedFfmpeg;
  }
  const ff = new FFmpeg();
  ff.on('progress', ({ progress }) => {
    if (activeProgressHandler && Number.isFinite(progress)) {
      activeProgressHandler(Math.max(0, Math.min(1, progress)));
    }
  });

  // Prefer same-origin local core served by Express; fall back to jsDelivr CDN if unreachable
  const candidates = [
    `${window.location.origin}/ffmpeg`,
    'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm',
  ];

  let lastErr: unknown;
  for (const baseURL of candidates) {
    try {
      const coreURL = await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript');
      const wasmURL = await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm');
      await ff.load({ coreURL, wasmURL });
      cachedFfmpeg = ff;
      return ff;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Could not load FFmpeg video encoder core: ${lastErr instanceof Error ? lastErr.message : 'WASM load failed'}`,
  );
}

function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.88): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode video frame.'));
          return;
        }
        blob.arrayBuffer().then((ab) => resolve(new Uint8Array(ab))).catch(reject);
      },
      'image/jpeg',
      quality,
    );
  });
}

async function loadImageSafe(src: string | undefined): Promise<HTMLImageElement | undefined> {
  if (!src) return undefined;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(undefined);
    img.src = src;
  });
}

export async function getServerRenderCapabilities(): Promise<ServerRenderCapabilities> {
  try {
    const resp = await fetch('/api/video/render/capabilities');
    if (!resp.ok) {
      return {
        serverFfmpegAvailable: false,
        maxScenes: VIDEO_MAX_SCENES,
        maxDurationSec: VIDEO_MAX_DURATION_SEC,
      };
    }
    return (await resp.json()) as ServerRenderCapabilities;
  } catch {
    return {
      serverFfmpegAvailable: false,
      maxScenes: VIDEO_MAX_SCENES,
      maxDurationSec: VIDEO_MAX_DURATION_SEC,
    };
  }
}

async function dataUrlToBytes(dataUrl: string): Promise<Uint8Array> {
  const resp = await fetch(dataUrl);
  const ab = await resp.arrayBuffer();
  return new Uint8Array(ab);
}

function inferAudioExt(name: string, dataUrl: string): string {
  const lowerName = (name || '').toLowerCase();
  if (lowerName.endsWith('.wav') || dataUrl.startsWith('data:audio/wav')) return 'wav';
  if (lowerName.endsWith('.ogg') || dataUrl.startsWith('data:audio/ogg')) return 'ogg';
  if (lowerName.endsWith('.m4a') || dataUrl.startsWith('data:audio/mp4') || dataUrl.startsWith('data:audio/m4a')) return 'm4a';
  if (lowerName.endsWith('.webm') || dataUrl.startsWith('data:audio/webm')) return 'webm';
  return 'mp3';
}

async function renderViaServerNativeFfmpeg(params: {
  scenes: SceneItem[];
  settings: VideoSettings;
  imageMap: Map<string, string>;
  audioAssets: AudioAssetRef[];
  musicAssets: AudioAssetRef[];
  isCancelled: () => boolean;
  onProgress: (p: RenderProgress) => void;
}): Promise<{ blob: Blob; totalDurationSec: number; hasAudio: boolean; sceneCount: number; engine: 'server' }> {
  const { scenes, settings, imageMap, audioAssets, musicAssets, isCancelled, onProgress } = params;
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in required for server FFmpeg rendering.');
  }
  const getToken = () => user.getIdToken();

  onProgress({
    stage: 'preparing',
    engine: 'server',
    message: `Preparing ${scenes.length} scene frame(s) and audio metadata...`,
    percent: 4,
  });

  const resolutionPreset = settings.resolutionPreset === '1080p' ? '1080p' : '720p';
  const fps = settings.fps === 30 ? 30 : 24;
  const { w, h } = getVideoDimensions(settings.aspectRatio, resolutionPreset);
  const mixMode = settings.audioMixMode || 'both';
  const includePerScene = mixMode === 'per_scene' || mixMode === 'both';
  const includeFullStory = mixMode === 'full_story' || mixMode === 'both';

  // Collect referenced audio durations cleanly without giant PCM allocations
  const sceneAudioUploads = new Map<string, { key: string; bytes: Uint8Array; durationSec: number }>();
  const sceneAudioDurations = new Map<string, number>();

  if (includePerScene) {
    for (let i = 0; i < scenes.length; i++) {
      if (isCancelled()) throw new Error('CANCELLED');
      const sc = scenes[i];
      if (!sc.audioAssetId) continue;
      const asset = audioAssets.find((a) => a.id === sc.audioAssetId);
      if (!asset) continue;
      try {
        const bytes = await dataUrlToBytes(asset.dataUrl);
        let dur = sc.audioDurationSec || 0;
        if (!dur || dur <= 0) {
          dur = await measureBlobAudioDuration(new Blob([bytes.slice()]));
        }
        const key = `aud_sc_${String(i + 1).padStart(2, '0')}.${inferAudioExt(asset.name, asset.dataUrl)}`;
        sceneAudioUploads.set(sc.id, { key, bytes, durationSec: dur });
        if (dur > 0) sceneAudioDurations.set(sc.id, dur);
      } catch {
        // Ignore corrupt clip cleanly
      }
    }
  }

  let fullStoryUpload: { key: string; bytes: Uint8Array; durationSec: number } | null = null;
  if (includeFullStory && settings.fullStoryAudioAssetId) {
    const asset = audioAssets.find((a) => a.id === settings.fullStoryAudioAssetId);
    if (asset) {
      try {
        const bytes = await dataUrlToBytes(asset.dataUrl);
        const dur = await measureBlobAudioDuration(new Blob([bytes.slice()]));
        fullStoryUpload = {
          key: `aud_full.${inferAudioExt(asset.name, asset.dataUrl)}`,
          bytes,
          durationSec: dur,
        };
      } catch {
        fullStoryUpload = null;
      }
    }
  }

  let bgMusicUpload: { key: string; bytes: Uint8Array } | null = null;
  if (settings.bgMusicAssetId) {
    const asset = musicAssets.find((m) => m.id === settings.bgMusicAssetId);
    if (asset) {
      try {
        const bytes = await dataUrlToBytes(asset.dataUrl);
        bgMusicUpload = {
          key: `bgm_track.${inferAudioExt(asset.name, asset.dataUrl)}`,
          bytes,
        };
      } catch {
        bgMusicUpload = null;
      }
    }
  }

  const timelineCheck = computeSceneTimeline(
    scenes,
    sceneAudioDurations,
    fullStoryUpload?.durationSec || 0,
    settings,
  );
  if (timelineCheck.totalDurationSec > VIDEO_MAX_DURATION_SEC + 0.5) {
    throw new Error(
      `Total video duration (${Math.round(timelineCheck.totalDurationSec)}s) exceeds the 10-minute (600s) limit. Adjust frame durations or click "Fit to 10:00".`,
    );
  }

  // Render pre-composited scene JPEGs one-by-one (zero multi-image RAM bloat)
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const frameUploads: Array<{ key: string; bytes: Uint8Array }> = [];

  for (let i = 0; i < scenes.length; i++) {
    if (isCancelled()) throw new Error('CANCELLED');
    const sc = scenes[i];
    const src = sc.mediaAssetId ? imageMap.get(sc.mediaAssetId) : undefined;
    const img = await loadImageSafe(src);
    drawCompleteSceneFrame(ctx, sc, img, w, h, i, settings);
    const jpegBytes = await canvasToJpegBytes(canvas, 0.9);
    frameUploads.push({
      key: `scene_${String(i + 1).padStart(2, '0')}.jpg`,
      bytes: jpegBytes,
    });
    onProgress({
      stage: 'rendering_frames',
      engine: 'server',
      message: `Compositing frame ${i + 1} of ${scenes.length}...`,
      percent: 6 + Math.round(((i + 1) / scenes.length) * 14),
    });
  }

  if (isCancelled()) throw new Error('CANCELLED');

  // Start authenticated server render job
  const token = await getToken();
  const startResp = await fetch('/api/video/render/start', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      aspectRatio: settings.aspectRatio,
      resolutionPreset,
      fps,
      transition: settings.transition,
      audioMixMode: settings.audioMixMode || 'both',
      autoFitDurations: settings.autoFitDurations !== false,
      bgMusicVolume: settings.bgMusicVolume ?? 0.25,
      fullStoryAudioKey: fullStoryUpload?.key,
      fullStoryDurationSec: fullStoryUpload?.durationSec,
      bgMusicKey: bgMusicUpload?.key,
      scenes: scenes.map((sc, i) => ({
        id: sc.id,
        sceneNumber: i + 1,
        durationSec: sanitizeDurationSec(sc.durationSec, 6),
        imageKey: frameUploads[i].key,
        audioKey: sceneAudioUploads.get(sc.id)?.key,
        audioDurationSec: sceneAudioUploads.get(sc.id)?.durationSec,
      })),
    }),
  });

  if (!startResp.ok) {
    const errPayload = (await startResp.json().catch(() => ({}))) as { error?: string; code?: string };
    const err = new Error(errPayload.error || `Server render init failed (${startResp.status})`);
    (err as Error & { code?: string }).code = errPayload.code;
    throw err;
  }

  const { jobId } = (await startResp.json()) as { jobId: string };
  const cancelOnServer = async () => {
    try {
      const t = await getToken();
      await fetch(`/api/video/render/${jobId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${t}` },
      });
    } catch {
      // Ignore cancel cleanup failure
    }
  };

  try {
    const allUploads: Array<{ key: string; bytes: Uint8Array }> = [
      ...frameUploads,
      ...Array.from(sceneAudioUploads.values()).map((a) => ({ key: a.key, bytes: a.bytes })),
      ...(fullStoryUpload ? [{ key: fullStoryUpload.key, bytes: fullStoryUpload.bytes }] : []),
      ...(bgMusicUpload ? [{ key: bgMusicUpload.key, bytes: bgMusicUpload.bytes }] : []),
    ];

    for (let i = 0; i < allUploads.length; i++) {
      if (isCancelled()) {
        await cancelOnServer();
        throw new Error('CANCELLED');
      }
      const item = allUploads[i];
      const upToken = await getToken();
      const upResp = await fetch(
        `/api/video/render/${jobId}/asset?key=${encodeURIComponent(item.key)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            Authorization: `Bearer ${upToken}`,
          },
          body: new Uint8Array(item.bytes),
        },
      );
      if (!upResp.ok) {
        const p = (await upResp.json().catch(() => ({}))) as { error?: string };
        throw new Error(p.error || `Failed uploading ${item.key}`);
      }
      onProgress({
        stage: 'uploading',
        engine: 'server',
        message: `Uploading asset ${i + 1} of ${allUploads.length} to native encoder...`,
        percent: 20 + Math.round(((i + 1) / allUploads.length) * 18),
      });
    }

    if (isCancelled()) {
      await cancelOnServer();
      throw new Error('CANCELLED');
    }

    // Trigger native FFmpeg execution
    const runToken = await getToken();
    const runResp = await fetch(`/api/video/render/${jobId}/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${runToken}` },
    });
    if (!runResp.ok) {
      const p = (await runResp.json().catch(() => ({}))) as { error?: string };
      throw new Error(p.error || 'Failed to launch native FFmpeg job.');
    }

    // Poll progress until complete or failed
    let completedMeta: {
      totalDurationSec: number;
      sceneCount: number;
      hasAudio: boolean;
    } | null = null;

    while (!completedMeta) {
      if (isCancelled()) {
        await cancelOnServer();
        throw new Error('CANCELLED');
      }
      await new Promise((r) => setTimeout(r, 750));
      if (isCancelled()) {
        await cancelOnServer();
        throw new Error('CANCELLED');
      }

      const stToken = await getToken();
      const stResp = await fetch(`/api/video/render/${jobId}/status`, {
        headers: { Authorization: `Bearer ${stToken}` },
      });
      if (!stResp.ok) {
        const p = (await stResp.json().catch(() => ({}))) as { error?: string };
        throw new Error(p.error || 'Lost contact with server render job.');
      }
      const st = (await stResp.json()) as {
        status: 'uploading' | 'running' | 'completed' | 'failed' | 'cancelled';
        progress?: RenderProgress;
        outputReady?: boolean;
        error?: string;
        totalDurationSec: number;
        sceneCount: number;
        hasAudio: boolean;
      };

      if (st.progress) {
        onProgress({
          ...st.progress,
          engine: 'server',
          percent: Math.max(38, Math.min(96, st.progress.percent)),
        });
      }

      if (st.status === 'failed') {
        throw new Error(st.error || 'Native server FFmpeg render failed.');
      }
      if (st.status === 'cancelled') {
        throw new Error('CANCELLED');
      }
      if (st.status === 'completed' && st.outputReady) {
        completedMeta = {
          totalDurationSec: st.totalDurationSec,
          sceneCount: st.sceneCount,
          hasAudio: st.hasAudio,
        };
      }
    }

    onProgress({
      stage: 'finalizing',
      engine: 'server',
      message: 'Downloading rendered MP4...',
      percent: 98,
    });

    const dlToken = await getToken();
    const dlResp = await fetch(`/api/video/render/${jobId}/download`, {
      headers: { Authorization: `Bearer ${dlToken}` },
    });
    if (!dlResp.ok) {
      throw new Error('Failed to download rendered MP4 from server.');
    }
    const blob = await dlResp.blob();
    if (blob.size < 1024) {
      throw new Error('Downloaded MP4 file was unexpectedly empty.');
    }

    onProgress({ stage: 'finalizing', engine: 'server', message: 'Complete', percent: 100 });
    return {
      blob,
      totalDurationSec: completedMeta.totalDurationSec,
      hasAudio: completedMeta.hasAudio,
      sceneCount: completedMeta.sceneCount,
      engine: 'server',
    };
  } catch (err) {
    if (isCancelled() || (err instanceof Error && err.message === 'CANCELLED')) {
      await cancelOnServer();
    }
    throw err;
  }
}

export async function renderProjectMp4(params: {
  scenes: SceneItem[];
  settings: VideoSettings;
  imageMap: Map<string, string>;
  audioAssets: AudioAssetRef[];
  musicAssets: AudioAssetRef[];
  isCancelled: () => boolean;
  onProgress: (p: RenderProgress) => void;
}): Promise<{
  blob: Blob;
  totalDurationSec: number;
  hasAudio: boolean;
  sceneCount: number;
  engine: 'server' | 'browser';
}> {
  const { scenes: rawScenes, settings, imageMap, audioAssets, musicAssets, isCancelled, onProgress } = params;
  const scenes = getIncludedScenes(rawScenes);
  if (!scenes.length) {
    throw new Error('Select at least one scene to include before rendering a video.');
  }
  if (scenes.length > VIDEO_MAX_SCENES) {
    throw new Error(`A video project can render up to ${VIDEO_MAX_SCENES} scenes at once.`);
  }

  const preferredEngine = settings.renderEngine || 'auto';
  if (preferredEngine !== 'browser' && auth.currentUser) {
    const caps = await getServerRenderCapabilities();
    if (caps.serverFfmpegAvailable) {
      try {
        return await renderViaServerNativeFfmpeg({
          scenes,
          settings,
          imageMap,
          audioAssets,
          musicAssets,
          isCancelled,
          onProgress,
        });
      } catch (err) {
        const code = (err as Error & { code?: string })?.code;
        if (preferredEngine === 'server' || (err instanceof Error && err.message === 'CANCELLED') || isCancelled()) {
          throw err;
        }
        if (code && code !== 'FFMPEG_UNAVAILABLE') {
          throw err;
        }
        // In 'auto' mode, only fall back if server native encoder became unavailable
        if (code !== 'FFMPEG_UNAVAILABLE') {
          throw err;
        }
      }
    } else if (preferredEngine === 'server') {
      throw new Error('Server native FFmpeg is unavailable on this host. Switch Engine to "Auto" or "Browser FFmpeg.wasm".');
    }
  }

  // Fallback: Browser FFmpeg.wasm pipeline (with rolling 2-image memory ceiling)
  onProgress({
    stage: 'preparing',
    engine: 'browser',
    message: 'Loading scene audio tracks for browser fallback encoder...',
    percent: 5,
  });

  const sampleRate = 44100;
  const probeCtx = new OfflineAudioContext(2, sampleRate, sampleRate);

  const mixMode = settings.audioMixMode || 'both';
  const includePerScene = mixMode === 'per_scene' || mixMode === 'both';
  const includeFullStory = mixMode === 'full_story' || mixMode === 'both';

  const decodedSceneAudio = new Map<string, AudioBuffer>();
  const sceneAudioDurations = new Map<string, number>();

  if (includePerScene) {
    for (const sc of scenes) {
      if (isCancelled()) throw new Error('CANCELLED');
      if (!sc.audioAssetId) continue;
      const asset = audioAssets.find((a) => a.id === sc.audioAssetId);
      if (!asset) continue;
      try {
        const buf = await decodeDataUrlToAudioBuffer(probeCtx, asset.dataUrl);
        decodedSceneAudio.set(sc.id, buf);
        sceneAudioDurations.set(sc.id, buf.duration);
      } catch {
        // Skip unreadable clip cleanly
      }
    }
  }

  let decodedFullStory: AudioBuffer | null = null;
  if (includeFullStory && settings.fullStoryAudioAssetId) {
    const asset = audioAssets.find((a) => a.id === settings.fullStoryAudioAssetId);
    if (asset) {
      try {
        decodedFullStory = await decodeDataUrlToAudioBuffer(probeCtx, asset.dataUrl);
      } catch {
        decodedFullStory = null;
      }
    }
  }

  let decodedMusic: AudioBuffer | null = null;
  if (settings.bgMusicAssetId) {
    const asset = musicAssets.find((m) => m.id === settings.bgMusicAssetId);
    if (asset) {
      try {
        decodedMusic = await decodeDataUrlToAudioBuffer(probeCtx, asset.dataUrl);
      } catch {
        decodedMusic = null;
      }
    }
  }

  const { entries, totalDurationSec } = computeSceneTimeline(
    scenes,
    sceneAudioDurations,
    decodedFullStory?.duration || 0,
    settings,
  );

  if (totalDurationSec > VIDEO_MAX_DURATION_SEC + 0.5) {
    throw new Error(
      `Total video duration (${Math.round(totalDurationSec)}s) exceeds the 10-minute (600s) limit. Use "Fit to 10:00" first.`,
    );
  }

  const hasAudio = decodedSceneAudio.size > 0 || decodedFullStory !== null || decodedMusic !== null;

  let masterWavBytes: Uint8Array | null = null;
  if (hasAudio) {
    onProgress({
      stage: 'mixing_audio',
      engine: 'browser',
      message: 'Mixing narration and background music...',
      percent: 18,
    });
    const totalFrames = Math.max(sampleRate, Math.ceil(totalDurationSec * sampleRate));
    const mixCtx = new OfflineAudioContext(2, totalFrames, sampleRate);

    if (includePerScene) {
      for (const entry of entries) {
        const buf = decodedSceneAudio.get(entry.scene.id);
        if (!buf) continue;
        const src = mixCtx.createBufferSource();
        src.buffer = buf;
        const gain = mixCtx.createGain();
        gain.gain.value = 1.0;
        src.connect(gain);
        gain.connect(mixCtx.destination);
        src.start(entry.startSec);
      }
    }

    if (decodedFullStory) {
      const src = mixCtx.createBufferSource();
      src.buffer = decodedFullStory;
      const gain = mixCtx.createGain();
      gain.gain.value = includePerScene && decodedSceneAudio.size > 0 ? 0.65 : 1.0;
      src.connect(gain);
      gain.connect(mixCtx.destination);
      src.start(0);
    }

    if (decodedMusic) {
      const musicSrc = mixCtx.createBufferSource();
      musicSrc.buffer = decodedMusic;
      musicSrc.loop = true;
      const musicGain = mixCtx.createGain();
      const targetVol = Math.max(0, Math.min(1, settings.bgMusicVolume ?? 0.25));
      musicGain.gain.setValueAtTime(targetVol, 0);
      if (totalDurationSec > 2) {
        musicGain.gain.setValueAtTime(targetVol, Math.max(0, totalDurationSec - 1.5));
        musicGain.gain.linearRampToValueAtTime(0.001, totalDurationSec);
      }
      musicSrc.connect(musicGain);
      musicGain.connect(mixCtx.destination);
      musicSrc.start(0);
      musicSrc.stop(totalDurationSec);
    }

    const renderedBuffer = await mixCtx.startRendering();
    masterWavBytes = encodeAudioBufferToWav(renderedBuffer);
  }

  if (isCancelled()) throw new Error('CANCELLED');

  onProgress({
    stage: 'loading_ffmpeg',
    engine: 'browser',
    message: 'Initializing browser MP4 encoder (FFmpeg.wasm)...',
    percent: 30,
  });
  const ffmpeg = await getLoadedFFmpeg((encRatio) => {
    const mapped = 62 + Math.round(encRatio * 34);
    onProgress({
      stage: 'encoding_mp4',
      engine: 'browser',
      message: `Encoding MP4 (${entries.length} scenes${hasAudio ? ' & audio' : ''})...`,
      percent: mapped,
    });
  });

  if (isCancelled()) throw new Error('CANCELLED');

  onProgress({
    stage: 'rendering_frames',
    engine: 'browser',
    message: 'Rendering scene frames sequentially...',
    percent: 40,
  });
  const resolutionPreset = settings.resolutionPreset === '1080p' ? '1080p' : '720p';
  const fps = settings.fps === 30 ? 30 : 24;
  const { w, h } = getVideoDimensions(settings.aspectRatio, resolutionPreset);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const writtenFiles: string[] = [];
  try {
    const concatLines: string[] = [];
    let frameCounter = 0;

    const writeFrame = async (durationSec: number) => {
      if (isCancelled()) throw new Error('CANCELLED');
      frameCounter += 1;
      const fname = `f_${String(frameCounter).padStart(4, '0')}.jpg`;
      const bytes = await canvasToJpegBytes(canvas, 0.88);
      await ffmpeg.writeFile(fname, bytes);
      writtenFiles.push(fname);
      concatLines.push(`file '${fname}'`);
      concatLines.push(`duration ${Math.max(0.04, durationSec).toFixed(4)}`);
      return fname;
    };

    let lastHoldFile = '';
    const transSteps = 8;
    const transTotalSec = 0.48;
    let prevImg: HTMLImageElement | undefined;

    for (let i = 0; i < entries.length; i++) {
      if (isCancelled()) throw new Error('CANCELLED');
      const entry = entries[i];
      const currSrc = entry.scene.mediaAssetId ? imageMap.get(entry.scene.mediaAssetId) : undefined;
      const currImg = await loadImageSafe(currSrc);
      const prevEntry = i > 0 ? entries[i - 1] : null;

      const showTransition = i > 0 && settings.transition !== 'cut' && entry.durationSec > transTotalSec + 0.5;
      if (showTransition && prevEntry) {
        const stepDur = transTotalSec / transSteps;
        for (let t = 1; t <= transSteps; t++) {
          if (isCancelled()) throw new Error('CANCELLED');
          const alpha = t / (transSteps + 1);
          ctx.clearRect(0, 0, w, h);
          if (settings.transition === 'fade') {
            drawSceneBackground(ctx, prevImg, w, h, prevEntry.index, 0);
            ctx.save();
            ctx.globalAlpha = alpha;
            drawSceneBackground(ctx, currImg, w, h, entry.index, 0);
            ctx.restore();
          } else {
            const shift = Math.round(w * alpha);
            drawSceneBackground(ctx, prevImg, w, h, prevEntry.index, -shift);
            drawSceneBackground(ctx, currImg, w, h, entry.index, w - shift);
          }
          drawSceneOverlays(ctx, entry.scene, w, h, settings);
          await writeFrame(stepDur);
        }
      }

      const holdDur = showTransition ? Math.max(0.25, entry.durationSec - transTotalSec) : entry.durationSec;
      drawCompleteSceneFrame(ctx, entry.scene, currImg, w, h, entry.index, settings);
      lastHoldFile = await writeFrame(holdDur);

      // Release reference to previous image so browser can GC decoded bitmaps on 50-frame runs
      prevImg = currImg;

      const framePct = 40 + Math.round(((i + 1) / entries.length) * 18);
      onProgress({
        stage: 'rendering_frames',
        engine: 'browser',
        message: `Prepared scene ${i + 1} of ${entries.length}...`,
        percent: framePct,
      });
    }

    if (lastHoldFile) {
      concatLines.push(`file '${lastHoldFile}'`);
    }

    const concatBytes = new TextEncoder().encode(concatLines.join('\n'));
    await ffmpeg.writeFile('concat.txt', concatBytes);
    writtenFiles.push('concat.txt');

    if (masterWavBytes) {
      await ffmpeg.writeFile('master_audio.wav', masterWavBytes);
      writtenFiles.push('master_audio.wav');
    }

    if (isCancelled()) throw new Error('CANCELLED');

    onProgress({
      stage: 'encoding_mp4',
      engine: 'browser',
      message: `Encoding ${entries.length} scenes${hasAudio ? ' with merged audio' : ''} to MP4...`,
      percent: 62,
    });

    const args = ['-f', 'concat', '-safe', '0', '-i', 'concat.txt'];
    if (masterWavBytes) {
      args.push('-i', 'master_audio.wav');
    }
    args.push(
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-tune', 'stillimage',
      '-crf', '24',
      '-pix_fmt', 'yuv420p',
      '-vf', `fps=${fps},scale=${w}:${h}`,
    );
    if (masterWavBytes) {
      args.push('-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2', '-map', '0:v:0', '-map', '1:a:0');
    } else {
      args.push('-an');
    }
    args.push('-t', totalDurationSec.toFixed(2), '-movflags', '+faststart', '-y', 'output.mp4');

    const exitCode = await ffmpeg.exec(args);
    if (isCancelled()) {
      throw new Error('CANCELLED');
    }
    if (exitCode !== 0) {
      throw new Error(`Browser FFmpeg encoding failed (exit ${exitCode}). Switch to Server FFmpeg in Advanced Rendering Settings for long videos.`);
    }

    onProgress({ stage: 'finalizing', engine: 'browser', message: 'Finalizing MP4 download...', percent: 97 });
    const rawOut = await ffmpeg.readFile('output.mp4');
    if (isCancelled()) {
      throw new Error('CANCELLED');
    }
    const outBytes = rawOut instanceof Uint8Array ? rawOut : new TextEncoder().encode(String(rawOut));
    const safeCopy = new Uint8Array(outBytes.byteLength);
    safeCopy.set(outBytes);
    const blob = new Blob([safeCopy], { type: 'video/mp4' });

    if (blob.size < 1024) {
      throw new Error('Rendered MP4 file was unexpectedly empty.');
    }

    onProgress({ stage: 'finalizing', engine: 'browser', message: 'Complete', percent: 100 });
    return { blob, totalDurationSec, hasAudio, sceneCount: entries.length, engine: 'browser' };
  } finally {
    if (cachedFfmpeg === ffmpeg && ffmpeg.loaded) {
      for (const f of [...writtenFiles, 'output.mp4']) {
        await ffmpeg.deleteFile(f).catch(() => {});
      }
    }
  }
}
