const BASE = import.meta.env.VITE_API_URL ?? '/api/v1/admin';

export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number, public details?: unknown) {
    super(message);
  }
}

export const session = {
  get token() {
    return sessionStorage.getItem('ludo.admin.token');
  },
  set(t: string) {
    sessionStorage.setItem('ludo.admin.token', t);
  },
  clear() {
    sessionStorage.removeItem('ludo.admin.token');
  },
};

let onExpired: (() => void) | null = null;
export const setExpiredHandler = (fn: () => void) => (onExpired = fn);

export interface Opts {
  method?: string;
  body?: unknown;
  form?: FormData;
  idempotent?: boolean;
  raw?: boolean;
}

/** Admin API client. Tokens live in sessionStorage (cleared when the tab closes). */
export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (session.token) headers.authorization = `Bearer ${session.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.idempotent) headers['idempotency-key'] = crypto.randomUUID();
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body !== undefined || opts.form ? 'POST' : 'GET'),
    headers,
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  });
  if (opts.raw && res.ok) return (await res.text()) as T;
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (res.status === 401) onExpired?.();
    const e = data?.error ?? {};
    const details = e.details?.fieldErrors ? Object.entries(e.details.fieldErrors).map(([k, v]) => `${k}: ${(v as string[]).join(', ')}`).join(' · ') : '';
    throw new ApiError(e.code ?? 'ERROR', [e.message ?? 'Request failed', details].filter(Boolean).join(' — '), res.status, e.details);
  }
  return data as T;
}

export async function download(path: string, filename: string) {
  const text = await api<string>(path, { raw: true });
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const fmt = (n: unknown) => (n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString('en-IN'));
export const dt = (d: unknown) => (d ? new Date(d as string).toLocaleString() : '—');
