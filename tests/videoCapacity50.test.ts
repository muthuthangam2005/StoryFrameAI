import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCENE_MAX_DURATION_SEC,
  SCENE_MIN_DURATION_SEC,
  STORY_BATCH_SIZE,
  VIDEO_MAX_DURATION_SEC,
  VIDEO_MAX_SCENES,
} from '../shared/studioLimits';
import { getStoryPacingBreakdown, planStorySceneBatches } from '../server/aiAdapters';
import {
  computeServerSceneTimeline,
  executeNativeFfmpegRender,
  isServerFfmpegAvailable,
  probeMediaFile,
  type ServerRenderJobSpec,
} from '../server/videoRenderer';
import { buildSanitizedScenesForParentDoc } from '../src/lib/projectService';
import {
  computeFitToMaxDurationPlan,
  computeSceneTimeline,
  formatDurationClock,
  getIncludedScenes,
  renumberScenes,
} from '../src/lib/videoPipeline';
import type { SceneItem, VideoSettings } from '../src/types/storyframe';

function makeTestScenes(count: number, durationSec = 6): SceneItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `sc_${idx + 1}`,
    sceneNumber: idx + 1,
    title: `Scene ${idx + 1}`,
    description: `Visual description for scene ${idx + 1}`,
    characters: ['Maya'],
    location: `Location ${idx + 1}`,
    cameraAngle: 'Wide shot',
    visualComposition: 'Balanced rule of thirds',
    dialogue: idx % 2 === 0 ? 'Keep moving forward.' : '',
    narration: `Narration beat number ${idx + 1}.`,
    imagePrompt: `Cinematic frame ${idx + 1}`,
    durationSec,
    mediaAssetId: `img_${idx + 1}`,
    includeInVideo: true,
  }));
}

function writeSyntheticSineWav(filePath: string, durationSec: number, freqHz = 440, amplitude = 0.25): void {
  const sampleRate = 44100;
  const numChannels = 2;
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const blockAlign = numChannels * 2;
  const dataSize = numSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const val = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude;
    const sample = Math.max(-32767, Math.min(32767, Math.round(val * 32767)));
    buf.writeInt16LE(sample, offset);
    buf.writeInt16LE(sample, offset + 2);
    offset += 4;
  }
  fs.writeFileSync(filePath, buf);
}

function runBin(bin: string, args: string[]): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const outChunks: Buffer[] = [];
    let stderr = '';
    proc.stdout.on('data', (d) => outChunks.push(Buffer.from(d)));
    proc.stderr.on('data', (d) => {
      stderr += String(d);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      resolve({ code: code ?? -1, stdout: Buffer.concat(outChunks), stderr });
    });
  });
}

async function generateSolidColorJpeg(filePath: string, hexColor: string): Promise<void> {
  const res = await runBin('ffmpeg', [
    '-y',
    '-f', 'lavfi',
    '-i', `color=c=${hexColor}:s=320x180:d=0.1`,
    '-frames:v', '1',
    filePath,
  ]);
  if (res.code !== 0) {
    throw new Error(`Failed creating color frame ${hexColor}: ${res.stderr}`);
  }
}

async function sampleAverageRgbAtTime(mp4Path: string, sec: number): Promise<{ r: number; g: number; b: number }> {
  const res = await runBin('ffmpeg', [
    '-v', 'error',
    '-ss', sec.toFixed(2),
    '-i', mp4Path,
    '-frames:v', '1',
    '-vf', 'scale=4:4',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    'pipe:1',
  ]);
  if (res.code !== 0 || res.stdout.length < 3) {
    throw new Error(`Failed sampling frame at ${sec}s: ${res.stderr}`);
  }
  let r = 0;
  let g = 0;
  let b = 0;
  const pxCount = Math.floor(res.stdout.length / 3);
  for (let i = 0; i < pxCount; i++) {
    r += res.stdout[i * 3];
    g += res.stdout[i * 3 + 1];
    b += res.stdout[i * 3 + 2];
  }
  return {
    r: Math.round(r / pxCount),
    g: Math.round(g / pxCount),
    b: Math.round(b / pxCount),
  };
}

async function detectMeanVolumeDb(mp4Path: string): Promise<number> {
  const res = await runBin('ffmpeg', [
    '-i', mp4Path,
    '-af', 'volumedetect',
    '-f', 'null',
    '-',
  ]);
  const match = res.stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  if (!match) {
    throw new Error(`Could not detect mean_volume in ${mp4Path}: ${res.stderr.slice(-300)}`);
  }
  return Number(match[1]);
}

describe('StoryFrame AI — 50-Frame & 10-Minute (600s) Capacity & Real FFprobe Validation', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-50cap-test-'));
  let ffmpegReady = false;

  beforeAll(async () => {
    ffmpegReady = await isServerFfmpegAvailable();
  });

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('plans multi-batch generation cleanly for 12, 25, and 50 scenes', () => {
    expect(VIDEO_MAX_SCENES).toBe(50);
    expect(VIDEO_MAX_DURATION_SEC).toBe(600);
    expect(STORY_BATCH_SIZE).toBe(12);

    const b12 = planStorySceneBatches(12);
    expect(b12).toHaveLength(1);
    expect(b12[0]).toMatchObject({ startScene: 1, endScene: 12, count: 12 });

    const b25 = planStorySceneBatches(25);
    expect(b25).toHaveLength(3);
    expect(b25.map((b) => b.count)).toEqual([12, 12, 1]);

    const b50 = planStorySceneBatches(50);
    expect(b50).toHaveLength(5);
    expect(b50.map((b) => `${b.startScene}-${b.endScene}`)).toEqual([
      '1-12',
      '13-24',
      '25-36',
      '37-48',
      '49-50',
    ]);
    expect(b50.reduce((sum, b) => sum + b.count, 0)).toBe(50);

    const pacing50 = getStoryPacingBreakdown(50);
    expect(pacing50.beginningEnd).toBe(10);
    expect(pacing50.endingEnd).toBe(50);
  });

  it('persists 12, 25, and 50 scenes cleanly in Firestore serialization without dropping scenes or fields', () => {
    for (const count of [12, 25, 50]) {
      const input = makeTestScenes(count, 10.5);
      input[0].durationSec = 95;
      input[count - 1].includeInVideo = false;
      const saved = buildSanitizedScenesForParentDoc(input);

      expect(saved).toHaveLength(count);
      expect(saved[0].durationSec).toBe(95);
      expect(saved[1].durationSec).toBe(10.5);
      expect(saved[count - 1].includeInVideo).toBe(false);
      expect(saved[count - 1].mediaAssetId).toBe(`img_${count}`);
      expect(saved[count - 1].narration).toContain(`Narration beat number ${count}`);
    }

    // Legacy 12-frame project backward compatibility
    const legacy = makeTestScenes(12, 5);
    delete legacy[0].includeInVideo;
    const savedLegacy = buildSanitizedScenesForParentDoc(legacy);
    expect(savedLegacy).toHaveLength(12);
    expect(getIncludedScenes(savedLegacy)).toHaveLength(12);
  });

  it('computes timeline duration, blocks >600s, and cleanly auto-fits durations with Fit to 10:00', () => {
    const scenes50 = makeTestScenes(50, 15); // 750s > 600s
    const settings: VideoSettings = {
      aspectRatio: '16:9',
      transition: 'fade',
      showCaptions: true,
      showTextOverlay: true,
      bgMusicVolume: 0.25,
      audioMixMode: 'both',
      autoFitDurations: true,
    };

    const audioMap = new Map<string, number>([['sc_1', 14.5]]); // Scene 1 narration > base 15? No, let's test audio > floor
    const overTimeline = computeSceneTimeline(scenes50, audioMap, 0, settings);
    expect(overTimeline.totalDurationSec).toBe(750);
    expect(formatDurationClock(overTimeline.totalDurationSec)).toBe('12:30');

    const fitPlan = computeFitToMaxDurationPlan(scenes50, audioMap, 0, settings, VIDEO_MAX_DURATION_SEC);
    expect(fitPlan.achievable).toBe(true);
    expect(fitPlan.newTotalSec).toBeLessThanOrEqual(VIDEO_MAX_DURATION_SEC);
    expect(fitPlan.newTotalSec).toBeGreaterThan(550);
    expect(fitPlan.fittedScenes[0].durationSec).toBeGreaterThanOrEqual(SCENE_MIN_DURATION_SEC);

    // Reorder + exclude + extend-for-narration check
    const renumbered = renumberScenes([...scenes50.slice(1), scenes50[0]]);
    expect(renumbered[0].id).toBe('sc_2');
    expect(renumbered[0].sceneNumber).toBe(1);
    expect(renumbered[49].id).toBe('sc_1');
    expect(renumbered[49].sceneNumber).toBe(50);

    // Narration longer than scene base duration extends scene automatically when autoFitDurations=true
    const shortScene = makeTestScenes(2, 4);
    const tl = computeSceneTimeline(shortScene, new Map([['sc_1', 9.2]]), 0, settings);
    expect(tl.entries[0].durationSec).toBeCloseTo(9.55, 1);
    expect(tl.totalDurationSec).toBeCloseTo(13.55, 1);
  });

  it('rejects any server render spec exceeding 600 seconds or 50 scenes', async () => {
    const dir = fs.mkdtempSync(path.join(tempRoot, 'over600-'));
    await generateSolidColorJpeg(path.join(dir, 'f1.jpg'), '#ff0000');

    const overDurSpec: ServerRenderJobSpec = {
      aspectRatio: '16:9',
      transition: 'cut',
      scenes: makeTestScenes(50, 13).map((s, idx) => ({
        id: s.id,
        sceneNumber: idx + 1,
        durationSec: 13, // 650s > 600s
        imageKey: 'f1.jpg',
      })),
    };
    await expect(executeNativeFfmpegRender(dir, overDurSpec)).rejects.toThrow(/exceeds the 600s/i);

    const overCountSpec: ServerRenderJobSpec = {
      aspectRatio: '16:9',
      transition: 'cut',
      scenes: Array.from({ length: 51 }, (_, i) => ({
        id: `s${i + 1}`,
        sceneNumber: i + 1,
        durationSec: 2,
        imageKey: 'f1.jpg',
      })),
    };
    await expect(executeNativeFfmpegRender(dir, overCountSpec)).rejects.toThrow(/at most 50 scenes/i);
  });

  it('renders real 12-frame and 25-frame MP4s verified with FFprobe', async () => {
    expect(ffmpegReady).toBe(true);

    const dir12 = fs.mkdtempSync(path.join(tempRoot, 'render12-'));
    await generateSolidColorJpeg(path.join(dir12, 'red.jpg'), '#cc2222');
    await generateSolidColorJpeg(path.join(dir12, 'blue.jpg'), '#2244cc');

    const res12 = await executeNativeFfmpegRender(dir12, {
      aspectRatio: '16:9',
      transition: 'cut',
      scenes: Array.from({ length: 12 }, (_, i) => ({
        id: `s${i + 1}`,
        sceneNumber: i + 1,
        durationSec: 2,
        imageKey: i % 2 === 0 ? 'red.jpg' : 'blue.jpg',
      })),
    });
    const probe12 = await probeMediaFile(res12.outputPath);
    const vStream12 = probe12.streams.find((s) => s.codec_type === 'video');
    expect(vStream12?.codec_name).toBe('h264');
    expect(vStream12?.width).toBe(1280);
    expect(vStream12?.height).toBe(720);
    expect(Number(probe12.format.duration)).toBeCloseTo(24, 0);

    const dir25 = fs.mkdtempSync(path.join(tempRoot, 'render25-'));
    await generateSolidColorJpeg(path.join(dir25, 'amber.jpg'), '#dd8811');
    const res25 = await executeNativeFfmpegRender(dir25, {
      aspectRatio: '16:9',
      transition: 'fade',
      scenes: Array.from({ length: 25 }, (_, i) => ({
        id: `s${i + 1}`,
        sceneNumber: i + 1,
        durationSec: 2,
        imageKey: 'amber.jpg',
      })),
    });
    const probe25 = await probeMediaFile(res25.outputPath);
    expect(probe25.streams.find((s) => s.codec_type === 'video')?.codec_name).toBe('h264');
    expect(Number(probe25.format.duration)).toBeCloseTo(50, 0);
  }, 60_000);

  it('renders real 50-frame MP4 with distinct frame progression from start to end (not stuck on last frame)', async () => {
    expect(ffmpegReady).toBe(true);
    const dir50 = fs.mkdtempSync(path.join(tempRoot, 'render50-'));
    await generateSolidColorJpeg(path.join(dir50, 'c_start.jpg'), '#ee1111'); // Red start
    await generateSolidColorJpeg(path.join(dir50, 'c_mid.jpg'), '#11dd22');   // Green middle
    await generateSolidColorJpeg(path.join(dir50, 'c_end.jpg'), '#1144ee');   // Blue end

    const scenes50 = Array.from({ length: 50 }, (_, i) => ({
      id: `s${i + 1}`,
      sceneNumber: i + 1,
      durationSec: 2,
      imageKey: i < 16 ? 'c_start.jpg' : i < 34 ? 'c_mid.jpg' : 'c_end.jpg',
    }));

    const res = await executeNativeFfmpegRender(dir50, {
      aspectRatio: '16:9',
      transition: 'cut',
      scenes: scenes50,
    });

    const probe = await probeMediaFile(res.outputPath);
    expect(probe.streams.find((s) => s.codec_type === 'video')?.codec_name).toBe('h264');
    expect(Number(probe.format.duration)).toBeCloseTo(100, 0);

    const rgbStart = await sampleAverageRgbAtTime(res.outputPath, 2);
    const rgbMid = await sampleAverageRgbAtTime(res.outputPath, 50);
    const rgbEnd = await sampleAverageRgbAtTime(res.outputPath, 96);

    expect(rgbStart.r).toBeGreaterThan(rgbStart.b + 100);
    expect(rgbMid.g).toBeGreaterThan(rgbMid.r + 100);
    expect(rgbEnd.b).toBeGreaterThan(rgbEnd.r + 100);
  }, 60_000);

  it('renders a near-10-minute (590s, 50-frame) MP4 verified with FFprobe', async () => {
    expect(ffmpegReady).toBe(true);
    const dir600 = fs.mkdtempSync(path.join(tempRoot, 'render590-'));
    await generateSolidColorJpeg(path.join(dir600, 's1.jpg'), '#223355');
    await generateSolidColorJpeg(path.join(dir600, 's2.jpg'), '#553322');

    const res = await executeNativeFfmpegRender(dir600, {
      aspectRatio: '16:9',
      transition: 'cut',
      scenes: Array.from({ length: 50 }, (_, i) => ({
        id: `long_${i + 1}`,
        sceneNumber: i + 1,
        durationSec: 11.8, // 50 * 11.8 = 590.0s (~9m 50s <= 600s)
        imageKey: i % 2 === 0 ? 's1.jpg' : 's2.jpg',
      })),
    });

    const probe = await probeMediaFile(res.outputPath);
    const dur = Number(probe.format.duration);
    expect(dur).toBeGreaterThanOrEqual(588);
    expect(dur).toBeLessThanOrEqual(VIDEO_MAX_DURATION_SEC);
    expect(probe.streams.find((s) => s.codec_type === 'video')?.codec_name).toBe('h264');
  }, 90_000);

  it('excludes unchecked frames completely while preserving included order', async () => {
    expect(ffmpegReady).toBe(true);
    const dirExcl = fs.mkdtempSync(path.join(tempRoot, 'renderExcl-'));
    await generateSolidColorJpeg(path.join(dirExcl, 'red.jpg'), '#ee1111');
    await generateSolidColorJpeg(path.join(dirExcl, 'green.jpg'), '#11ee11');
    await generateSolidColorJpeg(path.join(dirExcl, 'blue.jpg'), '#1122ee');

    const allScenes: SceneItem[] = [
      { ...makeTestScenes(1, 3)[0], id: 'f1', includeInVideo: true },
      { ...makeTestScenes(1, 4)[0], id: 'f2', sceneNumber: 2, includeInVideo: false },
      { ...makeTestScenes(1, 3)[0], id: 'f3', sceneNumber: 3, includeInVideo: true },
    ];
    const included = getIncludedScenes(allScenes);
    expect(included.map((s) => s.id)).toEqual(['f1', 'f3']);

    const imgMap: Record<string, string> = { f1: 'red.jpg', f2: 'green.jpg', f3: 'blue.jpg' };
    const res = await executeNativeFfmpegRender(dirExcl, {
      aspectRatio: '16:9',
      transition: 'cut',
      scenes: included.map((s, idx) => ({
        id: s.id,
        sceneNumber: idx + 1,
        durationSec: s.durationSec,
        imageKey: imgMap[s.id],
      })),
    });

    const probe = await probeMediaFile(res.outputPath);
    expect(Number(probe.format.duration)).toBeCloseTo(6, 0); // 3s Red + 3s Blue (Green excluded)

    // Sample across timeline and ensure Green is absent while Red and Blue render in order
    const pxRed = await sampleAverageRgbAtTime(res.outputPath, 1.5);
    const pxBlue = await sampleAverageRgbAtTime(res.outputPath, 4.5);
    expect(pxRed.r).toBeGreaterThan(pxRed.g + 100);
    expect(pxBlue.b).toBeGreaterThan(pxBlue.g + 100);
  }, 40_000);

  it('merges synchronized narration (extending frame when narration is longer) and background music as non-silent AAC audio', async () => {
    expect(ffmpegReady).toBe(true);
    const dirAud = fs.mkdtempSync(path.join(tempRoot, 'renderAud-'));
    await generateSolidColorJpeg(path.join(dirAud, 'a1.jpg'), '#334466');
    await generateSolidColorJpeg(path.join(dirAud, 'a2.jpg'), '#664433');
    writeSyntheticSineWav(path.join(dirAud, 'narration1.wav'), 5.5, 520, 0.35);
    writeSyntheticSineWav(path.join(dirAud, 'bgm.wav'), 2.0, 260, 0.2);

    const spec: ServerRenderJobSpec = {
      aspectRatio: '16:9',
      transition: 'fade',
      audioMixMode: 'both',
      autoFitDurations: true,
      bgMusicVolume: 0.25,
      bgMusicKey: 'bgm.wav',
      scenes: [
        {
          id: 's1',
          sceneNumber: 1,
          durationSec: 2, // Narration is 5.5s -> should auto-extend to 5.85s
          imageKey: 'a1.jpg',
          audioKey: 'narration1.wav',
          audioDurationSec: 5.5,
        },
        {
          id: 's2',
          sceneNumber: 2,
          durationSec: 3,
          imageKey: 'a2.jpg',
        },
      ],
    };

    const computed = computeServerSceneTimeline(spec);
    expect(computed.entries[0].durationSec).toBeCloseTo(5.85, 2);
    expect(computed.totalDurationSec).toBeCloseTo(8.85, 2);

    const res = await executeNativeFfmpegRender(dirAud, spec);
    const probe = await probeMediaFile(res.outputPath);
    const audioStream = probe.streams.find((s) => s.codec_type === 'audio');
    const videoStream = probe.streams.find((s) => s.codec_type === 'video');

    expect(videoStream?.codec_name).toBe('h264');
    expect(audioStream?.codec_name).toBe('aac');
    expect(audioStream?.sample_rate).toBe('44100');
    expect(audioStream?.channels).toBe(2);
    expect(Number(probe.format.duration)).toBeCloseTo(8.85, 0);

    // Ensure real audio is audible (not silent!)
    const meanDb = await detectMeanVolumeDb(res.outputPath);
    expect(meanDb).toBeGreaterThan(-35);
  }, 45_000);
});
