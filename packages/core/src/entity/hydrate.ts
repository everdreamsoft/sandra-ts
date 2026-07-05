/**
 * Batch hydration: selection rows → Entity objects in exactly two queries
 * (references IN + optional storage IN). Never one-query-per-entity.
 */
import type { Services } from '../services.js';
import { Entity } from './entity.js';

export interface SelectionRow {
  conceptId: number;
  entityId: number; // contained_in_file triplet id
}

export interface HydrateOptions {
  fields?: string[]; // projection of ref shortnames
  withStorage?: boolean;
  isa: string;
  file: string;
}

export async function hydrateEntities(
  services: Services,
  rows: readonly SelectionRow[],
  opts: HydrateOptions,
): Promise<Entity[]> {
  if (rows.length === 0) return [];
  const entityIds = rows.map((r) => r.entityId);

  const refRows = await services.references.forTriplets(entityIds);
  const refConceptIds = [...new Set(refRows.map((r) => r.idConcept))];
  const shortnames = await services.ctx().vocab.getShortnames(refConceptIds);

  const refsByEntity = new Map<number, Record<string, string>>();
  for (const row of refRows) {
    const name = shortnames.get(row.idConcept);
    if (!name) continue;
    if (opts.fields && !opts.fields.includes(name)) continue;
    let map = refsByEntity.get(row.linkReferenced);
    if (!map) {
      map = {};
      refsByEntity.set(row.linkReferenced, map);
    }
    map[name] = row.value;
  }

  let storageByEntity: Map<number, string> | undefined;
  if (opts.withStorage) {
    storageByEntity = await services.storage.getMany(entityIds);
  }

  return rows.map(
    (row) =>
      new Entity(services, {
        id: row.entityId,
        conceptId: row.conceptId,
        isa: opts.isa,
        file: opts.file,
        refs: refsByEntity.get(row.entityId) ?? {},
        storage: storageByEntity?.get(row.entityId),
      }),
  );
}
