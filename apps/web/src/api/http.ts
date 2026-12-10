const BASE = import.meta.env.VITE_API_URL ?? '/api/v1';

export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number, public details?: unknown) {
    super(message);
  }
}

export const tokens = {
  get access() {
    return localStorage.getItem('ludo.access');
  },
  get refresh() {
    return localStorage.getItem('ludo.refresh');
  },
  set(access: string, refresh: string) {
    localStorage.setItem('ludo.access', access);
    localStorage.setItem('ludo.refresh', refresh);
  },
  clear() {
    localStorage.removeItem('ludo.access');
    localStorage.removeItem('ludo.refresh');
  },
};

let onSessionExpired: (() => void) | null = null;
export function setSessionExpiredHandler(fn: () => void) {
  onSessionExpired = fn;
}

let refreshing: Promise<boolean> | null = null;
/** Single-flight refresh so parallel 401s trigger one rotation. */
export function refreshSession(): Promise<boolean> {
  if (!tokens.refresh) return Promise.resolve(false);
  refreshing ??= fetch(`${BASE}/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: tokens.refresh }),
  })
    .then(async (r) => {
      if (!r.ok) return false;
      const b = await r.json();
      tokens.set(b.accessToken, b.refreshToken);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export interface RequestOpts {
  method?: string;
  body?: unknown;
  /** true → generate a key; string → use it. Retries reuse the same key. */
  idempotent?: boolean | string;
  form?: FormData;
  auth?: boolean;
}

export async function api<T = any>(path: string, opts: RequestOpts = {}): Promise<T> {
  const key = opts.idempotent === true ? crypto.randomUUID() : opts.idempotent || undefined;
  for (let attempt = 0; ; attempt++) {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (opts.auth !== false && tokens.access) headers.authorization = `Bearer ${tokens.access}`;
    if (key) headers['idempotency-key'] = key;
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, {
        method: opts.method ?? (opts.body !== undefined || opts.form ? 'POST' : 'GET'),
        headers,
        body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      });
    } catch {
      // Network blip: safe to retry idempotent/GET requests with the same key.
      if (attempt < 2 && (key || !opts.method || opts.method === 'GET')) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      throw new ApiError('NETWORK', 'No connection. Check your internet and try again.', 0);
    }
    if (res.status === 401 && opts.auth !== false && attempt === 0 && (await refreshSession())) continue;
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      if (res.status === 401 && opts.auth !== false) onSessionExpired?.();
      const e = data?.error ?? {};
      throw new ApiError(e.code ?? 'ERROR', e.message ?? 'Something went wrong', res.status, e.details);
    }
    return data as T;
  }
}

export const assetUrl = (u?: string | null) => (u ? (u.startsWith('http') || u.startsWith('/') ? u : `/${u}`) : '/avatars/avatar-01.svg');
