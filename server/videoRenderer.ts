import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SCENE_MAX_DURATION_SEC,
  SCENE_MIN_DURATION_SEC,
  VIDEO_MAX_DURATION_SEC,
  VIDEO_MAX_SCENES,
} from '../shared/studioLimits.ts';

export type RenderAspectRatio = '16:9' | '9:16' | '1:1';
export type RenderResolutionPreset = '720p' | '1080p';
export type RenderTransition = 'fade' | 'slide' | 'cut';
export type AudioMixMode = 'per_scene' | 'full_story' | 'both';

export interface ServerRenderSceneSpec {
  id: string;
  sceneNumber: number;
  durationSec: number;
  imageKey: string;
  audioKey?: string;
  audioDurationSec?: number;
}

export interface ServerRenderTimelineSegment {
  imageKey: string;
  durationSec: number;
}

export interface ServerRenderJobSpec {
  aspectRatio: RenderAspectRatio;
  resolutionPreset?: RenderResolutionPreset;
  fps?: 24 | 30;
  transition: RenderTransition;
  audioMixMode?: AudioMixMode;
  autoFitDurations?: boolean;
  bgMusicVolume?: number;
  fullStoryAudioKey?: string;
  fullStoryDurationSec?: number;
  bgMusicKey?: string;
  scenes: ServerRenderSceneSpec[];
  timelineSegments?: ServerRenderTimelineSegment[];
}

export interface ServerTimelineEntry {
  scene: ServerRenderSceneSpec;
  index: number;
  startSec: number;
  durationSec: number;
  endSec: number;
  narrationDurationSec: number;
}

export interface ServerRenderProgress {
  stage: 'preparing' | 'uploading' | 'mixing_audio' | 'rendering_frames' | 'encoding_mp4' | 'finalizing';
  message: string;
  percent: number;
}

export interface FfprobeStreamSummary {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  sample_rate?: string;
  channels?: number;
  duration?: string;
  nb_frames?: string;
}

export interface FfprobeResult {
  format: {
    format_name?: string;
    duration?: string;
    size?: string;
    bit_rate?: string;
  };
  streams: FfprobeStreamSummary[];
}

const SAFE_KEY_RE = /^[a-zA-Z0-9_-]{2,80}(\.[a-z0-9]{2,5})?$/;
const JOB_TTL_MS = 15 * 60 * 1000;

export function sanitizeAssetKey(raw: string): string {
  const cleaned = String(raw || '').trim();
  if (!SAFE_KEY_RE.test(cleaned) || cleaned.includes('..')) {
    throw new Error(`Invalid asset key: "${cleaned.slice(0, 40)}"`);
  }
  return cleaned;
}

export function getServerVideoDimensions(
  aspectRatio: RenderAspectRatio,
  preset: RenderResolutionPreset = '720p',
): { w: number; h: number } {
  const is1080 = preset === '1080p';
  if (aspectRatio === '9:16') return is1080 ? { w: 1080, h: 1920 } : { w: 720, h: 1280 };
  if (aspectRatio === '1:1') return is1080 ? { w: 1080, h: 1080 } : { w: 720, h: 720 };
  return is1080 ? { w: 1920, h: 1080 } : { w: 1280, h: 720 };
}

export function clampSceneDurationSec(val: unknown, fallback = 6): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(SCENE_MIN_DURATION_SEC, Math.min(SCENE_MAX_DURATION_SEC, n));
}

export function computeServerSceneTimeline(spec: ServerRenderJobSpec): {
  entries: ServerTimelineEntry[];
  totalDurationSec: number;
} {
  const mixMode = spec.audioMixMode || 'both';
  const autoFit = spec.autoFitDurations !== false;
  const includePerScene = mixMode === 'per_scene' || mixMode === 'both';
  const includeFullStory = mixMode === 'full_story' || mixMode === 'both';

  let cursor = 0;
  const entries: ServerTimelineEntry[] = spec.scenes.map((scene, index) => {
    const baseDur = clampSceneDurationSec(scene.durationSec, 6);
    const audioDur = includePerScene && scene.audioKey ? Math.max(0, Number(scene.audioDurationSec) || 0) : 0;
    const durationSec = autoFit && audioDur > 0 ? Math.max(baseDur, audioDur + 0.35) : baseDur;
    const entry: ServerTimelineEntry = {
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

  const fullDur = Math.max(0, Number(spec.fullStoryDurationSec) || 0);
  if (includeFullStory && autoFit && spec.fullStoryAudioKey && fullDur > cursor + 0.25 && entries.length > 0) {
    const extra = fullDur + 0.35 - cursor;
    const last = entries[entries.length - 1];
    last.durationSec += extra;
    last.endSec += extra;
    cursor += extra;
  }

  return { entries, totalDurationSec: Math.max(1, cursor) };
}

let cachedFfmpegAvailable: boolean | null = null;

export async function isServerFfmpegAvailable(): Promise<boolean> {
  if (cachedFfmpegAvailable !== null) return cachedFfmpegAvailable;
  cachedFfmpegAvailable = await new Promise<boolean>((resolve) => {
    const proc = spawn('ffmpeg', ['-version'], { stdio: 'ignore' });
    proc.on('error', () => resolve(false));
    proc.on('close', (code) => resolve(code === 0));
  });
  return cachedFfmpegAvailable;
}

export async function probeMediaFile(filePath: string): Promise<FfprobeResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => {
      stdout += String(d);
    });
    proc.stderr.on('data', (d) => {
      stderr += String(d);
    });
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffprobe exited with code ${code}: ${stderr.slice(0, 300)}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout) as FfprobeResult);
      } catch (err) {
        reject(err);
      }
    });
  });
}

function runFfmpegCommand(
  args: string[],
  opts: {
    cwd: string;
    totalDurationSec?: number;
    onTimeSec?: (sec: number) => void;
    abortSignal?: AbortSignal;
    onSpawn?: (proc: ChildProcess) => void;
  },
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (opts.abortSignal?.aborted) {
      reject(new Error('CANCELLED'));
      return;
    }

    const proc = spawn('ffmpeg', args, {
      cwd: opts.cwd,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    opts.onSpawn?.(proc);

    let stderrTail = '';
    const onAbort = () => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Ignore kill error
      }
    };
    opts.abortSignal?.addEventListener('abort', onAbort, { once: true });

    proc.stderr.on('data', (chunk) => {
      const text = String(chunk);
      stderrTail = (stderrTail + text).slice(-2500);
      if (opts.onTimeSec) {
        const match = text.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (match) {
          const sec = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
          if (Number.isFinite(sec)) {
            opts.onTimeSec(sec);
          }
        }
      }
    });

    proc.on('error', (err) => {
      opts.abortSignal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    proc.on('close', (code) => {
      opts.abortSignal?.removeEventListener('abort', onAbort);
      if (opts.abortSignal?.aborted) {
        reject(new Error('CANCELLED'));
        return;
      }
      if (code !== 0) {
        reject(new Error(`Native FFmpeg failed (exit ${code}): ${stderrTail.trim().slice(-400)}`));
        return;
      }
      resolve();
    });
  });
}

async function generateTransitionPairFrames(opts: {
  jobDir: string;
  prevPath: string;
  currPath: string;
  w: number;
  h: number;
  transition: 'fade' | 'slide';
  steps: number;
  prefix: string;
  abortSignal?: AbortSignal;
}): Promise<string[]> {
  const { jobDir, prevPath, currPath, w, h, transition, steps, prefix, abortSignal } = opts;
  const outPattern = path.join(jobDir, `${prefix}_%02d.jpg`);
  const transDur = 0.48;
  const fps = Math.max(10, Math.round(steps / transDur));
  const xfadeName = transition === 'slide' ? 'slideleft' : 'fade';

  // Build exact N transition frames using xfade over two short 0.5s scaled clips
  const filter = [
    `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=yuv420p[v0]`,
    `[1:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=yuv420p[v1]`,
    `[v0][v1]xfade=transition=${xfadeName}:duration=${transDur}:offset=0.04,fps=${fps}[tx]`,
  ].join(';');

  await runFfmpegCommand(
    [
      '-y',
      '-loop', '1', '-t', '0.55', '-i', prevPath,
      '-loop', '1', '-t', '0.55', '-i', currPath,
      '-filter_complex', filter,
      '-map', '[tx]',
      '-frames:v', String(steps),
      '-q:v', '4',
      outPattern,
    ],
    { cwd: jobDir, abortSignal },
  );

  const files: string[] = [];
  for (let i = 1; i <= steps; i++) {
    const f = path.join(jobDir, `${prefix}_${String(i).padStart(2, '0')}.jpg`);
    if (fs.existsSync(f)) files.push(f);
  }
  return files;
}

export async function executeNativeFfmpegRender(
  jobDir: string,
  spec: ServerRenderJobSpec,
  onProgress?: (p: ServerRenderProgress) => void,
  abortSignal?: AbortSignal,
  onSpawnChild?: (proc: ChildProcess) => void,
): Promise<{
  outputPath: string;
  totalDurationSec: number;
  sceneCount: number;
  hasAudio: boolean;
}> {
  if (!spec.scenes.length) {
    throw new Error('Select at least one scene before rendering a video.');
  }
  if (spec.scenes.length > VIDEO_MAX_SCENES) {
    throw new Error(`A video project can include at most ${VIDEO_MAX_SCENES} scenes.`);
  }

  const { entries, totalDurationSec } = computeServerSceneTimeline(spec);
  if (totalDurationSec > VIDEO_MAX_DURATION_SEC + 0.5) {
    throw new Error(
      `Estimated duration (${Math.round(totalDurationSec)}s) exceeds the ${VIDEO_MAX_DURATION_SEC}s (10-minute) limit. Shorten frames or use "Fit to 10:00".`,
    );
  }

  const { w, h } = getServerVideoDimensions(spec.aspectRatio, spec.resolutionPreset || '720p');
  const fps = spec.fps === 30 ? 30 : 24;
  const mixMode = spec.audioMixMode || 'both';
  const includePerScene = mixMode === 'per_scene' || mixMode === 'both';
  const includeFullStory = mixMode === 'full_story' || mixMode === 'both';

  // Verify declared assets exist on disk inside jobDir
  const resolveAssetPath = (key: string): string => {
    const safe = sanitizeAssetKey(key);
    const resolved = path.resolve(jobDir, safe);
    if (!resolved.startsWith(path.resolve(jobDir) + path.sep)) {
      throw new Error('Unsafe asset path.');
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Missing uploaded asset "${safe}" for rendering.`);
    }
    return resolved;
  };

  onProgress?.({
    stage: 'preparing',
    message: `Preparing ${entries.length} frames for native FFmpeg render...`,
    percent: 12,
  });

  // 1. Build concat.txt (using explicit segments if provided, or generating transition frames if needed)
  const concatLines: string[] = [];
  let lastConcatFile = '';

  if (spec.timelineSegments && spec.timelineSegments.length > 0) {
    const segSum = spec.timelineSegments.reduce((acc, s) => acc + Math.max(0.04, s.durationSec), 0);
    if (segSum > VIDEO_MAX_DURATION_SEC + 1) {
      throw new Error(`Timeline segments total (${segSum.toFixed(1)}s) exceeds 600s limit.`);
    }
    for (const seg of spec.timelineSegments) {
      const p = resolveAssetPath(seg.imageKey);
      const dur = Math.max(0.04, Number(seg.durationSec) || 0.04);
      concatLines.push(`file '${p.replace(/'/g, "'\\''")}'`);
      concatLines.push(`duration ${dur.toFixed(4)}`);
      lastConcatFile = p;
    }
  } else {
    const transTotalSec = 0.48;
    const transSteps = 8;
    for (let i = 0; i < entries.length; i++) {
      if (abortSignal?.aborted) throw new Error('CANCELLED');
      const entry = entries[i];
      const currPath = resolveAssetPath(entry.scene.imageKey);
      const prevEntry = i > 0 ? entries[i - 1] : null;
      const showTrans =
        Boolean(prevEntry) &&
        spec.transition !== 'cut' &&
        entry.durationSec > transTotalSec + 0.5;

      if (showTrans && prevEntry) {
        const prevPath = resolveAssetPath(prevEntry.scene.imageKey);
        const txFiles = await generateTransitionPairFrames({
          jobDir,
          prevPath,
          currPath,
          w,
          h,
          transition: spec.transition as 'fade' | 'slide',
          steps: transSteps,
          prefix: `tx_${String(i).padStart(3, '0')}`,
          abortSignal,
        });
        const stepDur = transTotalSec / Math.max(1, txFiles.length);
        for (const tf of txFiles) {
          concatLines.push(`file '${tf.replace(/'/g, "'\\''")}'`);
          concatLines.push(`duration ${stepDur.toFixed(4)}`);
          lastConcatFile = tf;
        }
        onProgress?.({
          stage: 'rendering_frames',
          message: `Rendered transition ${i} of ${entries.length - 1}...`,
          percent: 15 + Math.round((i / entries.length) * 20),
        });
      }

      const holdDur = showTrans
        ? Math.max(0.25, entry.durationSec - transTotalSec)
        : entry.durationSec;
      concatLines.push(`file '${currPath.replace(/'/g, "'\\''")}'`);
      concatLines.push(`duration ${holdDur.toFixed(4)}`);
      lastConcatFile = currPath;
    }
  }

  if (lastConcatFile) {
    concatLines.push(`file '${lastConcatFile.replace(/'/g, "'\\''")}'`);
  }

  const concatPath = path.join(jobDir, 'concat.txt');
  fs.writeFileSync(concatPath, concatLines.join('\n'), 'utf8');

  // 2. Collect audio inputs
  const sceneAudioInputs: Array<{ path: string; startSec: number }> = [];
  if (includePerScene) {
    for (const entry of entries) {
      if (entry.scene.audioKey) {
        sceneAudioInputs.push({
          path: resolveAssetPath(entry.scene.audioKey),
          startSec: entry.startSec,
        });
      }
    }
  }

  const fullStoryPath =
    includeFullStory && spec.fullStoryAudioKey
      ? resolveAssetPath(spec.fullStoryAudioKey)
      : null;

  const bgMusicPath = spec.bgMusicKey ? resolveAssetPath(spec.bgMusicKey) : null;
  const hasAudio = sceneAudioInputs.length > 0 || Boolean(fullStoryPath) || Boolean(bgMusicPath);

  if (hasAudio) {
    onProgress?.({
      stage: 'mixing_audio',
      message: `Synchronizing ${sceneAudioInputs.length} narration clip(s)${bgMusicPath ? ' & background music' : ''}...`,
      percent: 40,
    });
  }

  // 3. Construct single native FFmpeg encode command
  const outputPath = path.join(jobDir, 'output.mp4');
  const args: string[] = ['-y', '-f', 'concat', '-safe', '0', '-i', concatPath];
  const filterParts: string[] = [
    `[0:v]fps=${fps},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=yuv420p[vout]`,
  ];

  let nextInputIdx = 1;
  const audioLabels: string[] = [];

  if (hasAudio) {
    // Anchor silent track guarantees master audio stream covers exact totalDurationSec
    args.push('-f', 'lavfi', '-t', totalDurationSec.toFixed(3), '-i', 'anullsrc=r=44100:cl=stereo');
    const anchorIdx = nextInputIdx++;
    audioLabels.push(`[${anchorIdx}:a]`);

    for (const clip of sceneAudioInputs) {
      args.push('-i', clip.path);
      const idx = nextInputIdx++;
      const delayMs = Math.max(0, Math.round(clip.startSec * 1000));
      const label = `sa_${idx}`;
      filterParts.push(
        `[${idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[${label}]`,
      );
      audioLabels.push(`[${label}]`);
    }

    if (fullStoryPath) {
      args.push('-i', fullStoryPath);
      const idx = nextInputIdx++;
      const gain = sceneAudioInputs.length > 0 ? 0.65 : 1.0;
      const label = `fs_${idx}`;
      filterParts.push(
        `[${idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=${gain.toFixed(2)}[${label}]`,
      );
      audioLabels.push(`[${label}]`);
    }

    if (bgMusicPath) {
      args.push('-stream_loop', '-1', '-t', totalDurationSec.toFixed(3), '-i', bgMusicPath);
      const idx = nextInputIdx++;
      const vol = Math.max(0, Math.min(1, spec.bgMusicVolume ?? 0.25));
      const fadeOutFilter =
        totalDurationSec > 2
          ? `,afade=t=out:st=${Math.max(0, totalDurationSec - 1.5).toFixed(2)}:d=1.5`
          : '';
      const label = `bgm_${idx}`;
      filterParts.push(
        `[${idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=${vol.toFixed(3)}${fadeOutFilter}[${label}]`,
      );
      audioLabels.push(`[${label}]`);
    }

    filterParts.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=first:dropout_transition=0:normalize=0,atrim=0:${totalDurationSec.toFixed(3)}[aout]`,
    );
  }

  args.push('-filter_complex', filterParts.join(';'));
  args.push('-map', '[vout]');

  if (hasAudio) {
    args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
  } else {
    args.push('-an');
  }

  args.push(
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-tune', 'stillimage',
    '-crf', '24',
    '-r', String(fps),
    '-pix_fmt', 'yuv420p',
    '-t', totalDurationSec.toFixed(3),
    '-movflags', '+faststart',
    outputPath,
  );

  onProgress?.({
    stage: 'encoding_mp4',
    message: `Encoding ${entries.length}-frame MP4 (${w}×${h}, ${fps}fps) with native FFmpeg...`,
    percent: 48,
  });

  await runFfmpegCommand(args, {
    cwd: jobDir,
    totalDurationSec,
    abortSignal,
    onSpawn: onSpawnChild,
    onTimeSec: (sec) => {
      const ratio = Math.max(0, Math.min(1, sec / Math.max(1, totalDurationSec)));
      onProgress?.({
        stage: 'encoding_mp4',
        message: `Encoding MP4 (${sec.toFixed(1)}s / ${totalDurationSec.toFixed(1)}s)...`,
        percent: 48 + Math.round(ratio * 48),
      });
    },
  });

  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 1024) {
    throw new Error('Server FFmpeg produced an empty MP4 output.');
  }

  onProgress?.({
    stage: 'finalizing',
    message: 'Finalizing MP4 export...',
    percent: 98,
  });

  return {
    outputPath,
    totalDurationSec,
    sceneCount: entries.length,
    hasAudio,
  };
}

// ---------- Stateful Authenticated Server Render Job Manager ----------

interface ManagedRenderJob {
  id: string;
  ownerUid: string;
  dir: string;
  spec: ServerRenderJobSpec;
  declaredKeys: Set<string>;
  uploadedKeys: Set<string>;
  status: 'uploading' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress: ServerRenderProgress;
  outputPath?: string;
  totalDurationSec: number;
  sceneCount: number;
  hasAudio: boolean;
  error?: string;
  abortController: AbortController;
  childProcess?: ChildProcess;
  updatedAt: number;
}

const renderJobs = new Map<string, ManagedRenderJob>();

function cleanupJobDir(job: ManagedRenderJob) {
  try {
    fs.rmSync(job.dir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [id, job] of renderJobs.entries()) {
    if (now - job.updatedAt > JOB_TTL_MS && job.status !== 'running') {
      cleanupJobDir(job);
      renderJobs.delete(id);
    }
  }
}, 60_000).unref?.();

export function createManagedRenderJob(ownerUid: string, spec: ServerRenderJobSpec): {
  jobId: string;
  totalDurationSec: number;
  requiredAssetCount: number;
} {
  if (!spec.scenes.length) {
    throw new Error('Select at least one scene before starting a render.');
  }
  if (spec.scenes.length > VIDEO_MAX_SCENES) {
    throw new Error(`Maximum ${VIDEO_MAX_SCENES} scenes allowed per render.`);
  }

  const { entries, totalDurationSec } = computeServerSceneTimeline(spec);
  if (totalDurationSec > VIDEO_MAX_DURATION_SEC + 0.5) {
    throw new Error(
      `Total duration (${Math.round(totalDurationSec)}s) exceeds the ${VIDEO_MAX_DURATION_SEC}s (10-minute) limit.`,
    );
  }

  const declaredKeys = new Set<string>();
  for (const entry of entries) {
    declaredKeys.add(sanitizeAssetKey(entry.scene.imageKey));
    if (entry.scene.audioKey) declaredKeys.add(sanitizeAssetKey(entry.scene.audioKey));
  }
  if (spec.fullStoryAudioKey) declaredKeys.add(sanitizeAssetKey(spec.fullStoryAudioKey));
  if (spec.bgMusicKey) declaredKeys.add(sanitizeAssetKey(spec.bgMusicKey));
  if (spec.timelineSegments) {
    for (const seg of spec.timelineSegments) {
      declaredKeys.add(sanitizeAssetKey(seg.imageKey));
    }
  }

  const jobId = crypto.randomUUID();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sf-render-${jobId.slice(0, 8)}-`));

  const job: ManagedRenderJob = {
    id: jobId,
    ownerUid,
    dir,
    spec,
    declaredKeys,
    uploadedKeys: new Set<string>(),
    status: 'uploading',
    progress: { stage: 'uploading', message: 'Uploading frames & audio...', percent: 5 },
    totalDurationSec,
    sceneCount: entries.length,
    hasAudio: Boolean(
      spec.fullStoryAudioKey ||
        spec.bgMusicKey ||
        entries.some((e) => Boolean(e.scene.audioKey)),
    ),
    abortController: new AbortController(),
    updatedAt: Date.now(),
  };

  renderJobs.set(jobId, job);
  return {
    jobId,
    totalDurationSec,
    requiredAssetCount: declaredKeys.size,
  };
}

function getOwnedJob(jobId: string, ownerUid: string): ManagedRenderJob {
  const job = renderJobs.get(jobId);
  if (!job) {
    throw new Error('Render job not found or expired.');
  }
  if (job.ownerUid !== ownerUid) {
    throw new Error('Forbidden: render job belongs to another account.');
  }
  job.updatedAt = Date.now();
  return job;
}

export function saveManagedJobAsset(
  jobId: string,
  ownerUid: string,
  rawKey: string,
  bytes: Buffer,
): void {
  const job = getOwnedJob(jobId, ownerUid);
  if (job.status !== 'uploading') {
    throw new Error('Cannot upload assets once rendering has started.');
  }
  const safeKey = sanitizeAssetKey(rawKey);
  if (!job.declaredKeys.has(safeKey)) {
    throw new Error(`Unexpected asset key "${safeKey}".`);
  }
  if (!bytes || bytes.length < 16) {
    throw new Error(`Uploaded asset "${safeKey}" is empty.`);
  }
  const dest = path.resolve(job.dir, safeKey);
  if (!dest.startsWith(path.resolve(job.dir) + path.sep)) {
    throw new Error('Invalid destination path.');
  }
  fs.writeFileSync(dest, bytes);
  job.uploadedKeys.add(safeKey);
}

export function startManagedRenderJob(jobId: string, ownerUid: string): void {
  const job = getOwnedJob(jobId, ownerUid);
  if (job.status === 'running') return;
  if (job.status !== 'uploading') {
    throw new Error(`Render job is already ${job.status}.`);
  }
  for (const reqKey of job.declaredKeys) {
    if (!job.uploadedKeys.has(reqKey)) {
      throw new Error(`Missing required uploaded asset "${reqKey}" before execution.`);
    }
  }

  job.status = 'running';
  job.progress = { stage: 'preparing', message: 'Starting native FFmpeg encoder...', percent: 15 };

  void executeNativeFfmpegRender(
    job.dir,
    job.spec,
    (p) => {
      if (job.status === 'running') {
        job.progress = p;
        job.updatedAt = Date.now();
      }
    },
    job.abortController.signal,
    (proc) => {
      job.childProcess = proc;
    },
  )
    .then((result) => {
      if (job.abortController.signal.aborted) {
        job.status = 'cancelled';
        cleanupJobDir(job);
        return;
      }
      job.status = 'completed';
      job.outputPath = result.outputPath;
      job.totalDurationSec = result.totalDurationSec;
      job.sceneCount = result.sceneCount;
      job.hasAudio = result.hasAudio;
      job.progress = { stage: 'finalizing', message: 'Complete', percent: 100 };
      job.updatedAt = Date.now();
    })
    .catch((err) => {
      if (job.abortController.signal.aborted || (err instanceof Error && err.message === 'CANCELLED')) {
        job.status = 'cancelled';
        job.error = 'Rendering cancelled.';
      } else {
        job.status = 'failed';
        job.error = err instanceof Error ? err.message : 'Native FFmpeg render failed.';
      }
      job.updatedAt = Date.now();
      cleanupJobDir(job);
    });
}

export function getManagedRenderJobStatus(jobId: string, ownerUid: string) {
  const job = getOwnedJob(jobId, ownerUid);
  return {
    jobId: job.id,
    status: job.status,
    progress: job.progress,
    outputReady: job.status === 'completed' && Boolean(job.outputPath && fs.existsSync(job.outputPath)),
    error: job.error,
    totalDurationSec: job.totalDurationSec,
    sceneCount: job.sceneCount,
    hasAudio: job.hasAudio,
  };
}

export function cancelManagedRenderJob(jobId: string, ownerUid: string): void {
  const job = getOwnedJob(jobId, ownerUid);
  job.abortController.abort();
  try {
    job.childProcess?.kill('SIGKILL');
  } catch {
    // Ignore kill error
  }
  job.status = 'cancelled';
  cleanupJobDir(job);
}

export function getManagedRenderOutputPath(jobId: string, ownerUid: string): string {
  const job = getOwnedJob(jobId, ownerUid);
  if (job.status !== 'completed' || !job.outputPath || !fs.existsSync(job.outputPath)) {
    throw new Error('Rendered MP4 is not ready yet.');
  }
  return job.outputPath;
}

export function cleanupManagedRenderJob(jobId: string, ownerUid: string): void {
  const job = renderJobs.get(jobId);
  if (!job || job.ownerUid !== ownerUid) return;
  cleanupJobDir(job);
  renderJobs.delete(jobId);
}
