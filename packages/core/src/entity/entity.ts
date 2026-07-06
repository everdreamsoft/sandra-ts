/**
 * Entity (PHP: Entity) — a concept row plus two structural triplets:
 *   concept --is_a--> typeConcept, concept --contained_in_file--> fileConcept.
 * `id` is the contained_in_file triplet id; references and storage key on it.
 */
import type { RefValue } from '../stores/reference.js';
import { stringifyRefValue } from '../stores/reference.js';
import type { WriteOpts } from '../stores/concept.js';
import type { Services } from '../services.js';
import { AccessDeniedError, NotFoundError, OperationCancelledError } from '../errors.js';
import { isProtectedVerb } from '../acl/acl.js';

/** Verb used to anchor overflowed reference values in Datastorage. */
export const REF_OVERFLOW_VERB = 'ref_overflow';

export interface EntityData {
  id: number;
  conceptId: number;
  isa: string;
  file: string;
  refs: Record<string, string>;
  storage?: string;
}

export interface BrotherLink {
  tripletId: number;
  verbId: number;
  verb: string | null;
  targetId: number;
  target: string | null;
  refs: Record<string, string>;
}

export class Entity {
  readonly id: number;
  readonly conceptId: number;
  readonly isa: string;
  readonly file: string;
  private refMap: Record<string, string>;
  private storageValue: string | undefined;

  constructor(
    private readonly services: Services,
    data: EntityData,
  ) {
    this.id = data.id;
    this.conceptId = data.conceptId;
    this.isa = data.isa;
    this.file = data.file;
    this.refMap = { ...data.refs };
    this.storageValue = data.storage;
  }

  /** ACL write guard on this entity's file. */
  private async assertWrite(): Promise<void> {
    const access = this.services.ctx().access;
    if (!access) return;
    const fileId = await this.services.ctx().vocab.findId(this.file);
    if (fileId === null ? !access.isAdmin : !access.canWrite(fileId)) {
      throw new AccessDeniedError('write', this.file);
    }
  }

  /** ACL: has_role / sandra_allow_* triplets are admin-only. */
  private async assertVerbAllowed(verb: string | number): Promise<void> {
    const access = this.services.ctx().access;
    if (!access || access.isAdmin) return;
    if (await isProtectedVerb(this.services.ctx, verb)) {
      throw new AccessDeniedError('admin', `verb "${String(verb)}"`);
    }
  }

  /** Value of a reference field (from the hydrated snapshot). */
  get(ref: string): string | undefined {
    return this.refMap[ref];
  }

  /** All hydrated references. */
  refs(): Readonly<Record<string, string>> {
    return this.refMap;
  }

  /** Create or update one reference (PHP: createOrUpdateRef). */
  async setRef(ref: string, value: RefValue, opts?: WriteOpts): Promise<void> {
    await this.assertWrite();
    const { ctx, references } = this.services;
    const vocab = ctx().vocab;
    const raw = stringifyRefValue(value);
    const { value: toWrite, overflowed } = references.applyOverflowPolicy(ref, raw);
    await ctx().runner.ensure(async () => {
      const refConceptId = await vocab.getId(ref, { tx: ctx().runner.current() });
      await references.set(refConceptId, this.id, toWrite, { tx: ctx().runner.current() });
      if (overflowed && ctx().referenceOverflow === 'storage') {
        await this.writeOverflow(refConceptId, raw);
      }
    }, opts?.tx);
    this.refMap[ref] = toWrite;
  }

  /**
   * With referenceOverflow 'storage', the full value of an overflowed ref
   * lives in Datastorage keyed by a dedicated triplet
   * (entityConcept --ref_overflow--> refConcept).
   */
  private async writeOverflow(refConceptId: number, fullValue: string): Promise<void> {
    const { ctx, triplets, storage } = this.services;
    const tx = ctx().runner.current();
    const verbId = await ctx().vocab.getId(REF_OVERFLOW_VERB, { tx });
    const tripletId = await triplets.create(this.conceptId, verbId, refConceptId, { tx });
    await storage.set(tripletId, fullValue, { tx });
  }

  /** Full value of a ref, resolving an overflow storage row when present. */
  async getFullRef(ref: string): Promise<string | undefined> {
    const value = this.refMap[ref];
    if (value === undefined || value.length < 255) return value;
    const { ctx, triplets, storage } = this.services;
    const vocab = ctx().vocab;
    const verbId = await vocab.findId(REF_OVERFLOW_VERB);
    if (verbId === null) return value;
    const refConceptId = await vocab.findId(ref);
    if (refConceptId === null) return value;
    const rows = await triplets.find({ subject: this.conceptId, verb: verbId, target: refConceptId });
    const overflow = rows[0] ? await storage.get(rows[0].id) : null;
    return overflow ?? value;
  }

  /** Delete one reference row. */
  async deleteRef(ref: string, opts?: WriteOpts): Promise<void> {
    await this.assertWrite();
    const { ctx, references } = this.services;
    const refConceptId = await ctx().vocab.findId(ref);
    if (refConceptId === null) return;
    await references.delete(refConceptId, this.id, opts);
    delete this.refMap[ref];
  }

  async getStorage(): Promise<string | null> {
    if (this.storageValue !== undefined) return this.storageValue;
    const value = await this.services.storage.get(this.id);
    this.storageValue = value ?? undefined;
    return value;
  }

  async setStorage(value: string, opts?: WriteOpts): Promise<void> {
    await this.assertWrite();
    await this.services.storage.set(this.id, value, opts);
    this.storageValue = value;
  }

  /**
   * Link this entity to a concept via a verb (PHP: setBrotherEntity).
   * Optional refs attach to the created triplet. Returns the triplet id.
   */
  async setBrother(
    verb: string | number,
    target: string | number,
    refs?: Record<string, RefValue>,
    opts?: WriteOpts & { updateOnExistingVerb?: boolean },
  ): Promise<number> {
    await this.assertWrite();
    await this.assertVerbAllowed(verb);
    const { ctx, triplets, references, events } = this.services;
    return ctx().runner.ensure(async () => {
      const tx = ctx().runner.current();
      const verbId = await ctx().vocab.getId(verb, { tx });
      const targetId = await ctx().vocab.getId(target, { tx });
      const tripletId = opts?.updateOnExistingVerb
        ? await triplets.setTarget(this.conceptId, verbId, targetId, { tx })
        : await triplets.create(this.conceptId, verbId, targetId, { tx });
      if (refs) {
        for (const [name, value] of Object.entries(refs)) {
          const refConceptId = await ctx().vocab.getId(name, { tx });
          const { value: toWrite } = references.applyOverflowPolicy(name, stringifyRefValue(value));
          await references.set(refConceptId, tripletId, toWrite, { tx });
        }
      }
      await events.dispatch('brother.linked', this, { verb, target, tripletId });
      return tripletId;
    }, opts?.tx);
  }

  /**
   * Outgoing (brother) triplets, with verb/target shortnames and triplet refs.
   * Structural triplets (is_a, contained_in_file) are excluded unless asked for.
   */
  async brothers(
    verb?: string | number,
    opts?: { includeStructural?: boolean },
  ): Promise<BrotherLink[]> {
    const { ctx, triplets, references } = this.services;
    const vocab = ctx().vocab;
    const filter: { subject: number; verb?: number } = { subject: this.conceptId };
    if (verb !== undefined) filter.verb = await vocab.getId(verb, {});
    let rows = await triplets.find(filter);

    // ACL: hide links whose target is an entity in a non-readable file
    const access = ctx().access;
    if (access && rows.length > 0) {
      const { filterVisibleConceptIds } = await import('../acl/acl.js');
      const visible = await filterVisibleConceptIds(ctx, access, rows.map((r) => r.target));
      rows = rows.filter((r) => visible.has(r.target));
    }

    if (verb === undefined && !opts?.includeStructural) {
      const structural = new Set<number>();
      const isaId = await vocab.findId('is_a');
      const cifId = await vocab.findId('contained_in_file');
      if (isaId !== null) structural.add(isaId);
      if (cifId !== null) structural.add(cifId);
      rows = rows.filter((r) => !structural.has(r.verb));
    }

    const refRows = await references.forTriplets(rows.map((r) => r.id));
    const conceptIds = [
      ...new Set([...rows.flatMap((r) => [r.verb, r.target]), ...refRows.map((r) => r.idConcept)]),
    ];
    const names = await vocab.getShortnames(conceptIds);

    const refsByTriplet = new Map<number, Record<string, string>>();
    for (const row of refRows) {
      const name = names.get(row.idConcept);
      if (!name) continue;
      let map = refsByTriplet.get(row.linkReferenced);
      if (!map) {
        map = {};
        refsByTriplet.set(row.linkReferenced, map);
      }
      map[name] = row.value;
    }

    return rows.map((r) => ({
      tripletId: r.id,
      verbId: r.verb,
      verb: names.get(r.verb) ?? null,
      targetId: r.target,
      target: names.get(r.target) ?? null,
      refs: refsByTriplet.get(r.id) ?? {},
    }));
  }

  /** True when this entity has an active (verb, target) triplet. */
  async hasBrother(verb: string | number, target?: string | number): Promise<boolean> {
    const { ctx, triplets } = this.services;
    const vocab = ctx().vocab;
    const filter: { subject: number; verb?: number; target?: number } = { subject: this.conceptId };
    filter.verb = await vocab.getId(verb, {});
    if (target !== undefined) filter.target = await vocab.getId(target, {});
    const rows = await triplets.find(filter, { limit: 1 });
    return rows.length > 0;
  }

  /** Link to another entity (PHP: setJoinedEntity). Returns the triplet id. */
  async setJoined(
    verb: string | number,
    target: Entity,
    refs?: Record<string, RefValue>,
    opts?: WriteOpts,
  ): Promise<number> {
    await this.assertWrite();
    await this.assertVerbAllowed(verb);
    const { ctx, triplets, references, events } = this.services;
    return ctx().runner.ensure(async () => {
      const tx = ctx().runner.current();
      const verbId = await ctx().vocab.getId(verb, { tx });
      const tripletId = await triplets.create(this.conceptId, verbId, target.conceptId, { tx });
      if (refs) {
        for (const [name, value] of Object.entries(refs)) {
          const refConceptId = await ctx().vocab.getId(name, { tx });
          const { value: toWrite } = references.applyOverflowPolicy(name, stringifyRefValue(value));
          await references.set(refConceptId, tripletId, toWrite, { tx });
        }
      }
      await events.dispatch('brother.linked', this, { verb, target: target.conceptId, tripletId });
      return tripletId;
    }, opts?.tx);
  }

  /**
   * Entities linked from this one via verb (PHP: getJoinedEntities).
   * Targets are resolved through their own is_a / contained_in_file triplets,
   * so no factory pre-registration is needed.
   */
  async joined(verb: string | number): Promise<Entity[]> {
    const { ctx, triplets, references } = this.services;
    const vocab = ctx().vocab;
    const verbId = await vocab.getId(verb, {});
    const links = await triplets.find({ subject: this.conceptId, verb: verbId });
    const out: Entity[] = [];
    const cifId = await vocab.findId('contained_in_file');
    const isaId = await vocab.findId('is_a');
    if (cifId === null) return out;

    const access = ctx().access;
    for (const link of links) {
      const containment = await triplets.find({ subject: link.target, verb: cifId });
      const cRow = containment[0];
      if (!cRow) continue; // target is a plain concept, not an entity
      if (access && !access.canRead(cRow.target)) continue; // ACL: joined entity in a hidden file
      const isaRows = isaId !== null ? await triplets.find({ subject: link.target, verb: isaId }) : [];
      const isaName = isaRows[0] ? ((await vocab.getShortname(isaRows[0].target)) ?? 'unknown') : 'unknown';
      const fileName = (await vocab.getShortname(cRow.target)) ?? 'unknown';

      const refRows = await references.forTriplets([cRow.id]);
      const names = await vocab.getShortnames([...new Set(refRows.map((r) => r.idConcept))]);
      const refMap: Record<string, string> = {};
      for (const r of refRows) {
        const name = names.get(r.idConcept);
        if (name) refMap[name] = r.value;
      }
      out.push(
        new Entity(this.services, {
          id: cRow.id,
          conceptId: link.target,
          isa: isaName,
          file: fileName,
          refs: refMap,
        }),
      );
    }
    return out;
  }

  /** Soft-delete a brother triplet by verb+target. */
  async unsetBrother(verb: string | number, target: string | number, opts?: WriteOpts): Promise<void> {
    await this.assertWrite();
    await this.assertVerbAllowed(verb);
    const { ctx, triplets } = this.services;
    const vocab = ctx().vocab;
    const verbId = await vocab.getId(verb, {});
    const targetId = await vocab.getId(target, {});
    const rows = await triplets.find({ subject: this.conceptId, verb: verbId, target: targetId });
    for (const row of rows) await triplets.softDelete(row.id, opts);
  }

  /**
   * Delete this entity.
   * - soft (default): flags the containment triplet as deleted (PHP behavior)
   * - hard: removes references + storage + all triplets touching the concept
   *   + the concept row itself (PHP left this unimplemented)
   */
  async delete(opts?: WriteOpts & { hard?: boolean }): Promise<void> {
    await this.assertWrite();
    const { ctx, triplets, references, storage, concepts, events } = this.services;

    const deleting = await events.dispatch('entity.deleting', this, { hard: opts?.hard ?? false });
    if (deleting.isPropagationStopped()) {
      throw new OperationCancelledError('Entity deletion cancelled by event listener');
    }

    await ctx().runner.ensure(async () => {
      const tx = ctx().runner.current();
      if (!opts?.hard) {
        await triplets.softDelete(this.id, { tx });
        return;
      }
      // collect every triplet where this concept is subject or target
      const asSubject = await triplets.find({ subject: this.conceptId }, { includeDeleted: true });
      const asTarget = await triplets.find({ target: this.conceptId }, { includeDeleted: true });
      const tripletIds = [...new Set([...asSubject, ...asTarget].map((t) => t.id))];
      await references.deleteForTriplets(tripletIds, { tx });
      await storage.delete(tripletIds, { tx });
      await triplets.hardDelete(tripletIds, { tx });
      await concepts.delete(this.conceptId, { tx });
    }, opts?.tx);

    await events.dispatch('entity.deleted', this, { hard: opts?.hard ?? false });
  }

  /** Restore a soft-deleted entity. */
  async restore(opts?: WriteOpts): Promise<void> {
    await this.assertWrite();
    await this.services.triplets.restore(this.id, opts);
  }

  /** Refresh the hydrated ref snapshot from the database. */
  async reload(): Promise<this> {
    const refRows = await this.services.references.forTriplets([this.id]);
    if (refRows.length === 0) {
      const exists = await this.services.triplets.getById(this.id);
      if (!exists) throw new NotFoundError(`Entity ${this.id} no longer exists`);
    }
    const names = await this.services.ctx().vocab.getShortnames([...new Set(refRows.map((r) => r.idConcept))]);
    const map: Record<string, string> = {};
    for (const r of refRows) {
      const name = names.get(r.idConcept);
      if (name) map[name] = r.value;
    }
    this.refMap = map;
    this.storageValue = undefined;
    return this;
  }

  /** Plain-object snapshot (id, conceptId, refs, storage when loaded). */
  toJSON(): { id: number; conceptId: number; isa: string; refs: Record<string, string>; storage?: string } {
    return {
      id: this.id,
      conceptId: this.conceptId,
      isa: this.isa,
      refs: { ...this.refMap },
      ...(this.storageValue !== undefined ? { storage: this.storageValue } : {}),
    };
  }
}
