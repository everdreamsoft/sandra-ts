/** @internal Shared per-instance state passed to stores/factories. No globals. */
import type { AccessContext } from './acl/acl.js';
import type { Driver, Queryable } from './driver/types.js';
import type { Logger } from './logger.js';
import type { TableNames } from './schema/tables.js';
import type { SandraTransaction, TransactionRunner } from './tx/transaction.js';
import type { Vocabulary } from './vocabulary.js';

export type ReferenceOverflowPolicy = 'error' | 'truncate' | 'storage';
export type SoftDeleteMode = 'legacy' | 'strict';

export interface SandraContext {
  driver: Driver;
  tables: TableNames;
  logger: Logger;
  runner: TransactionRunner;
  vocab: Vocabulary;
  referenceOverflow: ReferenceOverflowPolicy;
  softDelete: SoftDeleteMode;
  /** Concept id of the `deleted` system concept, resolved at connect. */
  deletedId: number;
  /** ACL of the acting principal; undefined = root (unrestricted). */
  access?: AccessContext;
  /** Resolve the Queryable for a call: explicit tx > ambient tx > pooled driver. */
  q(tx?: SandraTransaction): Queryable;
  /** SQL predicate marking active (non-deleted) triplets for alias `a`. */
  activeFlag(alias: string): string;
}

export function makeActiveFlag(mode: SoftDeleteMode, deletedId: number) {
  return (alias: string): string =>
    mode === 'strict' ? `${alias}.flag = 0` : `${alias}.flag != ${deletedId}`;
}
