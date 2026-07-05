/** Database driver seam — one implementation per dialect (mysql / sqlite / postgres). */

export type SqlParam = string | number | boolean | null;
export type Row = Record<string, unknown>;

export type Dialect = 'mysql' | 'sqlite' | 'postgres';

export interface ExecResult {
  /** Auto-increment / RETURNING id when available, else null. */
  insertId: number | null;
  affected: number;
}

/** Anything that can run SQL: the pooled driver or a dedicated transaction connection. */
export interface Queryable {
  query<T = Row>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
  execute(sql: string, params?: readonly SqlParam[]): Promise<ExecResult>;
}

/** A dedicated connection checked out for a transaction. */
export interface DriverConnection extends Queryable {
  release(): Promise<void>;
}

export type TableKind = 'concept' | 'triplet' | 'reference' | 'storage' | 'config' | 'embedding';

/**
 * Per-dialect SQL fragments. All statements use `?` placeholders — the driver
 * rewrites them internally when needed (postgres $n).
 */
export interface DialectSql {
  ddl(table: string, kind: TableKind): string;
  /** Upsert on UNIQUE(start,link,target); resets flag to 0; returns the row id. */
  upsertTriplet(table: string): string;
  /** Upsert on UNIQUE(idConcept,linkReferenced); returns the row id. Params: (idConcept, linkReferenced, value, value). */
  upsertReference(table: string): string;
  /** Upsert on PK linkReferenced. Params: (linkReferenced, value, value). */
  upsertStorage(table: string): string;
  /** Upsert on PK conceptId. Params: (conceptId, embedding, textHash, embedding, textHash). */
  upsertEmbedding(table: string): string;
  castNumeric(expr: string): string;
  randomOrder(): string;
  quoteIdent(name: string): string;
  /** Whether upsert statements yield the id via RETURNING (true) or lastInsertId (false). */
  upsertReturnsId: boolean;
}

export interface Driver extends Queryable {
  readonly dialect: Dialect;
  readonly sql: DialectSql;
  acquire(): Promise<DriverConnection>;
  close(): Promise<void>;
}

// --- connection option shapes -------------------------------------------------

export interface MysqlConnectionConfig {
  host: string;
  port?: number;
  user: string;
  password?: string;
  database: string;
  connectionLimit?: number;
}

export interface PostgresConnectionConfig {
  host: string;
  port?: number;
  user: string;
  password?: string;
  database: string;
  max?: number;
}

export interface SqliteConnectionConfig {
  /** File path or ':memory:'. */
  file: string;
}

export type ConnectionInput =
  | string // URL: mysql://..., postgres://..., sqlite file path or ':memory:'
  | MysqlConnectionConfig
  | PostgresConnectionConfig
  | SqliteConnectionConfig;
