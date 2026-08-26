/**
 * EntityFactory (PHP: EntityFactory/FactoryBase) — CRUD and reads for one
 * (is_a, contained_in_file) entity type. Reads are SQL-side and paginated;
 * there is no "load the whole factory into memory" path.
 */
import type { SandraQuery } from '@everdreamsoft/sandraql';
import { defaultFile } from '@everdreamsoft/sandraql';
import { AccessDeniedError, NotFoundError, OperationCancelledError } from '../errors.js';
import { isProtectedVerb } from '../acl/acl.js';
import type { EntityEventListener, EntityEventName } from '../events.js';
import type { Services } from '../services.js';
import type { WriteOpts } from '../stores/concept.js';
import type { RefValue } from '../stores/reference.js';
import { stringifyRefValue } from '../stores/reference.js';
import { Validator, type ValidationRules } from '../validation.js';
import { Entity, REF_OVERFLOW_VERB } from './entity.js';
import { hydrateEntities, type SelectionRow } from './hydrate.js';
import { QueryBuilder } from '../query/builder.js';
import type { QueryExecutor } from '../query/executor.js';

export type LinkTarget = string | number | Entity;
export type LinkInput = Record<string, LinkTarget | LinkTarget[]>;
export type RefInput = Record<string, RefValue>;

export interface FindOptions {
  limit?: number;
  offset?: number;
  order?: { ref: string; direction?: 'ASC' | 'DESC'; numeric?: boolean };
  fields?: string[];
  withStorage?: boolean;
}

export class EntityFactory {
  readonly isa: string;
  readonly file: string;
  private validator: Validator | null = null;
  /** Whether createNew writes the creationTimestamp ref (PHP always does). */
  creationTimestamp = true;

  constructor(
    private readonly services: Services,
    private readonly executor: QueryExecutor,
    isa: string,
    file?: string,
  ) {
    this.isa = isa;
    this.file = file ?? defaultFile(isa);
  }

  setValidation(rules: ValidationRules): this {
    this.validator = new Validator(rules);
    return this;
  }

  on(event: EntityEventName, listener: EntityEventListener): this {
    this.services.events.on(event, listener);
    return this;
  }

  // ---- ACL guards ------------------------------------------------------------

  /** Write guard: sessions may only write into granted files; creating a brand-new file needs admin. */
  private async assertWrite(): Promise<void> {
    const access = this.services.ctx().access;
    if (!access) return;
    const fileId = await this.services.ctx().vocab.findId(this.file);
    if (fileId === null ? !access.isAdmin : !access.canWrite(fileId)) {
      throw new AccessDeniedError('write', this.file);
    }
  }

  /** @internal ACL check of link verbs (has_role / sandra_allow_* are admin-only). */
  private async assertLinkVerbsAllowed(links?: LinkInput): Promise<void> {
    const access = this.services.ctx().access;
    if (!access || access.isAdmin || !links) return;
    for (const verb of Object.keys(links)) {
      if (await isProtectedVerb(this.services.ctx, verb)) {
        throw new AccessDeniedError('admin', `verb "${verb}"`);
      }
    }
  }

  // ---- writes --------------------------------------------------------------

  /**
   * Create an entity: concept row (code "A {isa}") + is_a triplet +
   * contained_in_file triplet + creationTimestamp + refs + optional links,
   * all in one transaction (PHP: createNew).
   */
  async createNew(refs: RefInput, links?: LinkInput, opts?: WriteOpts): Promise<Entity> {
    await this.assertWrite();
    await this.assertLinkVerbsAllowed(links);
    this.validator?.validate(refs);

    const { ctx, concepts, triplets, references, storage, events } = this.services;
    const creating = await events.dispatch('entity.creating', null, { data: refs, factory: this.isa });
    if (creating.isPropagationStopped()) {
      throw new OperationCancelledError('Entity creation cancelled by event listener');
    }

    const entity = await ctx().runner.ensure(async () => {
      const tx = ctx().runner.current();
      const vocab = ctx().vocab;

      const conceptId = await concepts.create(`A ${this.isa}`, { tx });
      const isaId = await vocab.getId('is_a', { tx });
      const typeId = await vocab.getId(this.isa, { tx });
      await triplets.create(conceptId, isaId, typeId, { tx });

      const cifId = await vocab.getId('contained_in_file', { tx });
      const fileId = await vocab.getId(this.file, { tx });
      const entityId = await triplets.create(conceptId, cifId, fileId, { tx });

      const writtenRefs: Record<string, string> = {};
      if (this.creationTimestamp) {
        const tsId = await vocab.getId('creationTimestamp', { tx });
        const ts = String(Math.floor(Date.now() / 1000));
        await references.set(tsId, entityId, ts, { tx });
        writtenRefs['creationTimestamp'] = ts;
      }

      for (const [name, value] of Object.entries(refs)) {
        if (value === undefined) continue;
        const raw = stringifyRefValue(value);
        const { value: toWrite, overflowed } = references.applyOverflowPolicy(name, raw);
        const refConceptId = await vocab.getId(name, { tx });
        await references.set(refConceptId, entityId, toWrite, { tx });
        writtenRefs[name] = toWrite;
        if (overflowed && ctx().referenceOverflow === 'storage') {
          const verbId = await vocab.getId(REF_OVERFLOW_VERB, { tx });
          const overflowTriplet = await triplets.create(conceptId, verbId, refConceptId, { tx });
          await storage.set(overflowTriplet, raw, { tx });
        }
      }

      const created = new Entity(this.services, {
        id: entityId,
        conceptId,
        isa: this.isa,
        file: this.file,
        refs: writtenRefs,
      });

      if (links) await this.applyLinks(created, links);
      return created;
    }, opts?.tx);

    await events.dispatch('entity.created', entity, { factory: this.isa });
    return entity;
  }

  /**
   * File an EXISTING concept under this factory's file, with its own refs — a
   * facet.
   *
   * Refs hang on the contained_in_file triplet, so filing the same concept
   * under a second file gives it a second, DISJOINT ref set: one person is
   * `salary` in an HR file and `slack_id` in a colleagues file; one public
   * blockchain address carries a private label per user who tracks it. The
   * concept is not duplicated and nothing is moved — `createNew` mints a new
   * concept, this one does not.
   *
   * Grants are per file, so each facet is readable exactly by the readers of
   * its own file, while the concept itself stays visible to all of them.
   *
   * A facet may carry no caller-supplied ref — "I follow this address", the
   * presence being the information. What it may never be is ref-LESS: an entity
   * list is built by iterating the REFERENCES query, so a link with no
   * reference at all never appears and the facet would be invisible, its owner
   * included. The creationTimestamp below is what prevents that, exactly as in
   * createNew().
   */
  async attachFacet(conceptId: number, refs: RefInput, opts?: WriteOpts): Promise<Entity> {
    await this.assertWrite();
    this.validator?.validate(refs);

    const { ctx, triplets, references } = this.services;

    return ctx().runner.ensure(async () => {
      const tx = ctx().runner.current();
      const vocab = ctx().vocab;

      // Idempotent: the concept usually already carries this is_a, but filing
      // it under a factory of another type must stay queryable.
      const isaId = await vocab.getId('is_a', { tx });
      const typeId = await vocab.getId(this.isa, { tx });
      await triplets.create(conceptId, isaId, typeId, { tx });

      const cifId = await vocab.getId('contained_in_file', { tx });
      const fileId = await vocab.getId(this.file, { tx });
      const entityId = await triplets.create(conceptId, cifId, fileId, { tx });

      const writtenRefs: Record<string, string> = {};

      // Always written, unlike in createNew where it is optional: a facet with
      // no caller ref would otherwise not materialise at all.
      const tsId = await vocab.getId('creationTimestamp', { tx });
      const ts = String(Math.floor(Date.now() / 1000));
      await references.set(tsId, entityId, ts, { tx });
      writtenRefs['creationTimestamp'] = ts;

      for (const [name, value] of Object.entries(refs)) {
        if (value === undefined) continue;
        const raw = stringifyRefValue(value);
        const refConceptId = await vocab.getId(name, { tx });
        await references.set(refConceptId, entityId, raw, { tx });
        writtenRefs[name] = raw;
      }

      return new Entity(this.services, {
        id: entityId,
        conceptId,
        isa: this.isa,
        file: this.file,
        refs: writtenRefs,
      });
    }, opts?.tx);
  }

  private async applyLinks(entity: Entity, links: LinkInput): Promise<void> {
    for (const [verb, targetOrList] of Object.entries(links)) {
      const targets = Array.isArray(targetOrList) ? targetOrList : [targetOrList];
      for (const target of targets) {
        if (target instanceof Entity) await entity.setJoined(verb, target);
        else await entity.setBrother(verb, target);
      }
    }
  }

  /** Find by unique ref value, or create (PHP: getOrCreateFromRef). */
  async getOrCreateFromRef(ref: string, value: RefValue, extraRefs?: RefInput): Promise<Entity> {
    const existing = await this.first(ref, value);
    if (existing) return existing;
    return this.createNew({ [ref]: value, ...extraRefs });
  }

  /** Upsert on a ref value (PHP: createOrUpdateOnReference). */
  async createOrUpdateOnRef(ref: string, value: RefValue, refs: RefInput, links?: LinkInput): Promise<Entity> {
    const existing = await this.first(ref, value);
    if (existing) return this.update(existing, refs, links);
    return this.createNew({ [ref]: value, ...refs }, links);
  }

  /** Update refs (and optional links) on an entity. Validates in partial mode. */
  async update(entity: Entity, refs: RefInput, links?: LinkInput, opts?: WriteOpts): Promise<Entity> {
    await this.assertWrite();
    await this.assertLinkVerbsAllowed(links);
    this.validator?.validate(refs, { partial: true });

    const { ctx, events } = this.services;
    const updating = await events.dispatch('entity.updating', entity, { data: refs });
    if (updating.isPropagationStopped()) {
      throw new OperationCancelledError('Entity update cancelled by event listener');
    }

    await ctx().runner.ensure(async () => {
      for (const [name, value] of Object.entries(refs)) {
        if (value === undefined) continue;
        await entity.setRef(name, value);
      }
      if (links) await this.applyLinks(entity, links);
    }, opts?.tx);

    await events.dispatch('entity.updated', entity, { data: refs });
    return entity;
  }

  /** Delete (soft by default, hard removes all rows). */
  async deleteEntity(entity: Entity, opts?: WriteOpts & { hard?: boolean }): Promise<void> {
    await entity.delete(opts);
  }

  // ---- reads -----------------------------------------------------------------

  private baseAst(): SandraQuery {
    return { sandraql: '1.0', type: 'query', match: { isa: this.isa, file: this.file } };
  }

  /** Entity by its id (the contained_in_file triplet id). */
  async get(entityId: number, opts?: { withStorage?: boolean }): Promise<Entity | null> {
    const { ctx, triplets } = this.services;
    const access = ctx().access;
    const row = await triplets.getById(entityId);
    if (!row) return null;
    const cifId = await ctx().vocab.findId('contained_in_file');
    const fileId = await ctx().vocab.findId(this.file);
    if (row.verb !== cifId || row.target !== fileId) return null;
    // ACL: unreadable file behaves exactly like "not found" (no existence leak)
    if (access && !access.canRead(row.target)) return null;
    if (ctx().softDelete === 'strict' ? row.flag !== 0 : row.flag === ctx().deletedId) return null;
    const selection: SelectionRow[] = [{ conceptId: row.subject, entityId: row.id }];
    const [entity] = await hydrateEntities(this.services, selection, {
      isa: this.isa,
      file: this.file,
      withStorage: opts?.withStorage,
    });
    return entity ?? null;
  }

  /** Entity by its concept id. */
  async getByConceptId(conceptId: number, opts?: { withStorage?: boolean }): Promise<Entity | null> {
    const { ctx, triplets } = this.services;
    const cifId = await ctx().vocab.findId('contained_in_file');
    const fileId = await ctx().vocab.findId(this.file);
    if (cifId === null || fileId === null) return null;
    const access = ctx().access;
    if (access && !access.canRead(fileId)) return null;
    const rows = await triplets.find({ subject: conceptId, verb: cifId, target: fileId }, { limit: 1 });
    const row = rows[0];
    if (!row) return null;
    const [entity] = await hydrateEntities(this.services, [{ conceptId, entityId: row.id }], {
      isa: this.isa,
      file: this.file,
      withStorage: opts?.withStorage,
    });
    return entity ?? null;
  }

  /** First entity whose ref equals value (PHP: first / getEntityOnRef). */
  async first(ref: string, value: RefValue): Promise<Entity | null> {
    const ast = this.baseAst();
    ast.where = { ref, op: '=', value: stringifyRefValue(value) };
    ast.limit = 1;
    const result = await this.executor.execute(ast);
    return result.entities[0] ?? null;
  }

  /** All entities whose ref equals value (PHP: getAllWith). */
  async getAllWith(ref: string, value: RefValue, opts?: FindOptions): Promise<Entity[]> {
    const ast = this.baseAst();
    ast.where = { ref, op: '=', value: stringifyRefValue(value) };
    this.applyFindOptions(ast, opts);
    return (await this.executor.execute(ast)).entities;
  }

  /** Paginated listing (PHP: populateLocal — but never unbounded). */
  async find(opts?: FindOptions): Promise<Entity[]> {
    const ast = this.baseAst();
    this.applyFindOptions(ast, opts);
    if (ast.limit === undefined) ast.limit = 1000;
    return (await this.executor.execute(ast)).entities;
  }

  private applyFindOptions(ast: SandraQuery, opts?: FindOptions): void {
    if (!opts) return;
    if (opts.limit !== undefined) ast.limit = opts.limit;
    if (opts.offset !== undefined) ast.offset = opts.offset;
    if (opts.order) {
      ast.order = [
        {
          ref: opts.order.ref,
          ...(opts.order.direction ? { direction: opts.order.direction } : {}),
          ...(opts.order.numeric ? { numeric: true } : {}),
        },
      ];
    }
    if (opts.fields || opts.withStorage) {
      ast.select = {};
      if (opts.fields) ast.select.fields = opts.fields;
      if (opts.withStorage) ast.select.storage = true;
    }
  }

  /** Chunked async iteration over the whole factory (PHP: streamEntities). */
  async *stream(opts?: { chunkSize?: number; withStorage?: boolean }): AsyncIterableIterator<Entity> {
    const chunkSize = Math.max(1, opts?.chunkSize ?? 500);
    let offset = 0;
    for (;;) {
      const chunk = await this.find({ limit: chunkSize, offset, withStorage: opts?.withStorage });
      for (const entity of chunk) yield entity;
      if (chunk.length < chunkSize) return;
      offset += chunkSize;
    }
  }

  /** Count active entities in the factory. */
  async count(): Promise<number> {
    return this.executor.count(this.baseAst());
  }

  /** Fluent query builder scoped to this factory. */
  query(): QueryBuilder {
    return new QueryBuilder(this.executor, this.isa, this.file);
  }

  /** Ref shortname → distinct sample values (schema discovery helper). */
  async describe(sampleSize = 50): Promise<{ isa: string; file: string; count: number; fields: string[] }> {
    const sample = await this.find({ limit: sampleSize });
    const fields = new Set<string>();
    for (const entity of sample) {
      for (const key of Object.keys(entity.refs())) fields.add(key);
    }
    return { isa: this.isa, file: this.file, count: await this.count(), fields: [...fields].sort() };
  }

  /** Convenience: require an entity by id, throwing when absent. */
  async require(entityId: number): Promise<Entity> {
    const entity = await this.get(entityId);
    if (!entity) throw new NotFoundError(`Entity ${entityId} not found in factory ${this.isa}`);
    return entity;
  }
}
