/** Postgres driver (pg pool). `?` placeholders are rewritten to $1..$n. */
import { SandraConnectionError, SandraQueryError } from '../errors.js';
import type { Logger } from '../logger.js';
import type {
  DialectSql,
  Driver,
  DriverConnection,
  ExecResult,
  PostgresConnectionConfig,
  Row,
  SqlParam,
  TableKind,
} from './types.js';

type PgPool = {
  query(sql: string, params?: unknown[]): Promise<PgResult>;
  connect(): Promise<PgClient>;
  end(): Promise<void>;
};
type PgClient = {
  query(sql: string, params?: unknown[]): Promise<PgResult>;
  release(): void;
};
type PgResult = { rows: Row[]; rowCount: number | null };

/**
 * Postgres folds unquoted identifiers to lowercase; the shared SQL templates
 * use the camelCase schema names unquoted. Tables/columns are therefore
 * stored lowercase on PG, and result-row keys are remapped back to the
 * camelCase names the rest of the library expects.
 */
const CAMEL_KEYS = [
  'idConceptStart',
  'idConceptLink',
  'idConceptTarget',
  'linkReferenced',
  'idConcept',
  'conceptId',
  'entityId',
  'textHash',
  'updatedAt',
  'isaTarget',
  'fileTarget',
  'refConcept',
] as const;
const KEY_MAP = new Map<string, string>(CAMEL_KEYS.map((k) => [k.toLowerCase(), k]));

function remapRowKeys(rows: Row[]): Row[] {
  return rows.map((row) => {
    let needsRemap = false;
    for (const key of Object.keys(row)) {
      if (KEY_MAP.has(key)) {
        needsRemap = true;
        break;
      }
    }
    if (!needsRemap) return row;
    const out: Row = {};
    for (const [key, value] of Object.entries(row)) {
      out[KEY_MAP.get(key) ?? key] = value;
    }
    return out;
  });
}

/** Rewrite `?` placeholders to `$1..$n`, skipping string literals. */
export function rewritePlaceholders(sql: string): string {
  let out = '';
  let n = 0;
  let inString: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (inString) {
      out += c;
      if (c === inString) inString = null;
      continue;
    }
    if (c === "'" || c === '"') {
      inString = c;
      out += c;
      continue;
    }
    if (c === '?') {
      n++;
      out += `$${n}`;
      continue;
    }
    out += c;
  }
  return out;
}

const pgSql: DialectSql = {
  ddl(table: string, kind: TableKind): string {
    switch (kind) {
      case 'concept':
        return `CREATE TABLE IF NOT EXISTS ${table} (
          id SERIAL PRIMARY KEY,
          code varchar(64) NOT NULL,
          shortname varchar(64) DEFAULT NULL UNIQUE
        )`;
      case 'triplet':
        return `CREATE TABLE IF NOT EXISTS ${table} (
          id SERIAL PRIMARY KEY,
          idConceptStart integer NOT NULL,
          idConceptLink integer NOT NULL,
          idConceptTarget integer NOT NULL,
          flag integer NOT NULL,
          UNIQUE (idConceptStart,idConceptLink,idConceptTarget)
        );
        CREATE INDEX IF NOT EXISTS ${table}_target ON ${table} (idConceptTarget,idConceptLink,idConceptStart);
        CREATE INDEX IF NOT EXISTS ${table}_link ON ${table} (idConceptLink,idConceptTarget,idConceptStart)`;
      case 'reference':
        return `CREATE TABLE IF NOT EXISTS ${table} (
          id SERIAL PRIMARY KEY,
          idConcept integer NOT NULL,
          linkReferenced integer NOT NULL,
          value varchar(255) NOT NULL DEFAULT '',
          UNIQUE (idConcept,linkReferenced)
        );
        CREATE INDEX IF NOT EXISTS ${table}_link ON ${table} (linkReferenced);
        CREATE INDEX IF NOT EXISTS ${table}_value ON ${table} (value)`;
      case 'storage':
        return `CREATE TABLE IF NOT EXISTS ${table} (
          linkReferenced integer PRIMARY KEY,
          value text NOT NULL
        )`;
      case 'config':
        return `CREATE TABLE IF NOT EXISTS ${table} (
          id SERIAL PRIMARY KEY,
          name varchar(255) NOT NULL,
          value varchar(255) NOT NULL
        )`;
      case 'embedding':
        return `CREATE TABLE IF NOT EXISTS ${table} (
          conceptId integer PRIMARY KEY,
          embedding jsonb NOT NULL,
          textHash varchar(64) NOT NULL DEFAULT '',
          updatedAt timestamptz NOT NULL DEFAULT now()
        )`;
    }
  },
  upsertTriplet(table) {
    return `INSERT INTO ${table} (idconceptstart,idconceptlink,idconcepttarget,flag) VALUES (?, ?, ?, 0)
      ON CONFLICT (idconceptstart, idconceptlink, idconcepttarget) DO UPDATE SET flag = 0 RETURNING id`;
  },
  upsertReference(table) {
    return `INSERT INTO ${table} (idconcept,linkreferenced,value) VALUES (?, ?, ?)
      ON CONFLICT (idconcept,linkreferenced) DO UPDATE SET value = ? RETURNING id`;
  },
  upsertStorage(table) {
    return `INSERT INTO ${table} (linkreferenced,value) VALUES (?, ?)
      ON CONFLICT (linkreferenced) DO UPDATE SET value = ?`;
  },
  upsertEmbedding(table) {
    return `INSERT INTO ${table} (conceptid,embedding,texthash) VALUES (?, ?, ?)
      ON CONFLICT (conceptid) DO UPDATE SET embedding = ?, texthash = ?`;
  },
  castNumeric: (expr) => `CAST(${expr} AS NUMERIC)`,
  randomOrder: () => 'RANDOM()',
  quoteIdent: (name) => `"${name.replace(/"/g, '""')}"`,
  upsertReturnsId: true,
};

export class PostgresDriver implements Driver {
  readonly dialect = 'postgres' as const;
  readonly sql = pgSql;

  private constructor(
    private readonly pool: PgPool,
    private readonly logger: Logger,
  ) {}

  static async create(config: PostgresConnectionConfig | string, logger: Logger): Promise<PostgresDriver> {
    let pg: { Pool: new (opts: unknown) => PgPool };
    try {
      pg = (await import('pg')) as unknown as { Pool: new (opts: unknown) => PgPool };
    } catch {
      throw new SandraConnectionError('pg is not installed. Run: npm install pg');
    }
    const pool =
      typeof config === 'string'
        ? new pg.Pool({ connectionString: config })
        : new pg.Pool({
            host: config.host,
            port: config.port ?? 5432,
            user: config.user,
            password: config.password ?? '',
            database: config.database,
            max: config.max ?? 10,
          });
    return new PostgresDriver(pool, logger);
  }

  private async runOn(
    target: { query(sql: string, params?: unknown[]): Promise<PgResult> },
    sql: string,
    params: readonly SqlParam[],
  ): Promise<PgResult> {
    const rewritten = params.length > 0 ? rewritePlaceholders(sql) : sql;
    const start = performance.now();
    try {
      const out = await target.query(rewritten, params as unknown[]);
      this.logger.query?.(rewritten, performance.now() - start);
      return { rows: remapRowKeys(out.rows), rowCount: out.rowCount };
    } catch (err) {
      this.logger.query?.(rewritten, performance.now() - start, err);
      throw new SandraQueryError((err as Error).message, rewritten, { cause: err });
    }
  }

  private static toExecResult(res: PgResult): ExecResult {
    const first = res.rows[0];
    return {
      insertId: first && 'id' in first ? Number(first.id) : null,
      affected: res.rowCount ?? 0,
    };
  }

  async query<T = Row>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
    const res = await this.runOn(this.pool, sql, params);
    return res.rows as T[];
  }

  async execute(sql: string, params: readonly SqlParam[] = []): Promise<ExecResult> {
    return PostgresDriver.toExecResult(await this.runOn(this.pool, sql, params));
  }

  async acquire(): Promise<DriverConnection> {
    const client = await this.pool.connect();
    return {
      query: async <T = Row>(sql: string, params: readonly SqlParam[] = []) => {
        const res = await this.runOn(client, sql, params);
        return res.rows as T[];
      },
      execute: async (sql: string, params: readonly SqlParam[] = []) =>
        PostgresDriver.toExecResult(await this.runOn(client, sql, params)),
      release: async () => {
        client.release();
      },
    };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
