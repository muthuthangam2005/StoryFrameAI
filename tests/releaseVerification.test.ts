import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { splitForNeuralTts } from '../server/neuralTts';
import { detectServerImageMime, splitTextIntoSafeChunks } from '../server/aiAdapters';
import {
  claimHordeJobQuotaCharge,
  closeSqliteStore,
  configureSqlitePathForTests,
  getHordeDailyUsage,
  getHordeJob,
  insertContactSubmission,
  isFirestoreSyncEnabled,
  listContactSubmissions,
  setFirestoreSyncEnabled,
  upsertHordeJob,
} from '../server/sqliteStore';
import { detectImageMagicBytes } from '../src/lib/documentExtractor';
import { sanitizeDurationSec } from '../src/lib/videoPipeline';

describe('Release Hardening — Audio Chunking, Magic Bytes, Duration Bounds & SQLite WAL', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    configureSqlitePathForTests(null);
    for (const dir of tempDirs.splice(0)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure
      }
    }
  });

  it('splitForNeuralTts and splitTextIntoSafeChunks preserve every word with zero dropped trailing text', () => {
    const longSpeech = [
      'First chapter sentence introduces the harbor.',
      'Second superlongsentencewithoutperiods ' + 'word '.repeat(85) + 'endingmarkerphrase.',
      'Final closing sentence that must never be dropped.',
    ].join(' ');

    const neuralChunks = splitForNeuralTts(longSpeech, 220);
    expect(neuralChunks.length).toBeGreaterThan(2);
    expect(neuralChunks.every((c) => c.length <= 220)).toBe(true);
    expect(neuralChunks.join(' ')).toContain('endingmarkerphrase.');
    expect(neuralChunks.join(' ')).toContain('Final closing sentence that must never be dropped.');

    const adapterChunks = splitTextIntoSafeChunks(longSpeech, 220);
    expect(adapterChunks.length).toBeGreaterThan(2);
    expect(adapterChunks.every((c) => c.length <= 220)).toBe(true);
    expect(adapterChunks.join(' ')).toContain('endingmarkerphrase.');
    expect(adapterChunks.join(' ')).toContain('Final closing sentence that must never be dropped.');
  });

  it('validates real PNG/JPEG/WebP binary headers and rejects spoofed non-image bytes', () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const spoofedBytes = new TextEncoder().encode('<script>alert(1)</script>');

    expect(detectImageMagicBytes(pngBytes)).toBe('image/png');
    expect(detectImageMagicBytes(jpegBytes)).toBe('image/jpeg');
    expect(detectImageMagicBytes(webpBytes)).toBe('image/webp');
    expect(detectImageMagicBytes(spoofedBytes)).toBeNull();

    expect(detectServerImageMime(Buffer.from(pngBytes))).toBe('image/png');
    expect(detectServerImageMime(Buffer.from(jpegBytes))).toBe('image/jpeg');
    expect(detectServerImageMime(Buffer.from(webpBytes))).toBe('image/webp');
    expect(detectServerImageMime(Buffer.from(spoofedBytes))).toBeNull();
  });

  it('clamps video scene durations safely within 2s..600s', () => {
    expect(sanitizeDurationSec(0.5)).toBe(2);
    expect(sanitizeDurationSec(0)).toBe(6);
    expect(sanitizeDurationSec(-5)).toBe(6);
    expect(sanitizeDurationSec(999)).toBe(600);
    expect(sanitizeDurationSec(42.345)).toBe(42.345);
    expect(sanitizeDurationSec(Number.NaN)).toBe(6);
  });

  it('persists contacts, Horde jobs, runtime flags, and single-charge daily quotas across SQLite reopen', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-sqlite-test-'));
    tempDirs.push(tmpDir);
    const dbFile = path.join(tmpDir, 'storyframe.sqlite');

    configureSqlitePathForTests(dbFile);
    insertContactSubmission({
      id: 'cnt_test_1',
      name: 'Maya Lin',
      email: 'maya@example.com',
      topic: 'Licensing',
      message: 'Need enterprise plan details.',
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    setFirestoreSyncEnabled(true);
    upsertHordeJob({
      id: '99999999-2222-3333-4444-555555555555',
      uid: 'uid_durable',
      usesAnonymous: true,
      counted: false,
      model: 'Deliberate',
      createdAt: Date.now(),
    });
    const charge1 = claimHordeJobQuotaCharge('99999999-2222-3333-4444-555555555555', 'uid_durable', '2026-12-24');
    const charge2 = claimHordeJobQuotaCharge('99999999-2222-3333-4444-555555555555', 'uid_durable', '2026-12-24');
    expect(charge1).toEqual({ charged: true, usedCount: 1 });
    expect(charge2).toEqual({ charged: false, usedCount: 1 });

    // Simulate full server process restart by closing handle and reconnecting
    closeSqliteStore();
    configureSqlitePathForTests(dbFile);

    const contacts = listContactSubmissions(10);
    expect(contacts).toHaveLength(1);
    expect(contacts[0].email).toBe('maya@example.com');
    expect(isFirestoreSyncEnabled()).toBe(true);
    expect(getHordeJob('99999999-2222-3333-4444-555555555555')?.counted).toBe(true);
    expect(getHordeDailyUsage('uid_durable', '2026-12-24')).toBe(1);
  });
});
