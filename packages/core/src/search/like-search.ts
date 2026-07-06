/**
 * SQL LIKE search over reference values (PHP: Search/SqlSearch) —
 * case-insensitive, bound params, never loads a factory into memory.
 */
import type { Services } from '../services.js';

export interface SearchHit {
  conceptId: number;
  entityId: number;
  matchedRef: string | null;
  matchedValue: string;
  isa: string | null;
  file: string | null;
}

export class LikeSearch {
  constructor(private readonly services: Services) {}

  /**
   * Search entities whose reference values contain the query.
   * Scope with isa/file to restrict to one factory.
   */
  async entities(
    query: string,
    opts?: { isa?: string; file?: string; limit?: number },
  ): Promise<SearchHit[]> {
    const { ctx } = this.services;
    const t = ctx().tables;
    const vocab = ctx().vocab;
    const limit = Math.min(Math.max(1, opts?.limit ?? 50), 500);

    const cifId = await vocab.findId('contained_in_file');
    if (cifId === null) return [];

    const params: Array<string | number> = [`%${query.toLowerCase()}%`];
    let scope = '';

    // ACL: restrict the containment anchor to readable files (indexed column)
    const access = ctx().access;
    if (access) {
      const filter = access.readFilterSql('l', t.triplet, ctx().activeFlag);
      if (filter === 'NONE') return [];
      if (filter !== null) {
        scope += ` AND ${filter.sql}`;
        params.push(...filter.params);
      }
    }
    if (opts?.file || opts?.isa) {
      const fileName = opts.file ?? (opts.isa ? `${opts.isa}_file` : undefined);
      if (fileName) {
        const fileId = await vocab.findId(fileName);
        if (fileId === null) return [];
        scope = ' AND l.idConceptTarget = ?';
        params.push(fileId);
      }
    }
    params.push(cifId);

    const rows = await ctx()
      .q()
      .query<{ conceptId: number; entityId: number; refConcept: number; value: string; fileTarget: number }>(
        `SELECT DISTINCT l.idConceptStart AS conceptId, l.id AS entityId,
                r.idConcept AS refConcept, r.value AS value, l.idConceptTarget AS fileTarget
         FROM ${t.reference} r
         INNER JOIN ${t.triplet} l ON l.id = r.linkReferenced
         WHERE LOWER(r.value) LIKE ?${scope}
           AND l.idConceptLink = ?
           AND ${ctx().activeFlag('l')}
         LIMIT ${limit}`,
        params,
      );

    const conceptIds = [...new Set(rows.flatMap((r) => [Number(r.refConcept), Number(r.fileTarget)]))];
    const names = await vocab.getShortnames(conceptIds);

    return rows.map((r) => ({
      conceptId: Number(r.conceptId),
      entityId: Number(r.entityId),
      matchedRef: names.get(Number(r.refConcept)) ?? null,
      matchedValue: r.value,
      isa: null,
      file: names.get(Number(r.fileTarget)) ?? null,
    }));
  }

  /** Search system concepts by shortname pattern. */
  async concepts(query: string, limit = 50): Promise<Array<{ id: number; shortname: string }>> {
    return this.services.ctx().vocab.search(`%${query}%`, limit);
  }
}
