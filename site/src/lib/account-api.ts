// Client for the account JSON API served on the same origin. Errors come back non-2xx as {"error": "..."}.

export type Mode = 'plan' | 'execute';

export interface Passkey {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

export interface Token {
  id: string;
  name: string;
  prefix: string;
  created_at: number;
  last_used_at: number | null;
}

export interface Settings {
  default_mode: Mode | null;
  target_model: string | null;
  playbook: string | null;
}

export interface Me {
  user: { id: string; name: string; created_at: number };
  passkeys: Passkey[];
  tokens: Token[];
  settings: Settings;
  usage: { today: number; last_30_days: number };
}

export interface Connection {
  id: string;
  client_name: string;
  created_at: number;
  scope: string[];
}

export interface CreatedToken {
  token: string;
  id: string;
  name: string;
  prefix: string;
  created_at: number;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin' };
  // Every POST and PUT carries a JSON body (an empty object when there is nothing to send).
  if (method === 'POST' || method === 'PUT') {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body ?? {});
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `Request failed (${res.status}).`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

// null when signed out (401), so the caller can show the sign-in view.
export async function loadMe(): Promise<Me | null> {
  try {
    return await api<Me>('GET', '/auth/me');
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.';
}

// A passkey prompt dismissed by the user is not an error to show.
export function isCancelled(err: unknown): boolean {
  return err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'AbortError');
}

const dateTime = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short' });

export function when(ms: number): string {
  return dateTime.format(ms);
}
