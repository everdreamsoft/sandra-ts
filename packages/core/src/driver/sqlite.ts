/**
 * SQLite driver (better-sqlite3). better-sqlite3 is synchronous and
 * single-connection: writes are serialized through a FIFO mutex so
 * concurrent transactions keep correct semantics.
 */
import { SandraConnectionError, SandraQueryError } from '../errors.js';
import type { Logger } from '../logger.js';
import type {
  DialectSql,
  Driver,
  DriverConnection,
  ExecResult,
  Row,
  SqlParam,
  TableKind,
} from './types.js';

type BetterSqlite3Db = {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    reader: boolean;
  };
  exec(sql: string): void;
  pragma(s: string): unknown;
  close(): void;
};

const sqliteSql: DialectSql = {
  ddl(table: string, kind: TableKind): string {
    switch (kind) {
      case 'concept':
        return `CREATE TABLE IF NOT EXISTS "${table}" (
          "id" INTEGER PRIMARY KEY AUTOINCREMENT,
          "code" TEXT NOT NULL,
          "shortname" TEXT DEFAULT NULL UNIQUE
        )`;
      case 'triplet':
        return `CREATE TABLE IF NOT EXISTS "${table}" (
          "id" INTEGER PRIMARY KEY AUTOINCREMENT,
          "idConceptStart" INTEGER NOT NULL,
          "idConceptLink" INTEGER NOT NULL,
          "idConceptTarget" INTEGER NOT NULL,
          "flag" INTEGER NOT NULL,
          UNIQUE ("idConceptStart","idConceptLink","idConceptTarget")
        );
        CREATE INDEX IF NOT EXISTS "${table}_target" ON "${table}" ("idConceptTarget","idConceptLink","idConceptStart");
        CREATE INDEX IF NOT EXISTS "${table}_link" ON "${table}" ("idConceptLink","idConceptTarget","idConceptStart")`;
      case 'reference':
        return `CREATE TABLE IF NOT EXISTS "${table}" (
          "id" INTEGER PRIMARY KEY AUTOINCREMENT,
          "idConcept" INTEGER NOT NULL,
          "linkReferenced" INTEGER NOT NULL,
          "value" TEXT NOT NULL DEFAULT '',
          UNIQUE ("idConcept","linkReferenced")
        );
        CREATE INDEX IF NOT EXISTS "${table}_link" ON "${table}" ("linkReferenced");
        CREATE INDEX IF NOT EXISTS "${table}_value" ON "${table}" ("value")`;
      case 'storage':
        return `CREATE TABLE IF NOT EXISTS "${table}" (
          "linkReferenced" INTEGER PRIMARY KEY,
          "value" TEXT NOT NULL
        )`;
      case 'config':
        return `CREATE TABLE IF NOT EXISTS "${table}" (
          "id" INTEGER PRIMARY KEY AUTOINCREMENT,
          "name" TEXT NOT NULL,
          "value" TEXT NOT NULL
        )`;
      case 'embedding':
        return `CREATE TABLE IF NOT EXISTS "${table}" (
          "conceptId" INTEGER PRIMARY KEY,
          "embedding" TEXT NOT NULL,
          "textHash" TEXT NOT NULL DEFAULT '',
          "updatedAt" TEXT NOT NULL DEFAULT (datetime('now'))
        )`;
    }
  },
  upsertTriplet(table) {
    return `INSERT INTO "${table}" ("idConceptStart","idConceptLink","idConceptTarget","flag") VALUES (?, ?, ?, 0)
      ON CONFLICT ("idConceptStart","idConceptLink","idConceptTarget") DO UPDATE SET "flag" = 0 RETURNING "id"`;
  },
  upsertReference(table) {
    return `INSERT INTO "${table}" ("idConcept","linkReferenced","value") VALUES (?, ?, ?)
      ON CONFLICT ("idConcept","linkReferenced") DO UPDATE SET "value" = ? RETURNING "id"`;
  },
  upsertStorage(table) {
    return `INSERT INTO "${table}" ("linkReferenced","value") VALUES (?, ?)
      ON CONFLICT ("linkReferenced") DO UPDATE SET "value" = ?`;
  },
  upsertEmbedding(table) {
    return `INSERT INTO "${table}" ("conceptId","embedding","textHash") VALUES (?, ?, ?)
      ON CONFLICT ("conceptId") DO UPDATE SET "embedding" = ?, "textHash" = ?`;
  },
  castNumeric: (expr) => `CAST(${expr} AS REAL)`,
  randomOrder: () => 'RANDOM()',
  quoteIdent: (name) => `"${name.replace(/"/g, '""')}"`,
  upsertReturnsId: true,
};

/** Simple promise FIFO mutex. */
class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async lock(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((res) => {
      release = res;
    });
    const prev = this.tail;
    this.tail = prev.then(() => next);
    await prev;
    return release;
  }
}

export class SqliteDriver implements Driver {
  readonly dialect = 'sqlite' as const;
  readonly sql = sqliteSql;
  private readonly mutex = new Mutex();

  private constructor(
    private readonly db: BetterSqlite3Db,
    private readonly logger: Logger,
  ) {}

  static async create(file: string, logger: Logger): Promise<SqliteDriver> {
    let mod: { default: new (file: string) => BetterSqlite3Db };
    try {
      mod = (await import('better-sqlite3')) as unknown as { default: new (file: string) => BetterSqlite3Db };
    } catch {
      throw new SandraConnectionError(
        'better-sqlite3 is not installed. Run: npm install better-sqlite3',
      );
    }
    const db = new mod.default(file);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    return new SqliteDriver(db, logger);
  }

  private run(sql: string, params: readonly SqlParam[]): { rows: Row[]; result: ExecResult } {
    const start = performance.now();
    try {
      // better-sqlite3 rejects booleans; normalize to 0/1
      const normalized = params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));
      // Multiple statements (DDL blocks) go through exec.
      if (params.length === 0 && sql.includes(';\n')) {
        this.db.exec(sql);
        this.logger.query?.(sql, performance.now() - start);
        return { rows: [], result: { insertId: null, affected: 0 } };
      }
      const stmt = this.db.prepare(sql);
      if (stmt.reader) {
        const rows = stmt.all(...normalized) as Row[];
        this.logger.query?.(sql, performance.now() - start);
        const insertId = rows.length === 1 && rows[0] && 'id' in rows[0] ? Number(rows[0].id) : null;
        return { rows, result: { insertId, affected: rows.length } };
      }
      const info = stmt.run(...normalized);
      this.logger.query?.(sql, performance.now() - start);
      return {
        rows: [],
        result: { insertId: info.lastInsertRowid ? Number(info.lastInsertRowid) : null, affected: info.changes },
      };
    } catch (err) {
      this.logger.query?.(sql, performance.now() - start, err);
      throw new SandraQueryError((err as Error).message, sql, { cause: err });
    }
  }

  async query<T = Row>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
    const release = await this.mutex.lock();
    try {
      return this.run(sql, params).rows as T[];
    } finally {
      release();
    }
  }

  async execute(sql: string, params: readonly SqlParam[] = []): Promise<ExecResult> {
    const release = await this.mutex.lock();
    try {
      return this.run(sql, params).result;
    } finally {
      release();
    }
  }

  /**
   * A "connection" on sqlite = exclusive ownership of the single db handle
   * until release() — the mutex is held for the whole transaction.
   */
  async acquire(): Promise<DriverConnection> {
    const release = await this.mutex.lock();
    const runDirect = (sql: string, params: readonly SqlParam[]) => this.run(sql, params);
    return {
      query: async <T = Row>(sql: string, params: readonly SqlParam[] = []) => runDirect(sql, params).rows as T[],
      execute: async (sql: string, params: readonly SqlParam[] = []) => runDirect(sql, params).result,
      release: async () => {
        release();
      },
    };
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
