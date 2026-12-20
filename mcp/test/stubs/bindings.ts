// In-memory stand-ins for D1 (over node:sqlite) and KV, enough for the account and OAuth tests.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

type Value = string | number | bigint | null | Uint8Array;

class Statement {
  private values: Value[] = [];
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string
  ) {}

  bind(...values: unknown[]): Statement {
    const s = new Statement(this.db, this.sql);
    s.values = values.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : (v as Value)));
    return s;
  }

  async run() {
    const info = this.db.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) }, results: [] };
  }

  async first<T>(column?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.values) as Record<string, unknown> | undefined;
    if (!row) return null;
    return (column ? row[column] : row) as T;
  }

  async all<T>() {
    return { success: true, meta: {}, results: this.db.prepare(this.sql).all(...this.values) as T[] };
  }
}

export function makeD1(): D1Database {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(readFileSync(new URL('../../migrations/0001_accounts.sql', import.meta.url), 'utf8'));
  return {
    prepare: (sql: string) => new Statement(db, sql),
    async batch(stmts: Statement[]) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 0, duration: 0 };
    }
  } as unknown as D1Database;
}

export function makeKV(): KVNamespace {
  const store = new Map<string, { value: string; expires?: number; metadata?: unknown }>();
  const live = (key: string) => {
    const e = store.get(key);
    if (e && e.expires !== undefined && e.expires <= Date.now() / 1000) {
      store.delete(key);
      return undefined;
    }
    return e;
  };
  return {
    async get(key: string, opts?: unknown) {
      const e = live(key);
      if (!e) return null;
      const type = typeof opts === 'string' ? opts : (opts as { type?: string } | undefined)?.type;
      return type === 'json' ? JSON.parse(e.value) : e.value;
    },
    async put(key: string, value: string, opts?: { expiration?: number; expirationTtl?: number; metadata?: unknown }) {
      const expires = opts?.expiration ?? (opts?.expirationTtl ? Date.now() / 1000 + opts.expirationTtl : undefined);
      store.set(key, { value: String(value), expires, metadata: opts?.metadata });
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(opts?: { prefix?: string; limit?: number; cursor?: string }) {
      const names = [...store.keys()].filter((k) => live(k) && k.startsWith(opts?.prefix ?? '')).sort();
      const start = opts?.cursor ? Number(opts.cursor) : 0;
      const limit = opts?.limit ?? 1000;
      const page = names.slice(start, start + limit);
      const done = start + limit >= names.length;
      return {
        keys: page.map((name) => ({ name, expiration: store.get(name)?.expires, metadata: store.get(name)?.metadata })),
        list_complete: done,
        cursor: done ? undefined : String(start + limit)
      };
    }
  } as unknown as KVNamespace;
}
