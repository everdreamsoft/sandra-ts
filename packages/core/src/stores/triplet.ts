/** Triplet CRUD (PHP: DatabaseAdapter::rawCreateTriplet / rawGetTriplets / rawFlag). */
import type { SandraContext } from '../context.js';
import type { SandraTransaction } from '../tx/transaction.js';
import type { WriteOpts } from './concept.js';

export interface TripletRow {
  id: number;
  subject: number; // idConceptStart
  verb: number; // idConceptLink
  target: number; // idConceptTarget
  flag: number;
}

interface RawTripletRow {
  id: number;
  idConceptStart: number;
  idConceptLink: number;
  idConceptTarget: number;
  flag: number;
}

function mapRow(r: RawTripletRow): TripletRow {
  return {
    id: Number(r.id),
    subject: Number(r.idConceptStart),
    verb: Number(r.idConceptLink),
    target: Number(r.idConceptTarget),
    flag: Number(r.flag),
  };
}

export class TripletStore {
  constructor(private readonly ctx: () => SandraContext) {}

  /** Upsert on UNIQUE(subject, verb, target); resets flag to 0. Returns the triplet id. */
  async create(subject: number, verb: number, target: number, opts?: WriteOpts): Promise<number> {
    const { tables, driver } = this.ctx();
    const res = await this.ctx()
      .q(opts?.tx)
      .execute(driver.sql.upsertTriplet(tables.triplet), [subject, verb, target]);
    if (res.insertId !== null) return res.insertId;
    // MySQL edge: ON DUPLICATE with no changed column can report insertId 0 — re-select.
    const rows = await this.ctx()
      .q(opts?.tx)
      .query<{ id: number }>(
        `SELECT id FROM ${tables.triplet} WHERE idConceptStart = ? AND idConceptLink = ? AND idConceptTarget = ?`,
        [subject, verb, target],
      );
    return Number(rows[0]!.id);
  }

  async getById(id: number): Promise<TripletRow | null> {
    const { tables } = this.ctx();
    const rows = await this.ctx()
      .q()
      .query<RawTripletRow>(
        `SELECT id, idConceptStart, idConceptLink, idConceptTarget, flag FROM ${tables.triplet} WHERE id = ?`,
        [id],
      );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  /**
   * Fetch active triplets matching any combination of subject/verb/target.
   * (PHP rawGetTriplets, with the consistent active-flag predicate.)
   */
  async find(
    filter: { subject?: number; verb?: number; target?: number },
    opts?: { includeDeleted?: boolean; limit?: number },
  ): Promise<TripletRow[]> {
    const ctx = this.ctx();
    const conditions: string[] = [];
    const params: number[] = [];
    if (filter.subject !== undefined) {
      conditions.push('idConceptStart = ?');
      params.push(filter.subject);
    }
    if (filter.verb !== undefined) {
      conditions.push('idConceptLink = ?');
      params.push(filter.verb);
    }
    if (filter.target !== undefined) {
      conditions.push('idConceptTarget = ?');
      params.push(filter.target);
    }
    if (!opts?.includeDeleted) conditions.push(ctx.activeFlag(ctx.tables.triplet));
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = opts?.limit ? ` LIMIT ${Math.max(1, Math.floor(opts.limit))}` : '';
    const rows = await ctx
      .q()
      .query<RawTripletRow>(
        `SELECT id, idConceptStart, idConceptLink, idConceptTarget, flag FROM ${ctx.tables.triplet} ${where}${limit}`,
        params,
      );
    return rows.map(mapRow);
  }

  /** Update the target of an existing (subject, verb) link, or create it. (PHP updateOnExistingLK) */
  async setTarget(subject: number, verb: number, target: number, opts?: WriteOpts): Promise<number> {
    const { tables } = this.ctx();
    const ctx = this.ctx();
    const existing = await this.ctx()
      .q(opts?.tx)
      .query<{ id: number }>(
        `SELECT id FROM ${tables.triplet} WHERE idConceptStart = ? AND idConceptLink = ? AND ${ctx.activeFlag(tables.triplet)} LIMIT 1`,
        [subject, verb],
      );
    if (existing[0]) {
      const id = Number(existing[0].id);
      await this.ctx()
        .q(opts?.tx)
        .execute(`UPDATE ${tables.triplet} SET idConceptTarget = ? WHERE id = ?`, [target, id]);
      return id;
    }
    return this.create(subject, verb, target, opts);
  }

  /** Soft-delete: set flag to the `deleted` concept id. */
  async softDelete(id: number, opts?: WriteOpts): Promise<void> {
    const ctx = this.ctx();
    await ctx
      .q(opts?.tx)
      .execute(`UPDATE ${ctx.tables.triplet} SET flag = ? WHERE id = ?`, [ctx.deletedId, id]);
  }

  /** Restore a soft-deleted triplet. */
  async restore(id: number, opts?: WriteOpts): Promise<void> {
    const { tables } = this.ctx();
    await this.ctx().q(opts?.tx).execute(`UPDATE ${tables.triplet} SET flag = 0 WHERE id = ?`, [id]);
  }

  /** Hard delete triplet rows by id. */
  async hardDelete(ids: readonly number[], opts?: WriteOpts): Promise<void> {
    if (ids.length === 0) return;
    const { tables } = this.ctx();
    const placeholders = ids.map(() => '?').join(', ');
    await this.ctx()
      .q(opts?.tx)
      .execute(`DELETE FROM ${tables.triplet} WHERE id IN (${placeholders})`, ids as number[]);
  }
}
