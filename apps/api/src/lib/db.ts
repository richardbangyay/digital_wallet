import { Pool, PoolClient, QueryResultRow, types } from 'pg';

// Return BIGINT (int8) as string so cents never silently lose precision; callers convert with BigInt().
types.setTypeParser(20, (v) => v);

/** Anything that can run a parameterized query: the Db wrapper, a Pool, or a PoolClient inside a transaction. */
export interface Queryable {
  query<R extends QueryResultRow = any>(text: string, params?: any[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

export interface Db {
  pool: Pool;
  query<R extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
  /** Runs `fn` inside BEGIN/COMMIT; rolls back on any thrown error. */
  transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T>;
  end(): Promise<void>;
}

export function createDb(connectionString: string): Db {
  const pool = new Pool({ connectionString, max: 20 });
  return {
    pool,
    query: (text, params) => pool.query(text, params as any[]),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    end: () => pool.end(),
  };
}

/** Postgres SQLSTATE for unique_violation. */
export const UNIQUE_VIOLATION = '23505';
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === UNIQUE_VIOLATION && (!constraint || e.constraint === constraint);
}
