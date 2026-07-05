/** MySQL driver (mysql2/promise pool). Wire-compatible with the PHP library's DDL. */
import { SandraConnectionError, SandraQueryError } from '../errors.js';
import type { Logger } from '../logger.js';
import type {
  DialectSql,
  Driver,
  DriverConnection,
  ExecResult,
  MysqlConnectionConfig,
  Row,
  SqlParam,
  TableKind,
} from './types.js';

type Mysql2Pool = {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
  getConnection(): Promise<Mysql2Conn>;
  end(): Promise<void>;
};
type Mysql2Conn = {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
  release(): void;
};

const mysqlSql: DialectSql = {
  // DDL is byte-for-byte aligned with the PHP MySQLDriver, except Datastorage
  // which is created as InnoDB (transactional) instead of MyISAM. Existing
  // MyISAM tables from PHP deployments are read/written as-is.
  ddl(table: string, kind: TableKind): string {
    switch (kind) {
      case 'concept':
        return `CREATE TABLE IF NOT EXISTS \`${table}\` (
          \`id\` int(10) UNSIGNED NOT NULL AUTO_INCREMENT,
          \`code\` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
          \`shortname\` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
          PRIMARY KEY (\`id\`),
          UNIQUE KEY \`shortname\` (\`shortname\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
      case 'triplet':
        return `CREATE TABLE IF NOT EXISTS \`${table}\` (
          \`id\` int(10) UNSIGNED NOT NULL AUTO_INCREMENT,
          \`idConceptStart\` int(10) UNSIGNED NOT NULL,
          \`idConceptLink\` int(10) UNSIGNED NOT NULL,
          \`idConceptTarget\` int(10) UNSIGNED NOT NULL,
          \`flag\` int(11) NOT NULL,
          PRIMARY KEY (\`id\`),
          UNIQUE KEY \`idx_name\` (\`idConceptStart\`,\`idConceptLink\`,\`idConceptTarget\`),
          KEY \`idConceptTarget\` (\`idConceptTarget\`,\`idConceptLink\`,\`idConceptStart\`),
          KEY \`idConceptLink\` (\`idConceptLink\`,\`idConceptTarget\`,\`idConceptStart\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
      case 'reference':
        return `CREATE TABLE IF NOT EXISTS \`${table}\` (
          \`id\` int(10) UNSIGNED NOT NULL AUTO_INCREMENT,
          \`idConcept\` int(10) UNSIGNED NOT NULL,
          \`linkReferenced\` int(10) UNSIGNED NOT NULL,
          \`value\` varchar(255) CHARACTER SET utf8mb4 NOT NULL DEFAULT '',
          PRIMARY KEY (\`id\`),
          UNIQUE KEY \`unique_ref\` (\`idConcept\`,\`linkReferenced\`),
          KEY \`linkReferenced\` (\`linkReferenced\`),
          KEY \`ValueReference\` (\`value\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
      case 'storage':
        return `CREATE TABLE IF NOT EXISTS \`${table}\` (
          \`linkReferenced\` int(10) UNSIGNED NOT NULL,
          \`value\` mediumtext CHARACTER SET utf8mb4 NOT NULL,
          PRIMARY KEY (\`linkReferenced\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
      case 'config':
        return `CREATE TABLE IF NOT EXISTS \`${table}\` (
          \`id\` int(10) UNSIGNED NOT NULL AUTO_INCREMENT,
          \`name\` varchar(255) NOT NULL,
          \`value\` varchar(255) NOT NULL,
          PRIMARY KEY (\`id\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
      case 'embedding':
        return `CREATE TABLE IF NOT EXISTS \`${table}\` (
          \`conceptId\` int(10) UNSIGNED NOT NULL,
          \`embedding\` JSON NOT NULL,
          \`textHash\` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
          \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (\`conceptId\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
    }
  },
  upsertTriplet(table) {
    return `INSERT INTO \`${table}\` (idConceptStart, idConceptLink, idConceptTarget, flag) VALUES (?, ?, ?, 0)
      ON DUPLICATE KEY UPDATE flag = 0, id = LAST_INSERT_ID(id)`;
  },
  upsertReference(table) {
    return `INSERT INTO \`${table}\` (idConcept, linkReferenced, value) VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE value = ?, id = LAST_INSERT_ID(id)`;
  },
  upsertStorage(table) {
    return `INSERT INTO \`${table}\` (linkReferenced, value) VALUES (?, ?)
      ON DUPLICATE KEY UPDATE value = ?`;
  },
  upsertEmbedding(table) {
    return `INSERT INTO \`${table}\` (conceptId, embedding, textHash) VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE embedding = ?, textHash = ?`;
  },
  castNumeric: (expr) => `CAST(${expr} AS DECIMAL(30,10))`,
  randomOrder: () => 'RAND()',
  quoteIdent: (name) => `\`${name.replace(/`/g, '``')}\``,
  upsertReturnsId: false,
};

function toExecResult(result: unknown): ExecResult {
  const r = result as { insertId?: number | bigint; affectedRows?: number };
  return {
    insertId: r.insertId ? Number(r.insertId) : null,
    affected: r.affectedRows ?? 0,
  };
}

export class MysqlDriver implements Driver {
  readonly dialect = 'mysql' as const;
  readonly sql = mysqlSql;

  private constructor(
    private readonly pool: Mysql2Pool,
    private readonly logger: Logger,
  ) {}

  static async create(config: MysqlConnectionConfig | string, logger: Logger): Promise<MysqlDriver> {
    let mysql: { createPool(opts: unknown): Mysql2Pool };
    try {
      mysql = (await import('mysql2/promise')) as unknown as { createPool(opts: unknown): Mysql2Pool };
    } catch {
      throw new SandraConnectionError('mysql2 is not installed. Run: npm install mysql2');
    }
    const pool =
      typeof config === 'string'
        ? mysql.createPool({ uri: config, multipleStatements: true, charset: 'utf8mb4_unicode_ci' })
        : mysql.createPool({
            host: config.host,
            port: config.port ?? 3306,
            user: config.user,
            password: config.password ?? '',
            database: config.database,
            connectionLimit: config.connectionLimit ?? 10,
            multipleStatements: true,
            charset: 'utf8mb4_unicode_ci',
          });
    return new MysqlDriver(pool, logger);
  }

  private async runOn(
    target: { query(sql: string, params?: unknown[]): Promise<[unknown, unknown]> },
    sql: string,
    params: readonly SqlParam[],
  ): Promise<[unknown, unknown]> {
    const start = performance.now();
    try {
      const out = await target.query(sql, params as unknown[]);
      this.logger.query?.(sql, performance.now() - start);
      return out;
    } catch (err) {
      this.logger.query?.(sql, performance.now() - start, err);
      throw new SandraQueryError((err as Error).message, sql, { cause: err });
    }
  }

  async query<T = Row>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
    const [rows] = await this.runOn(this.pool, sql, params);
    return rows as T[];
  }

  async execute(sql: string, params: readonly SqlParam[] = []): Promise<ExecResult> {
    const [result] = await this.runOn(this.pool, sql, params);
    return toExecResult(result);
  }

  async acquire(): Promise<DriverConnection> {
    const conn = await this.pool.getConnection();
    const run = (sql: string, params: readonly SqlParam[]) => this.runOn(conn, sql, params);
    return {
      query: async <T = Row>(sql: string, params: readonly SqlParam[] = []) => {
        const [rows] = await run(sql, params);
        return rows as T[];
      },
      execute: async (sql: string, params: readonly SqlParam[] = []) => {
        const [result] = await run(sql, params);
        return toExecResult(result);
      },
      release: async () => {
        conn.release();
      },
    };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
