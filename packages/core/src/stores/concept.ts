/** Raw concept rows (PHP: DatabaseAdapter::rawCreateConcept + concept reads). */
import type { SandraContext } from '../context.js';
import type { SandraTransaction } from '../tx/transaction.js';

export interface ConceptRow {
  id: number;
  code: string;
  shortname: string | null;
}

export interface WriteOpts {
  tx?: SandraTransaction;
}

export class ConceptStore {
  constructor(private readonly ctx: () => SandraContext) {}

  /** Insert a bare concept (code only, no shortname). Returns its id. */
  async create(code: string, opts?: WriteOpts): Promise<number> {
    const { tables, driver } = this.ctx();
    const res = await this.ctx()
      .q(opts?.tx)
      .execute(
        `INSERT INTO ${tables.concept} (code) VALUES (?)${driver.sql.upsertReturnsId ? ' RETURNING id' : ''}`,
        [code],
      );
    return res.insertId!;
  }

  async get(id: number): Promise<ConceptRow | null> {
    const { tables } = this.ctx();
    const rows = await this.ctx()
      .q()
      .query<ConceptRow>(`SELECT id, code, shortname FROM ${tables.concept} WHERE id = ?`, [id]);
    const row = rows[0];
    return row ? { id: Number(row.id), code: row.code, shortname: row.shortname } : null;
  }

  async getMany(ids: readonly number[]): Promise<Map<number, ConceptRow>> {
    if (ids.length === 0) return new Map();
    const { tables } = this.ctx();
    const placeholders = ids.map(() => '?').join(', ');
    const rows = await this.ctx()
      .q()
      .query<ConceptRow>(
        `SELECT id, code, shortname FROM ${tables.concept} WHERE id IN (${placeholders})`,
        ids as number[],
      );
    return new Map(rows.map((r) => [Number(r.id), { id: Number(r.id), code: r.code, shortname: r.shortname }]));
  }

  async delete(id: number, opts?: WriteOpts): Promise<void> {
    const { tables } = this.ctx();
    await this.ctx().q(opts?.tx).execute(`DELETE FROM ${tables.concept} WHERE id = ?`, [id]);
  }
}
