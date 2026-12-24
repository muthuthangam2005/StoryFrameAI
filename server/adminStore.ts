import { redactApiSecrets } from './keyVault.ts';
import { getAiHordeDailyLimit, setAiHordeDailyLimit } from './aiHorde.ts';
import {
  getSqliteDurabilitySummary,
  insertContactSubmission,
  isFirestoreSyncEnabled,
  listContactSubmissions,
  setFirestoreSyncEnabled,
} from './sqliteStore.ts';

export interface ServerErrorLog {
  id: string;
  timestamp: string;
  route: string;
  message: string;
}

export interface ContactSubmission {
  id: string;
  name: string;
  email: string;
  topic: string;
  message: string;
  createdAt: string;
}

const errorLogs: ServerErrorLog[] = [];
let totalRequestsHandled = 0;
let rateLimitHits = 0;

export function incrementRequestCounter(): void {
  totalRequestsHandled += 1;
}

export function incrementRateLimitCounter(): void {
  rateLimitHits += 1;
}

function scrubPiiAndSecrets(raw: string): string {
  return redactApiSecrets(raw)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email-redacted]')
    .slice(0, 260);
}

export function recordSafeError(route: string, err: unknown): void {
  const raw = err instanceof Error ? err.message : String(err);
  const sanitized = scrubPiiAndSecrets(raw);
  errorLogs.unshift({
    id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    route,
    message: sanitized,
  });
  if (errorLogs.length > 50) {
    errorLogs.length = 50;
  }
}

export function addContactSubmission(sub: Omit<ContactSubmission, 'id' | 'createdAt'>): ContactSubmission {
  const entry: ContactSubmission = {
    ...sub,
    id: `cnt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
  };
  insertContactSubmission(entry);
  return entry;
}

export function updateAdminRuntimeSettings(input: {
  aiHordeDailyLimit?: number;
  firestoreSyncEnabled?: boolean;
}) {
  if (typeof input.aiHordeDailyLimit === 'number' && Number.isFinite(input.aiHordeDailyLimit)) {
    setAiHordeDailyLimit(input.aiHordeDailyLimit);
  }
  if (typeof input.firestoreSyncEnabled === 'boolean') {
    setFirestoreSyncEnabled(input.firestoreSyncEnabled);
  }
  return {
    aiHordeDailyLimit: getAiHordeDailyLimit(),
    firestoreSyncEnabled: isFirestoreSyncEnabled(),
  };
}

export function getAdminRuntimeOverview() {
  return {
    uptimeSeconds: Math.floor(process.uptime()),
    totalRequestsHandled,
    rateLimitHits,
    geminiServerConfigured: Boolean(process.env.GEMINI_API_KEY),
    aiHordeDailyLimit: getAiHordeDailyLimit(),
    firestoreSyncEnabled: isFirestoreSyncEnabled(),
    durability: getSqliteDurabilitySummary(),
    recentErrorLogs: errorLogs,
    contactSubmissions: listContactSubmissions(100),
  };
}
