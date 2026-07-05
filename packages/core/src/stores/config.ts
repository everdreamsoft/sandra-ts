/** Simple key/value config table ({env}_SandraConfig). */
import type { SandraContext } from '../context.js';
import type { WriteOpts } from './concept.js';

export class ConfigStore {
  constructor(private readonly ctx: () => SandraContext) {}

  async get(name: string): Promise<string | null> {
    const { tables } = this.ctx();
    const rows = await this.ctx()
      .q()
      .query<{ value: string }>(`SELECT value FROM ${tables.config} WHERE name = ? ORDER BY id DESC LIMIT 1`, [name]);
    return rows[0]?.value ?? null;
  }

  async set(name: string, value: string, opts?: WriteOpts): Promise<void> {
    const { tables } = this.ctx();
    const q = this.ctx().q(opts?.tx);
    const existing = await q.query<{ id: number }>(`SELECT id FROM ${tables.config} WHERE name = ? LIMIT 1`, [name]);
    if (existing[0]) {
      await q.execute(`UPDATE ${tables.config} SET value = ? WHERE id = ?`, [value, Number(existing[0].id)]);
    } else {
      await q.execute(`INSERT INTO ${tables.config} (name, value) VALUES (?, ?)`, [name, value]);
    }
  }
}
