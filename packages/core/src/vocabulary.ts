/**
 * System-concept vocabulary (PHP: SystemConcept), but lazy by default:
 * shortname→id resolution hits an in-instance cache, falls back to a
 * single-row SELECT, and only then INSERTs (get-or-create). preload()
 * restores the old "load everything at boot" behavior when wanted.
 *
 * Matches PHP conventions exactly:
 * - system concept row: code = "system concept {shortname}", shortname set
 * - case-insensitive dedup (first-loaded wins, like PHP's listAll)
 */
import type { Queryable } from './driver/types.js';
import { NotFoundError, SandraUsageError } from './errors.js';
import type { SandraContext } from './context.js';
import type { SandraTransaction } from './tx/transaction.js';

export class Vocabulary {
  private byShortname = new Map<string, number>(); // exact
  private byLower = new Map<string, number>(); // case-insensitive fallback
  private byId = new Map<number, string>();
  private preloaded = false;

  constructor(private readonly ctx: () => SandraContext) {}

  private remember(shortname: string, id: number): void {
    this.byShortname.set(shortname, id);
    const lower = shortname.toLowerCase();
    if (!this.byLower.has(lower)) this.byLower.set(lower, id);
    if (!this.byId.has(id)) this.byId.set(id, shortname);
  }

  /** Bulk-load all shortname concepts (opt-in; PHP's default behavior). */
  async preload(): Promise<void> {
    const { tables } = this.ctx();
    const rows = await this.ctx()
      .q()
      .query<{ id: number; shortname: string }>(
        `SELECT id, shortname FROM ${tables.concept} WHERE shortname IS NOT NULL AND shortname != ''`,
      );
    for (const row of rows) this.remember(row.shortname, Number(row.id));
    this.preloaded = true;
  }

  /**
   * Resolve a shortname to its concept id. Numeric input passes through.
   * With create (default true), missing shortnames are created.
   */
  async getId(shortname: string | number, opts?: { create?: boolean; tx?: SandraTransaction }): Promise<number> {
    if (typeof shortname === 'number') return shortname;
    if (/^\d+$/.test(shortname)) return Number(shortname);
    if (shortname.length === 0) throw new SandraUsageError('Empty concept shortname');

    const cached = this.byShortname.get(shortname) ?? this.byLower.get(shortname.toLowerCase());
    if (cached !== undefined) return cached;

    const create = opts?.create ?? true;
    const q = this.ctx().q(opts?.tx);
    const found = await this.lookup(shortname, q);
    if (found !== null) return found;
    if (this.preloaded && !create) {
      throw new NotFoundError(`Unknown concept shortname "${shortname}"`);
    }
    if (!create) throw new NotFoundError(`Unknown concept shortname "${shortname}"`);
    return this.create(shortname, q);
  }

  /** Resolve without creating; null when absent. */
  async findId(shortname: string): Promise<number | null> {
    if (/^\d+$/.test(shortname)) return Number(shortname);
    const cached = this.byShortname.get(shortname) ?? this.byLower.get(shortname.toLowerCase());
    if (cached !== undefined) return cached;
    return this.lookup(shortname, this.ctx().q());
  }

  private async lookup(shortname: string, q: Queryable): Promise<number | null> {
    const { tables } = this.ctx();
    const rows = await q.query<{ id: number; shortname: string }>(
      `SELECT id, shortname FROM ${tables.concept} WHERE shortname = ?`,
      [shortname],
    );
    const row = rows[0];
    if (!row) return null;
    this.remember(row.shortname, Number(row.id));
    return Number(row.id);
  }

  private async create(shortname: string, q: Queryable): Promise<number> {
    const { tables, driver } = this.ctx();
    try {
      const res = await q.execute(
        `INSERT INTO ${tables.concept} (code, shortname) VALUES (?, ?)${driver.sql.upsertReturnsId ? ' RETURNING id' : ''}`,
        [`system concept ${shortname}`, shortname],
      );
      const id = res.insertId;
      if (id === null) throw new NotFoundError(`Failed to create concept "${shortname}"`);
      this.remember(shortname, id);
      return id;
    } catch (err) {
      // Concurrent creation race: another connection inserted it first.
      const found = await this.lookup(shortname, q);
      if (found !== null) return found;
      throw err;
    }
  }

  /**
   * Resolve many shortnames in one round trip (used by the query compiler
   * and hydrator). Missing ones are created when create is set.
   */
  async getIds(
    shortnames: readonly (string | number)[],
    opts?: { create?: boolean; tx?: SandraTransaction },
  ): Promise<Map<string | number, number>> {
    const out = new Map<string | number, number>();
    const missing: string[] = [];
    for (const name of shortnames) {
      if (typeof name === 'number') {
        out.set(name, name);
        continue;
      }
      const cached = this.byShortname.get(name) ?? this.byLower.get(name.toLowerCase());
      if (cached !== undefined) out.set(name, cached);
      else missing.push(name);
    }
    if (missing.length > 0) {
      const { tables } = this.ctx();
      const q = this.ctx().q(opts?.tx);
      const placeholders = missing.map(() => '?').join(', ');
      const rows = await q.query<{ id: number; shortname: string }>(
        `SELECT id, shortname FROM ${tables.concept} WHERE shortname IN (${placeholders})`,
        missing,
      );
      const foundLower = new Map<string, { id: number; shortname: string }>();
      for (const row of rows) {
        this.remember(row.shortname, Number(row.id));
        foundLower.set(row.shortname.toLowerCase(), { id: Number(row.id), shortname: row.shortname });
      }
      for (const name of missing) {
        const hit = foundLower.get(name.toLowerCase());
        if (hit) {
          out.set(name, hit.id);
        } else if (opts?.create) {
          out.set(name, await this.create(name, q));
        }
      }
    }
    return out;
  }

  /** Reverse lookup: id → shortname (null when the concept has none). */
  async getShortname(id: number): Promise<string | null> {
    const cached = this.byId.get(id);
    if (cached !== undefined) return cached;
    const { tables } = this.ctx();
    const rows = await this.ctx()
      .q()
      .query<{ shortname: string | null }>(`SELECT shortname FROM ${tables.concept} WHERE id = ?`, [id]);
    const shortname = rows[0]?.shortname ?? null;
    if (shortname) this.remember(shortname, id);
    return shortname;
  }

  /** Batch reverse lookup. Ids without a shortname map to null. */
  async getShortnames(ids: readonly number[]): Promise<Map<number, string | null>> {
    const out = new Map<number, string | null>();
    const missing: number[] = [];
    for (const id of ids) {
      const cached = this.byId.get(id);
      if (cached !== undefined) out.set(id, cached);
      else missing.push(id);
    }
    if (missing.length > 0) {
      const { tables } = this.ctx();
      const placeholders = missing.map(() => '?').join(', ');
      const rows = await this.ctx()
        .q()
        .query<{ id: number; shortname: string | null }>(
          `SELECT id, shortname FROM ${tables.concept} WHERE id IN (${placeholders})`,
          missing,
        );
      const byId = new Map(rows.map((r) => [Number(r.id), r.shortname]));
      for (const id of missing) {
        const shortname = byId.get(id) ?? null;
        if (shortname) this.remember(shortname, id);
        out.set(id, shortname);
      }
    }
    return out;
  }

  /** Pattern search over shortnames (SQL LIKE, % wildcards). */
  async search(pattern: string, limit = 50, offset = 0): Promise<Array<{ id: number; shortname: string }>> {
    const { tables } = this.ctx();
    const rows = await this.ctx()
      .q()
      .query<{ id: number; shortname: string }>(
        `SELECT id, shortname FROM ${tables.concept}
         WHERE shortname IS NOT NULL AND shortname != '' AND LOWER(shortname) LIKE LOWER(?)
         ORDER BY shortname LIMIT ${Math.max(0, Math.floor(limit))} OFFSET ${Math.max(0, Math.floor(offset))}`,
        [pattern],
      );
    for (const row of rows) this.remember(row.shortname, Number(row.id));
    return rows.map((r) => ({ id: Number(r.id), shortname: r.shortname }));
  }
}
