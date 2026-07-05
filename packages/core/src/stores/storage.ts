/** Data storage: one long text value per triplet id (PHP: rawSetStorage/rawGetStorage). */
import type { SandraContext } from '../context.js';
import type { WriteOpts } from './concept.js';

export class StorageStore {
  constructor(private readonly ctx: () => SandraContext) {}

  async set(tripletId: number, value: string, opts?: WriteOpts): Promise<void> {
    const { tables, driver } = this.ctx();
    await this.ctx()
      .q(opts?.tx)
      .execute(driver.sql.upsertStorage(tables.storage), [tripletId, value, value]);
  }

  async get(tripletId: number): Promise<string | null> {
    const { tables } = this.ctx();
    const rows = await this.ctx()
      .q()
      .query<{ value: string }>(`SELECT value FROM ${tables.storage} WHERE linkReferenced = ?`, [tripletId]);
    return rows[0]?.value ?? null;
  }

  async getMany(tripletIds: readonly number[]): Promise<Map<number, string>> {
    if (tripletIds.length === 0) return new Map();
    const { tables } = this.ctx();
    const placeholders = tripletIds.map(() => '?').join(', ');
    const rows = await this.ctx()
      .q()
      .query<{ linkReferenced: number; value: string }>(
        `SELECT linkReferenced, value FROM ${tables.storage} WHERE linkReferenced IN (${placeholders})`,
        tripletIds as number[],
      );
    return new Map(rows.map((r) => [Number(r.linkReferenced), r.value]));
  }

  async delete(tripletIds: readonly number[], opts?: WriteOpts): Promise<void> {
    if (tripletIds.length === 0) return;
    const { tables } = this.ctx();
    const placeholders = tripletIds.map(() => '?').join(', ');
    await this.ctx()
      .q(opts?.tx)
      .execute(`DELETE FROM ${tables.storage} WHERE linkReferenced IN (${placeholders})`, tripletIds as number[]);
  }
}
