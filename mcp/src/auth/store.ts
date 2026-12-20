// D1 access for accounts. Every query is parameterised; nothing here trusts its input shape.
import { mintToken, randomId, sha256Hex, TOKEN_PATTERN } from './crypto.js';

export type DefaultMode = 'plan' | 'execute';

export interface UserSettings {
  default_mode: DefaultMode | null;
  target_model: string | null;
  playbook: string | null;
}

export const EMPTY_SETTINGS: UserSettings = { default_mode: null, target_model: null, playbook: null };
export const MAX_PLAYBOOK_CHARS = 6000;
export const MAX_TOKENS_PER_USER = 25;
export const MAX_PASSKEYS_PER_USER = 10;

export interface StoredPasskey {
  id: string;
  user_id: string;
  public_key: Uint8Array<ArrayBuffer>;
  counter: number;
  transports: string[];
}

export interface TokenOwner {
  userId: string;
  tokenId: string;
}

function today(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function toBytes(value: unknown): Uint8Array<ArrayBuffer> {
  // Always a fresh copy: D1 hands back ArrayBuffer, number[] or a view, depending on the runtime.
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  throw new TypeError('public_key is not bytes');
}

export class AccountStore {
  constructor(private readonly db: D1Database) {}

  async createUser(id: string, name: string): Promise<void> {
    await this.db.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').bind(id, name, Date.now()).run();
  }

  getUser(id: string): Promise<{ id: string; name: string; created_at: number } | null> {
    return this.db.prepare('SELECT id, name, created_at FROM users WHERE id = ?').bind(id).first();
  }

  async deleteUser(id: string): Promise<void> {
    // D1 enforces foreign keys, but delete children explicitly so the result never depends on it.
    await this.db.batch([
      this.db.prepare('DELETE FROM api_tokens WHERE user_id = ?').bind(id),
      this.db.prepare('DELETE FROM passkeys WHERE user_id = ?').bind(id),
      this.db.prepare('DELETE FROM user_settings WHERE user_id = ?').bind(id),
      this.db.prepare('DELETE FROM usage_daily WHERE user_id = ?').bind(id),
      this.db.prepare('DELETE FROM users WHERE id = ?').bind(id)
    ]);
  }

  // ---- passkeys

  async addPasskey(p: { id: string; userId: string; publicKey: Uint8Array; counter: number; transports?: string[]; name?: string }): Promise<void> {
    await this.db
      .prepare('INSERT INTO passkeys (id, user_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(p.id, p.userId, p.publicKey, p.counter, JSON.stringify(p.transports ?? []), p.name ?? null, Date.now())
      .run();
  }

  async getPasskey(id: string): Promise<StoredPasskey | null> {
    const row = await this.db
      .prepare('SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE id = ?')
      .bind(id)
      .first<{ id: string; user_id: string; public_key: unknown; counter: number; transports: string | null }>();
    if (!row) return null;
    let transports: string[] = [];
    try {
      const parsed = JSON.parse(row.transports ?? '[]');
      if (Array.isArray(parsed)) transports = parsed.filter((t): t is string => typeof t === 'string');
    } catch {
      transports = [];
    }
    return { id: row.id, user_id: row.user_id, public_key: toBytes(row.public_key), counter: row.counter, transports };
  }

  async touchPasskey(id: string, counter: number): Promise<void> {
    await this.db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').bind(counter, Date.now(), id).run();
  }

  async listPasskeys(userId: string) {
    const { results } = await this.db
      .prepare('SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at')
      .bind(userId)
      .all<{ id: string; name: string | null; created_at: number; last_used_at: number | null }>();
    return results;
  }

  async passkeyIds(userId: string): Promise<{ id: string; transports: string[] }[]> {
    const { results } = await this.db
      .prepare('SELECT id, transports FROM passkeys WHERE user_id = ?')
      .bind(userId)
      .all<{ id: string; transports: string | null }>();
    return results.map((r) => {
      let transports: string[] = [];
      try {
        const parsed = JSON.parse(r.transports ?? '[]');
        if (Array.isArray(parsed)) transports = parsed.filter((t): t is string => typeof t === 'string');
      } catch {
        transports = [];
      }
      return { id: r.id, transports };
    });
  }

  /** Removes a passkey unless it is the user's last one. Returns false when refused or not found. */
  async removePasskey(userId: string, id: string): Promise<'removed' | 'last' | 'missing'> {
    const count = await this.db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').bind(userId).first<{ n: number }>();
    const exists = await this.db.prepare('SELECT 1 AS x FROM passkeys WHERE user_id = ? AND id = ?').bind(userId, id).first();
    if (!exists) return 'missing';
    if ((count?.n ?? 0) <= 1) return 'last';
    await this.db.prepare('DELETE FROM passkeys WHERE user_id = ? AND id = ?').bind(userId, id).run();
    return 'removed';
  }

  // ---- API tokens

  async createToken(userId: string, name: string): Promise<{ token: string; id: string; name: string; prefix: string; created_at: number } | null> {
    const count = await this.db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?').bind(userId).first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_TOKENS_PER_USER) return null;
    const token = mintToken();
    const id = randomId(9);
    const prefix = token.slice(0, 10);
    const created_at = Date.now();
    await this.db
      .prepare('INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, userId, name, await sha256Hex(token), prefix, created_at)
      .run();
    return { token, id, name, prefix, created_at };
  }

  async listTokens(userId: string) {
    const { results } = await this.db
      .prepare('SELECT id, name, prefix, created_at, last_used_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC')
      .bind(userId)
      .all<{ id: string; name: string; prefix: string; created_at: number; last_used_at: number | null }>();
    return results;
  }

  async revokeToken(userId: string, id: string): Promise<boolean> {
    const res = await this.db.prepare('DELETE FROM api_tokens WHERE user_id = ? AND id = ?').bind(userId, id).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  /** Looks a presented token up by hash. Only well-formed pi_ tokens reach the database. */
  async resolveToken(token: string): Promise<TokenOwner | null> {
    if (!TOKEN_PATTERN.test(token)) return null;
    const row = await this.db
      .prepare('SELECT id, user_id FROM api_tokens WHERE token_hash = ?')
      .bind(await sha256Hex(token))
      .first<{ id: string; user_id: string }>();
    return row ? { userId: row.user_id, tokenId: row.id } : null;
  }

  // ---- settings

  async getSettings(userId: string): Promise<UserSettings> {
    const row = await this.db
      .prepare('SELECT default_mode, target_model, playbook FROM user_settings WHERE user_id = ?')
      .bind(userId)
      .first<{ default_mode: string | null; target_model: string | null; playbook: string | null }>();
    if (!row) return { ...EMPTY_SETTINGS };
    return {
      default_mode: row.default_mode === 'plan' || row.default_mode === 'execute' ? row.default_mode : null,
      target_model: row.target_model || null,
      playbook: row.playbook || null
    };
  }

  async putSettings(userId: string, s: UserSettings): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO user_settings (user_id, default_mode, target_model, playbook, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET default_mode = excluded.default_mode, target_model = excluded.target_model,
           playbook = excluded.playbook, updated_at = excluded.updated_at`
      )
      .bind(userId, s.default_mode, s.target_model, s.playbook, Date.now())
      .run();
  }

  // ---- usage

  /** Counts one MCP request for the user and stamps the token's last use. */
  async recordUse(userId: string, tokenId?: string): Promise<void> {
    const stmts = [
      this.db
        .prepare('INSERT INTO usage_daily (user_id, day, calls) VALUES (?, ?, 1) ON CONFLICT (user_id, day) DO UPDATE SET calls = calls + 1')
        .bind(userId, today())
    ];
    if (tokenId) stmts.push(this.db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').bind(Date.now(), tokenId));
    await this.db.batch(stmts);
  }

  async usage(userId: string): Promise<{ today: number; last_30_days: number }> {
    const since = today(Date.now() - 29 * 86_400_000);
    const row = await this.db
      .prepare(
        'SELECT COALESCE(SUM(CASE WHEN day = ? THEN calls ELSE 0 END), 0) AS today, COALESCE(SUM(calls), 0) AS total FROM usage_daily WHERE user_id = ? AND day >= ?'
      )
      .bind(today(), userId, since)
      .first<{ today: number; total: number }>();
    return { today: row?.today ?? 0, last_30_days: row?.total ?? 0 };
  }
}
