import { auth } from './firebase';

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly requiredKudos?: number;
  readonly suggestedConfig?: Record<string, unknown>;
  readonly quota?: unknown;

  constructor(
    message: string,
    opts: {
      status: number;
      code?: string;
      requiredKudos?: number;
      suggestedConfig?: Record<string, unknown>;
      quota?: unknown;
    },
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = opts.status;
    this.code = opts.code;
    this.requiredKudos = opts.requiredKudos;
    this.suggestedConfig = opts.suggestedConfig;
    this.quota = opts.quota;
  }
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'DELETE';
    body?: unknown;
    requireAuthToken?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.requireAuthToken !== false && auth.currentUser) {
    const token = await auth.currentUser.getIdToken();
    headers.Authorization = `Bearer ${token}`;
  }

  const resp = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  const payload = (await resp.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    code?: string;
    requiredKudos?: number;
    suggestedConfig?: Record<string, unknown>;
    quota?: unknown;
  };
  if (!resp.ok) {
    throw new ApiRequestError(
      payload.error || payload.message || `Request failed (${resp.status})`,
      {
        status: resp.status,
        code: payload.code,
        requiredKudos: payload.requiredKudos,
        suggestedConfig: payload.suggestedConfig,
        quota: payload.quota,
      },
    );
  }
  return payload as T;
}
