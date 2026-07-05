/**
 * Reference key-value rows attached to triplets (PHP: rawCreateReference).
 * Values live in a varchar(255) column; the overflow policy replaces the
 * PHP lib's silent substr(...,255):
 *  - 'error'    (default) throw ReferenceOverflowError
 *  - 'truncate' keep PHP behavior explicitly
 *  - 'storage'  handled one level up by the entity layer (full value goes
 *               to Datastorage, a 255-char prefix stays searchable here)
 */
import type { SandraContext } from '../context.js';
import { ReferenceOverflowError } from '../errors.js';
import type { WriteOpts } from './concept.js';

export const REFERENCE_MAX_LENGTH = 255;

export interface ReferenceRow {
  id: number;
  idConcept: number;
  linkReferenced: number;
  value: string;
}

export type RefValue = string | number | boolean | null;

export function stringifyRefValue(value: RefValue): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
}

export class ReferenceStore {
  constructor(private readonly ctx: () => SandraContext) {}

  /**
   * Enforce the configured overflow policy. Returns the (possibly truncated)
   * value to write, and whether it overflowed.
   */
  applyOverflowPolicy(refName: string, value: string): { value: string; overflowed: boolean } {
    if (value.length <= REFERENCE_MAX_LENGTH) return { value, overflowed: false };
    const policy = this.ctx().referenceOverflow;
    if (policy === 'error') throw new ReferenceOverflowError(refName, value.length);
    return { value: value.slice(0, REFERENCE_MAX_LENGTH), overflowed: true };
  }

  /** Upsert on UNIQUE(idConcept, linkReferenced). Returns the reference row id. */
  async set(refConceptId: number, tripletId: number, value: string, opts?: WriteOpts): Promise<number> {
    const { tables, driver } = this.ctx();
    const res = await this.ctx()
      .q(opts?.tx)
      .execute(driver.sql.upsertReference(tables.reference), [refConceptId, tripletId, value, value]);
    if (res.insertId !== null && res.insertId !== 0) return res.insertId;
    const rows = await this.ctx()
      .q(opts?.tx)
      .query<{ id: number }>(
        `SELECT id FROM ${tables.reference} WHERE idConcept = ? AND linkReferenced = ?`,
        [refConceptId, tripletId],
      );
    return Number(rows[0]!.id);
  }

  /** All references attached to one triplet id. */
  async forTriplet(tripletId: number): Promise<ReferenceRow[]> {
    const { tables } = this.ctx();
    const rows = await this.ctx()
      .q()
      .query<ReferenceRow>(
        `SELECT id, idConcept, linkReferenced, value FROM ${tables.reference} WHERE linkReferenced = ?`,
        [tripletId],
      );
    return rows.map((r) => ({
      id: Number(r.id),
      idConcept: Number(r.idConcept),
      linkReferenced: Number(r.linkReferenced),
      value: r.value,
    }));
  }

  /** Batch: all references for many triplet ids (hydration path — one query). */
  async forTriplets(tripletIds: readonly number[]): Promise<ReferenceRow[]> {
    if (tripletIds.length === 0) return [];
    const { tables } = this.ctx();
    const placeholders = tripletIds.map(() => '?').join(', ');
    const rows = await this.ctx()
      .q()
      .query<ReferenceRow>(
        `SELECT id, idConcept, linkReferenced, value FROM ${tables.reference} WHERE linkReferenced IN (${placeholders})`,
        tripletIds as number[],
      );
    return rows.map((r) => ({
      id: Number(r.id),
      idConcept: Number(r.idConcept),
      linkReferenced: Number(r.linkReferenced),
      value: r.value,
    }));
  }

  async delete(refConceptId: number, tripletId: number, opts?: WriteOpts): Promise<void> {
    const { tables } = this.ctx();
    await this.ctx()
      .q(opts?.tx)
      .execute(`DELETE FROM ${tables.reference} WHERE idConcept = ? AND linkReferenced = ?`, [
        refConceptId,
        tripletId,
      ]);
  }

  /** Hard delete all references hanging on the given triplet ids. */
  async deleteForTriplets(tripletIds: readonly number[], opts?: WriteOpts): Promise<void> {
    if (tripletIds.length === 0) return;
    const { tables } = this.ctx();
    const placeholders = tripletIds.map(() => '?').join(', ');
    await this.ctx()
      .q(opts?.tx)
      .execute(`DELETE FROM ${tables.reference} WHERE linkReferenced IN (${placeholders})`, tripletIds as number[]);
  }
}
