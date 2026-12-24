import { describe, expect, it } from 'vitest';
import {
  computeSceneTimeline,
  getIncludedScenes,
  getVideoDimensions,
  isSceneIncluded,
  renumberScenes,
  sanitizeDurationSec,
  shuffleScenes,
} from '../src/lib/videoPipeline';
import type { SceneItem, VideoSettings } from '../src/types/storyframe';

function makeScene(id: string, num: number, opts?: Partial<SceneItem>): SceneItem {
  return {
    id,
    sceneNumber: num,
    title: `Scene ${num}`,
    description: `Description ${num}`,
    characters: ['Maya'],
    location: 'Forest',
    cameraAngle: 'Wide',
    visualComposition: 'Rule of thirds',
    dialogue: '',
    narration: `Narration ${num}`,
    imagePrompt: `Prompt ${num}`,
    durationSec: 5,
    includeInVideo: true,
    ...opts,
  };
}

const DEFAULT_SETTINGS: VideoSettings = {
  aspectRatio: '16:9',
  transition: 'fade',
  showCaptions: true,
  showTextOverlay: false,
  bgMusicVolume: 0.25,
  audioMixMode: 'both',
  autoFitDurations: true,
};

describe('Video timeline & scene ordering helpers', () => {
  it('returns even dimensions for supported aspect ratios', () => {
    for (const ratio of ['16:9', '9:16', '1:1'] as const) {
      const { w, h } = getVideoDimensions(ratio);
      expect(w % 2).toBe(0);
      expect(h % 2).toBe(0);
      expect(w).toBeGreaterThan(0);
      expect(h).toBeGreaterThan(0);
    }
  });

  it('clamps scene duration to valid bounds (2–600s)', () => {
    expect(sanitizeDurationSec(0, 6)).toBe(6);
    expect(sanitizeDurationSec(0.5)).toBe(2);
    expect(sanitizeDurationSec(240)).toBe(240);
    expect(sanitizeDurationSec(999)).toBe(600);
    expect(sanitizeDurationSec('invalid', 6)).toBe(6);
    expect(sanitizeDurationSec(7.5)).toBe(7.5);
  });

  it('filters included scenes and renumbers cleanly without mutating originals', () => {
    const scenes = [
      makeScene('a', 1, { includeInVideo: true }),
      makeScene('b', 2, { includeInVideo: false }),
      makeScene('c', 3, { includeInVideo: true }),
    ];
    expect(isSceneIncluded(scenes[0])).toBe(true);
    expect(isSceneIncluded(scenes[1])).toBe(false);

    const included = getIncludedScenes(scenes);
    expect(included.map((s) => s.id)).toEqual(['a', 'c']);

    const renumbered = renumberScenes(included);
    expect(renumbered.map((s) => s.sceneNumber)).toEqual([1, 2]);
    expect(scenes[2].sceneNumber).toBe(3);
  });

  it('shuffles scenes while preserving exact set of scene IDs and renumbering', () => {
    const scenes = [1, 2, 3, 4, 5, 6].map((n) => makeScene(`s${n}`, n));
    const shuffled = shuffleScenes(scenes);
    expect(shuffled).toHaveLength(scenes.length);
    expect(shuffled.map((s) => s.id).sort()).toEqual(scenes.map((s) => s.id).sort());
    expect(shuffled.map((s) => s.sceneNumber)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('computes accurate timeline offsets and respects measured narration length', () => {
    const scenes = [
      makeScene('s1', 1, { durationSec: 4 }),
      makeScene('s2', 2, { durationSec: 6 }),
    ];
    const audioDurations = new Map<string, number>([['s1', 5.5]]);
    const timeline = computeSceneTimeline(scenes, audioDurations, 0, DEFAULT_SETTINGS);
    expect(timeline.totalDurationSec).toBeGreaterThanOrEqual(11.85);
    expect(timeline.entries).toHaveLength(2);
    expect(timeline.entries[0].durationSec).toBeGreaterThanOrEqual(5.85);
    expect(timeline.entries[1].startSec).toBeGreaterThan(timeline.entries[0].startSec);
  });
});
