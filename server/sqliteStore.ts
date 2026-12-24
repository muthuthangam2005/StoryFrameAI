import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(SERVER_DIR, '..');

export interface SqliteContactRecord {
  id: string;
  name: string;
  email: string;
  topic: string;
  message: string;
  createdAt: string;
}

export interface SqliteHordeJobRecord {
  id: string;
  uid: string;
  usesAnonymous: boolean;
  counted: boolean;
  model: string;
  createdAt: number;
}

export interface SqliteDurabilitySummary {
  engine: 'sqlite-wal';
  contactCount: number;
  trackedJobCount: number;
  quotaUsersToday: number;
  firestoreSyncEnabled: boolean;
  lastFirestoreSyncAt: string | null;
}

let customDbPath: string | null = null;
let cachedDb: DatabaseSync | null = null;
let cachedDbPath = '';

function resolveDbPath(): string {
  if (customDbPath) return customDbPath;
  const fromEnv = process.env.STORYFRAME_DB_PATH?.trim();
  if (fromEnv) return fromEnv;
  return path.resolve(APP_ROOT, 'data', 'storyframe.sqlite');
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS runtime_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contact_submissions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      topic TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_contact_created ON contact_submissions(created_at DESC);

    CREATE TABLE IF NOT EXISTS horde_jobs (
      id TEXT PRIMARY KEY,
      uid TEXT NOT NULL,
      uses_anonymous INTEGER NOT NULL,
      counted INTEGER NOT NULL DEFAULT 0,
      model TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_horde_jobs_uid ON horde_jobs(uid, created_at DESC);

    CREATE TABLE IF NOT EXISTS horde_daily_quotas (
      uid TEXT NOT NULL,
      date_utc TEXT NOT NULL,
      used_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (uid, date_utc)
    );
  `);
}

export function getSqliteDb(): DatabaseSync {
  const targetPath = resolveDbPath();
  if (cachedDb && cachedDbPath === targetPath) {
    return cachedDb;
  }
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // Ignore previous handle close errors
    }
    cachedDb = null;
  }
  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  initSchema(db);
  cachedDb = db;
  cachedDbPath = targetPath;
  return db;
}

export function closeSqliteStore(): void {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // Ignore close errors
    }
    cachedDb = null;
    cachedDbPath = '';
  }
}

export function configureSqlitePathForTests(dbPath: string | null): void {
  closeSqliteStore();
  customDbPath = dbPath;
}

// Runtime settings
export function getRuntimeSetting(key: string): string | null {
  const db = getSqliteDb();
  const row = db
    .prepare('SELECT value FROM runtime_settings WHERE key = ?')
    .get(key) as { value?: string } | undefined;
  return typeof row?.value === 'string' ? row.value : null;
}

export function setRuntimeSetting(key: string, value: string): void {
  const db = getSqliteDb();
  db.prepare(
    `INSERT INTO runtime_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, new Date().toISOString());
}

export function isFirestoreSyncEnabled(): boolean {
  const stored = getRuntimeSetting('firestore_sync_enabled');
  if (stored === '1' || stored === 'true') return true;
  if (stored === '0' || stored === 'false') return false;
  return process.env.STORYFRAME_FIRESTORE_SYNC === '1';
}

export function setFirestoreSyncEnabled(enabled: boolean): boolean {
  setRuntimeSetting('firestore_sync_enabled', enabled ? '1' : '0');
  return enabled;
}

// Contact submissions
export function insertContactSubmission(entry: SqliteContactRecord): void {
  const db = getSqliteDb();
  db.prepare(
    `INSERT INTO contact_submissions (id, name, email, topic, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(entry.id, entry.name, entry.email, entry.topic, entry.message, entry.createdAt);
}

export function listContactSubmissions(limit = 100): SqliteContactRecord[] {
  const db = getSqliteDb();
  const safeLimit = Math.max(1, Math.min(500, Math.round(limit)));
  const rows = db
    .prepare(
      `SELECT id, name, email, topic, message, created_at
       FROM contact_submissions
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(safeLimit) as Array<{
      id: string;
      name: string;
      email: string;
      topic: string;
      message: string;
      created_at: string;
    }>;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    email: r.email,
    topic: r.topic,
    message: r.message,
    createdAt: r.created_at,
  }));
}

// AI Horde Jobs & Daily Quotas
export function upsertHordeJob(job: SqliteHordeJobRecord): void {
  const db = getSqliteDb();
  db.prepare(
    `INSERT INTO horde_jobs (id, uid, uses_anonymous, counted, model, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       uid = excluded.uid,
       uses_anonymous = excluded.uses_anonymous,
       counted = excluded.counted,
       model = excluded.model`,
  ).run(job.id, job.uid, job.usesAnonymous ? 1 : 0, job.counted ? 1 : 0, job.model, job.createdAt);
}

export function getHordeJob(id: string): SqliteHordeJobRecord | null {
  const db = getSqliteDb();
  const row = db
    .prepare('SELECT id, uid, uses_anonymous, counted, model, created_at FROM horde_jobs WHERE id = ?')
    .get(id) as
    | {
        id: string;
        uid: string;
        uses_anonymous: number;
        counted: number;
        model: string;
        created_at: number;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    uid: row.uid,
    usesAnonymous: row.uses_anonymous === 1,
    counted: row.counted === 1,
    model: row.model,
    createdAt: row.created_at,
  };
}

export function deleteHordeJob(id: string): void {
  const db = getSqliteDb();
  db.prepare('DELETE FROM horde_jobs WHERE id = ?').run(id);
}

export function pruneExpiredHordeJobs(cutoffMs: number): number {
  const db = getSqliteDb();
  const res = db.prepare('DELETE FROM horde_jobs WHERE created_at < ?').run(cutoffMs);
  return Number(res.changes || 0);
}

export function getHordeDailyUsage(uid: string, dateUtc: string): number {
  const db = getSqliteDb();
  const row = db
    .prepare('SELECT used_count FROM horde_daily_quotas WHERE uid = ? AND date_utc = ?')
    .get(uid, dateUtc) as { used_count?: number } | undefined;
  return Number(row?.used_count || 0);
}

/**
 * Atomically marks a completed job as counted (counted 0 -> 1) and increments the user's
 * daily UTC quota by 1 inside a single SQLite transaction. Repeated status polls cannot double-charge.
 */
export function claimHordeJobQuotaCharge(
  jobId: string,
  uid: string,
  dateUtc: string,
): { charged: boolean; usedCount: number } {
  const db = getSqliteDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const upd = db
      .prepare('UPDATE horde_jobs SET counted = 1 WHERE id = ? AND uid = ? AND counted = 0')
      .run(jobId, uid);
    if (Number(upd.changes || 0) === 0) {
      db.exec('COMMIT');
      return { charged: false, usedCount: getHordeDailyUsage(uid, dateUtc) };
    }
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO horde_daily_quotas (uid, date_utc, used_count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(uid, date_utc) DO UPDATE SET
         used_count = used_count + 1,
         updated_at = excluded.updated_at`,
    ).run(uid, dateUtc, nowIso);
    db.exec('COMMIT');
    return { charged: true, usedCount: getHordeDailyUsage(uid, dateUtc) };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors
    }
    throw err;
  }
}

export function getSqliteDurabilitySummary(todayUtc = new Date().toISOString().slice(0, 10)): SqliteDurabilitySummary {
  const db = getSqliteDb();
  const contactRow = db.prepare('SELECT COUNT(*) as c FROM contact_submissions').get() as { c?: number } | undefined;
  const jobsRow = db.prepare('SELECT COUNT(*) as c FROM horde_jobs').get() as { c?: number } | undefined;
  const quotaRow = db
    .prepare('SELECT COUNT(*) as c FROM horde_daily_quotas WHERE date_utc = ?')
    .get(todayUtc) as { c?: number } | undefined;
  return {
    engine: 'sqlite-wal',
    contactCount: Number(contactRow?.c || 0),
    trackedJobCount: Number(jobsRow?.c || 0),
    quotaUsersToday: Number(quotaRow?.c || 0),
    firestoreSyncEnabled: isFirestoreSyncEnabled(),
    lastFirestoreSyncAt: getRuntimeSetting('last_firestore_sync_at'),
  };
}

let cachedFirebaseTarget: { projectId: string; databaseId: string } | null = null;
function getFirebaseTarget(): { projectId: string; databaseId: string } | null {
  if (cachedFirebaseTarget) return cachedFirebaseTarget;
  try {
    const cfgPath = path.resolve(APP_ROOT, 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as {
      projectId?: string;
      firestoreDatabaseId?: string;
    };
    if (!raw.projectId) return null;
    cachedFirebaseTarget = {
      projectId: raw.projectId,
      databaseId: raw.firestoreDatabaseId || '(default)',
    };
    return cachedFirebaseTarget;
  } catch {
    return null;
  }
}

/**
 * Optional Firestore sync of sanitized contact submissions using an authorized admin bearer token.
 * Primary durability always comes from SQLite; Firestore sync never blocks user or server writes.
 */
export async function syncContactSubmissionToFirestore(
  entry: SqliteContactRecord,
  bearerToken?: string,
): Promise<{ synced: boolean; reason?: string }> {
  if (!isFirestoreSyncEnabled()) {
    return { synced: false, reason: 'disabled' };
  }
  const target = getFirebaseTarget();
  if (!target || !bearerToken) {
    return { synced: false, reason: 'no_admin_token' };
  }
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      target.projectId,
    )}/databases/${encodeURIComponent(target.databaseId)}/documents/contactSubmissions?documentId=${encodeURIComponent(
      entry.id,
    )}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: {
          name: { stringValue: entry.name.slice(0, 100) },
          topic: { stringValue: entry.topic.slice(0, 100) },
          createdAt: { stringValue: entry.createdAt },
        },
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) {
      return { synced: false, reason: `http_${resp.status}` };
    }
    setRuntimeSetting('last_firestore_sync_at', new Date().toISOString());
    return { synced: true };
  } catch {
    return { synced: false, reason: 'network_error' };
  }
}

export async function syncAllRuntimeToFirestore(bearerToken?: string): Promise<{
  syncedContacts: number;
  ok: boolean;
}> {
  if (!isFirestoreSyncEnabled() || !bearerToken) {
    return { syncedContacts: 0, ok: false };
  }
  const recent = listContactSubmissions(25);
  let syncedContacts = 0;
  for (const item of recent) {
    const res = await syncContactSubmissionToFirestore(item, bearerToken);
    if (res.synced) syncedContacts += 1;
  }
  if (syncedContacts > 0) {
    setRuntimeSetting('last_firestore_sync_at', new Date().toISOString());
  }
  return { syncedContacts, ok: true };
}
