import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { PROVIDER_IDS, findProvider, type ProviderId } from './modelRegistry.ts';
import { recordProviderUsage, type QuotaSnapshot } from './usageTracker.ts';

interface EncryptedSecret {
  iv: string;
  authTag: string;
  ciphertext: string;
}

export interface VaultEntry {
  provider: ProviderId;
  keySecret: EncryptedSecret;
  accountIdSecret?: EncryptedSecret;
  last4: string;
  verified: boolean;
  verifiedAt: string | null;
  updatedAt: string;
}

export interface VaultPublicStatus {
  provider: ProviderId;
  configured: boolean;
  verified: boolean;
  last4: string | null;
  verifiedAt: string | null;
  hasAccountId: boolean;
}

// Comprehensive redaction for every supported provider key format and bearer tokens
export function redactApiSecrets(text: string): string {
  return text
    .replace(
      /AIza[A-Za-z0-9_-]{10,}|hf_[A-Za-z0-9]{10,}|gsk_[A-Za-z0-9]{10,}|sk-or-v1-[A-Za-z0-9]{10,}|sk-or-[A-Za-z0-9_-]{10,}|nvapi-[A-Za-z0-9_-]{10,}|github_pat_[A-Za-z0-9_]{10,}|ghp_[A-Za-z0-9]{10,}|sk_[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{12,}/gi,
      '[REDACTED]',
    );
}

// Derive a deterministic 32-byte AES-256 key from VAULT_ENCRYPTION_KEY or an ephemeral CSPRNG key
const MASTER_KEY: Buffer = (() => {
  const envKey = process.env.VAULT_ENCRYPTION_KEY?.trim();
  if (envKey) {
    return crypto.createHash('sha256').update(envKey).digest();
  }
  return crypto.randomBytes(32);
})();

// Scoped strictly per authenticated UID and provider
const vaultStore = new Map<string, VaultEntry>();

function vaultKey(uid: string, provider: ProviderId): string {
  return `${uid}::${provider}`;
}

function encryptValue(plaintext: string): EncryptedSecret {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MASTER_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

function decryptValue(secret: EncryptedSecret): string {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    MASTER_KEY,
    Buffer.from(secret.iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(secret.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(secret.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function validateHeaderSafeSecret(secret: string): string {
  const clean = secret.trim();
  if (/[\r\n\0]/.test(clean) || /\s/.test(clean)) {
    throw new Error('API key cannot contain spaces or newline characters.');
  }
  return clean;
}

export function saveVaultKey(
  uid: string,
  provider: ProviderId,
  apiKey: string,
  accountId?: string,
): VaultPublicStatus {
  const cleanKey = validateHeaderSafeSecret(apiKey);
  const cleanAccount = accountId?.trim() ? validateHeaderSafeSecret(accountId) : undefined;
  if (provider === 'cloudflare' && cleanAccount && !/^[a-zA-Z0-9_-]{8,64}$/.test(cleanAccount)) {
    throw new Error('Invalid Cloudflare Account ID format.');
  }
  const last4 = cleanKey.length >= 4 ? cleanKey.slice(-4) : '****';
  const entry: VaultEntry = {
    provider,
    keySecret: encryptValue(cleanKey),
    accountIdSecret: cleanAccount ? encryptValue(cleanAccount) : undefined,
    last4,
    verified: false, // Never mark active until verified against provider
    verifiedAt: null,
    updatedAt: new Date().toISOString(),
  };
  vaultStore.set(vaultKey(uid, provider), entry);
  return toPublicStatus(provider, entry);
}

export function deleteVaultKey(uid: string, provider: ProviderId): void {
  vaultStore.delete(vaultKey(uid, provider));
}

export function deleteAllVaultKeysForUser(uid: string): { wipedCount: number; remainingCount: number } {
  let wipedCount = 0;
  for (const key of Array.from(vaultStore.keys())) {
    if (key.startsWith(`${uid}::`)) {
      if (vaultStore.delete(key)) {
        wipedCount += 1;
      }
    }
  }
  let remainingCount = 0;
  for (const key of vaultStore.keys()) {
    if (key.startsWith(`${uid}::`)) {
      remainingCount += 1;
    }
  }
  return { wipedCount, remainingCount };
}

export function getVaultCredentials(
  uid: string,
  provider: ProviderId,
): { apiKey: string; accountId?: string; verified: boolean } | null {
  const entry = vaultStore.get(vaultKey(uid, provider));
  if (!entry) return null;
  return {
    apiKey: decryptValue(entry.keySecret),
    accountId: entry.accountIdSecret ? decryptValue(entry.accountIdSecret) : undefined,
    verified: entry.verified,
  };
}

export function getVaultStatusForUser(uid: string): VaultPublicStatus[] {
  return PROVIDER_IDS.map((p) => toPublicStatus(p, vaultStore.get(vaultKey(uid, p))));
}

function toPublicStatus(provider: ProviderId, entry?: VaultEntry): VaultPublicStatus {
  if (!entry) {
    return {
      provider,
      configured: false,
      verified: false,
      last4: null,
      verifiedAt: null,
      hasAccountId: false,
    };
  }
  return {
    provider,
    configured: true,
    verified: entry.verified,
    last4: entry.last4,
    verifiedAt: entry.verifiedAt,
    hasAccountId: Boolean(entry.accountIdSecret),
  };
}

// Strict allowlisted HTTPS endpoints for verifying each provider key (prevents SSRF)
const VERIFY_ENDPOINTS: Partial<Record<ProviderId, string>> = {
  groq: 'https://api.groq.com/openai/v1/models',
  openrouter: 'https://openrouter.ai/api/v1/key',
  nvidia: 'https://integrate.api.nvidia.com/v1/models',
  cohere: 'https://api.cohere.com/v1/models',
  mistral: 'https://api.mistral.ai/v1/models',
  zai: 'https://api.z.ai/api/paas/v4/models',
  pollinations: 'https://gen.pollinations.ai/v1/models',
  github: 'https://models.github.ai/catalog/models',
  huggingface: 'https://huggingface.co/api/whoami-v2',
};

export async function testVaultKey(
  uid: string,
  provider: ProviderId,
): Promise<{ ok: boolean; message: string; status: VaultPublicStatus; quota?: QuotaSnapshot }> {
  const entry = vaultStore.get(vaultKey(uid, provider));
  const meta = findProvider(provider);
  const label = meta?.name || provider;
  if (!entry) {
    throw new Error(`No API key saved for ${label}.`);
  }
  const apiKey = decryptValue(entry.keySecret);
  const accountId = entry.accountIdSecret ? decryptValue(entry.accountIdSecret) : undefined;
  let capturedHeaders: Headers | undefined;
  let capturedStatus: number | undefined;

  try {
    if (provider === 'gemini') {
      const testClient = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const ping = await testClient.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input: 'Reply with OK.',
        store: false,
      });
      if (!ping.output_text && !ping.id) {
        throw new Error('Empty verification response from Google AI Studio.');
      }
    } else if (provider === 'cloudflare') {
      if (!accountId) {
        throw new Error('Cloudflare Account ID is required to verify Workers AI.');
      }
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(accountId)) {
        throw new Error('Invalid Cloudflare Account ID format.');
      }
      const resp = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search?per_page=1`,
        {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(15_000),
        },
      );
      capturedHeaders = resp.headers;
      capturedStatus = resp.status;
      if (!resp.ok) {
        throw new Error(`Cloudflare API returned HTTP ${resp.status}`);
      }
    } else if (provider === 'aihorde') {
      const resp = await fetch('https://aihorde.net/api/v2/find_user', {
        method: 'GET',
        headers: {
          apikey: apiKey,
          'Client-Agent':
            process.env.AI_HORDE_CLIENT_AGENT?.trim() ||
            'StoryFrameAI:1.0.0:https://storyframe-ai.ai.studio',
        },
        signal: AbortSignal.timeout(15_000),
      });
      capturedHeaders = resp.headers;
      capturedStatus = resp.status;
      if (!resp.ok) {
        throw new Error(`AI Horde returned HTTP ${resp.status}`);
      }
    } else {
      const endpoint = VERIFY_ENDPOINTS[provider];
      if (!endpoint) {
        throw new Error(`Verification endpoint not configured for ${label}.`);
      }
      const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
      };
      if (provider === 'openrouter') {
        headers['X-Title'] = 'StoryFrame AI';
      }
      const resp = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(15_000),
      });
      capturedHeaders = resp.headers;
      capturedStatus = resp.status;
      if (provider === 'zai' && (resp.status === 404 || resp.status === 405)) {
        // Fallback minimal authenticated ping if /models isn't enabled on this Z.AI region
        const pingResp = await fetch('https://api.z.ai/api/paas/v4/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'glm-4.5-flash',
            messages: [{ role: 'user', content: 'OK' }],
            max_tokens: 4,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        capturedHeaders = pingResp.headers;
        capturedStatus = pingResp.status;
        if (!pingResp.ok) {
          throw new Error(`Z.AI returned HTTP ${pingResp.status}`);
        }
      } else if (!resp.ok) {
        throw new Error(`${label} returned HTTP ${resp.status}`);
      }
    }

    const quota = recordProviderUsage(uid, provider, 'key_verify', {
      headers: capturedHeaders,
      status: capturedStatus,
      countAsRequest: provider === 'gemini',
    });

    entry.verified = true;
    entry.verifiedAt = new Date().toISOString();
    entry.updatedAt = entry.verifiedAt;
    vaultStore.set(vaultKey(uid, provider), entry);

    return {
      ok: true,
      message: `${label} connection verified.`,
      status: toPublicStatus(provider, entry),
      quota,
    };
  } catch (err) {
    recordProviderUsage(uid, provider, 'key_verify', {
      headers: capturedHeaders,
      status: capturedStatus,
      countAsRequest: false,
    });
    entry.verified = false;
    entry.verifiedAt = null;
    entry.updatedAt = new Date().toISOString();
    vaultStore.set(vaultKey(uid, provider), entry);
    const safeMsg = err instanceof Error ? err.message : 'Verification failed';
    return {
      ok: false,
      message: `Connection check failed: ${redactApiSecrets(safeMsg)}`,
      status: toPublicStatus(provider, entry),
    };
  }
}
