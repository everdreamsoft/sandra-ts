/**
 * Async-safe transactions. Replaces the PHP static TransactionManager:
 * - each Sandra instance has its own AsyncLocalStorage (no globals)
 * - a transaction = a dedicated connection with BEGIN/COMMIT/ROLLBACK
 * - nesting uses SAVEPOINTs, so an inner failure can roll back cleanly
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Driver, DriverConnection, ExecResult, Queryable, Row, SqlParam } from '../driver/types.js';

export class SandraTransaction implements Queryable {
  constructor(
    private readonly conn: DriverConnection,
    /** savepoint depth; 0 = outermost */
    readonly depth: number,
  ) {}

  /** @internal */
  get connection(): DriverConnection {
    return this.conn;
  }

  query<T = Row>(sql: string, params?: readonly SqlParam[]): Promise<T[]> {
    return this.conn.query<T>(sql, params);
  }

  execute(sql: string, params?: readonly SqlParam[]): Promise<ExecResult> {
    return this.conn.execute(sql, params);
  }
}

export class TransactionRunner {
  private readonly als = new AsyncLocalStorage<SandraTransaction>();

  constructor(private readonly driver: Driver) {}

  /** The ambient transaction of the current async context, if any. */
  current(): SandraTransaction | undefined {
    return this.als.getStore();
  }

  /** Ambient transaction connection, or the pooled driver. */
  queryable(explicit?: SandraTransaction): Queryable {
    return explicit ?? this.als.getStore() ?? this.driver;
  }

  /**
   * Run fn inside a transaction. If one is already ambient, a SAVEPOINT is
   * created on the same connection instead of a new transaction.
   */
  async run<T>(fn: (tx: SandraTransaction) => Promise<T>): Promise<T> {
    const ambient = this.als.getStore();
    if (ambient) {
      const depth = ambient.depth + 1;
      const sp = `sandra_sp_${depth}`;
      await ambient.execute(`SAVEPOINT ${sp}`);
      const nested = new SandraTransaction(ambient.connection, depth);
      try {
        const result = await this.als.run(nested, () => fn(nested));
        await ambient.execute(`RELEASE SAVEPOINT ${sp}`);
        return result;
      } catch (err) {
        await ambient.execute(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => {});
        throw err;
      }
    }

    const conn = await this.driver.acquire();
    const tx = new SandraTransaction(conn, 0);
    try {
      await conn.execute('BEGIN');
      const result = await this.als.run(tx, () => fn(tx));
      await conn.execute('COMMIT');
      return result;
    } catch (err) {
      await conn.execute('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      await conn.release();
    }
  }

  /** Run fn in the ambient transaction if there is one, else open a new one. */
  async ensure<T>(fn: (q: Queryable) => Promise<T>, explicit?: SandraTransaction): Promise<T> {
    if (explicit) return this.als.run(explicit, () => fn(explicit));
    const ambient = this.als.getStore();
    if (ambient) return fn(ambient);
    return this.run((tx) => fn(tx));
  }
}
