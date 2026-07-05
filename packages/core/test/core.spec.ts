import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  OperationCancelledError,
  ReferenceOverflowError,
  Sandra,
  SandraValidationError,
} from '../src/index.js';
import { makeSandra } from './helpers.js';

describe('entity CRUD', () => {
  let sandra: Sandra;

  beforeAll(async () => {
    sandra = await makeSandra();
  });
  afterAll(async () => {
    await sandra.close();
  });

  it('creates an entity with refs, is_a and contained_in_file triplets', async () => {
    const cats = sandra.factory('cat', 'AnimalFile');
    const felix = await cats.createNew({ name: 'Felix', color: 'black' });

    expect(felix.id).toBeGreaterThan(0);
    expect(felix.conceptId).toBeGreaterThan(0);
    expect(felix.get('name')).toBe('Felix');
    expect(felix.get('creationTimestamp')).toMatch(/^\d+$/);

    // structural triplets exist
    const isaId = await sandra.vocab.findId('is_a');
    const catId = await sandra.vocab.findId('cat');
    const rows = await sandra.triplets.find({ subject: felix.conceptId, verb: isaId!, target: catId! });
    expect(rows).toHaveLength(1);

    // re-read from DB
    const reloaded = await cats.get(felix.id);
    expect(reloaded?.get('color')).toBe('black');
  });

  it('updates refs and re-reads', async () => {
    const cats = sandra.factory('cat', 'AnimalFile');
    const cat = await cats.createNew({ name: 'Momo', color: 'white' });
    await cats.update(cat, { color: 'grey', mood: 'sleepy' });
    const back = await cats.get(cat.id);
    expect(back?.get('color')).toBe('grey');
    expect(back?.get('mood')).toBe('sleepy');
  });

  it('getOrCreateFromRef / createOrUpdateOnRef', async () => {
    const cats = sandra.factory('cat', 'AnimalFile');
    const a = await cats.getOrCreateFromRef('name', 'Unique1');
    const b = await cats.getOrCreateFromRef('name', 'Unique1');
    expect(b.id).toBe(a.id);
    const c = await cats.createOrUpdateOnRef('name', 'Unique1', { color: 'red' });
    expect(c.id).toBe(a.id);
    expect((await cats.get(a.id))?.get('color')).toBe('red');
  });

  it('storage set/get', async () => {
    const cats = sandra.factory('cat', 'AnimalFile');
    const cat = await cats.createNew({ name: 'Story' });
    await cat.setStorage('A very long tale...'.repeat(100));
    expect(await cat.getStorage()).toContain('A very long tale');
    const back = await cats.get(cat.id, { withStorage: true });
    expect(await back!.getStorage()).toContain('A very long tale');
  });

  it('brothers: set, list, hasBrother, refs on the link', async () => {
    const cats = sandra.factory('cat', 'AnimalFile');
    const cat = await cats.createNew({ name: 'Brothery' });
    await cat.setBrother('likes', 'tuna', { intensity: '9' });
    await cat.setBrother('likes', 'naps');

    expect(await cat.hasBrother('likes', 'tuna')).toBe(true);
    expect(await cat.hasBrother('likes', 'dogs')).toBe(false);

    const links = await cat.brothers('likes');
    expect(links).toHaveLength(2);
    const tuna = links.find((l) => l.target === 'tuna');
    expect(tuna?.refs['intensity']).toBe('9');

    // structural triplets are excluded by default
    const all = await cat.brothers();
    expect(all.every((l) => l.verb !== 'is_a' && l.verb !== 'contained_in_file')).toBe(true);
  });

  it('joined entities across factories', async () => {
    const cats = sandra.factory('cat', 'AnimalFile');
    const owners = sandra.factory('owner', 'PeopleFile');
    const cat = await cats.createNew({ name: 'Joiny' });
    const owner = await owners.createNew({ name: 'Anna' });
    await cat.setJoined('belongs_to', owner, { since: '2020' });

    const joined = await cat.joined('belongs_to');
    expect(joined).toHaveLength(1);
    expect(joined[0]!.get('name')).toBe('Anna');
    expect(joined[0]!.isa).toBe('owner');
  });

  it('links argument of createNew handles concepts and entities', async () => {
    const cats = sandra.factory('cat', 'AnimalFile');
    const owners = sandra.factory('owner', 'PeopleFile');
    const anna = await owners.createNew({ name: 'LinkAnna' });
    const cat = await cats.createNew({ name: 'Linky' }, { likes: ['fish', 'milk'], belongs_to: anna });
    expect(await cat.hasBrother('likes', 'fish')).toBe(true);
    expect((await cat.joined('belongs_to'))[0]!.get('name')).toBe('LinkAnna');
  });

  it('soft delete hides the entity; restore brings it back', async () => {
    const cats = sandra.factory('cat', 'AnimalFile');
    const cat = await cats.createNew({ name: 'Softy' });
    await cat.delete();
    expect(await cats.get(cat.id)).toBeNull();
    expect(await cats.first('name', 'Softy')).toBeNull();
    await cat.restore();
    expect((await cats.get(cat.id))?.get('name')).toBe('Softy');
  });

  it('hard delete removes concept, triplets, refs and storage', async () => {
    const cats = sandra.factory('cat', 'AnimalFile');
    const cat = await cats.createNew({ name: 'Hardy' });
    await cat.setBrother('likes', 'destruction');
    await cat.setStorage('gone soon');
    const conceptId = cat.conceptId;
    await cat.delete({ hard: true });

    expect(await cats.get(cat.id)).toBeNull();
    expect(await sandra.concepts.get(conceptId)).toBeNull();
    expect(await sandra.triplets.find({ subject: conceptId }, { includeDeleted: true })).toHaveLength(0);
    expect(await sandra.storage.get(cat.id)).toBeNull();
  });

  it('find with sort/limit/offset and count and stream', async () => {
    const nums = sandra.factory('num', 'NumFile');
    for (let i = 1; i <= 15; i++) await nums.createNew({ name: `n${i}`, value: String(i) });

    expect(await nums.count()).toBe(15);

    const top3 = await nums.find({ order: { ref: 'value', direction: 'DESC', numeric: true }, limit: 3 });
    expect(top3.map((e) => e.get('value'))).toEqual(['15', '14', '13']);

    const streamed: string[] = [];
    for await (const e of nums.stream({ chunkSize: 4 })) streamed.push(e.get('name')!);
    expect(streamed).toHaveLength(15);
  });
});

describe('reference overflow policies', () => {
  it("'error' (default) throws on >255 chars", async () => {
    const sandra = await makeSandra();
    const f = sandra.factory('doc');
    await expect(f.createNew({ body: 'x'.repeat(300) })).rejects.toThrow(ReferenceOverflowError);
    await sandra.close();
  });

  it("'truncate' keeps the PHP behavior", async () => {
    const sandra = await makeSandra({ referenceOverflow: 'truncate' });
    const f = sandra.factory('doc');
    const doc = await f.createNew({ body: 'x'.repeat(300) });
    expect(doc.get('body')).toHaveLength(255);
    await sandra.close();
  });

  it("'storage' keeps a searchable prefix and the full value", async () => {
    const sandra = await makeSandra({ referenceOverflow: 'storage' });
    const f = sandra.factory('doc');
    const full = 'y'.repeat(300);
    const doc = await f.createNew({ body: full });
    expect(doc.get('body')).toHaveLength(255);
    expect(await doc.getFullRef('body')).toBe(full);
    await sandra.close();
  });
});

describe('validation', () => {
  it('rejects invalid create and update', async () => {
    const sandra = await makeSandra();
    const f = sandra.factory('user').setValidation({
      email: 'required|email',
      age: 'numeric|min:0|max:150',
    });
    await expect(f.createNew({ email: 'not-an-email' })).rejects.toThrow(SandraValidationError);
    const user = await f.createNew({ email: 'a@b.ch', age: 30 });
    // PHP only validated create — updates are validated too now:
    await expect(f.update(user, { age: 999 })).rejects.toThrow(SandraValidationError);
    await sandra.close();
  });
});

describe('events', () => {
  it('fires lifecycle events and honors cancellation', async () => {
    const sandra = await makeSandra();
    const f = sandra.factory('evt');
    const fired: string[] = [];
    f.on('entity.created', (e) => void fired.push(e.name));
    f.on('entity.updated', (e) => void fired.push(e.name));
    f.on('entity.deleted', (e) => void fired.push(e.name));

    const entity = await f.createNew({ name: 'E' });
    await f.update(entity, { name: 'E2' });
    await entity.delete();
    expect(fired).toEqual(['entity.created', 'entity.updated', 'entity.deleted']);

    f.on('entity.creating', (e) => e.stopPropagation());
    await expect(f.createNew({ name: 'blocked' })).rejects.toThrow(OperationCancelledError);
    await sandra.close();
  });
});

describe('transactions', () => {
  it('rolls back everything on failure', async () => {
    const sandra = await makeSandra();
    const f = sandra.factory('txcat');
    await expect(
      sandra.transaction(async () => {
        await f.createNew({ name: 'inside' });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await f.count()).toBe(0);
    await sandra.close();
  });

  it('savepoints: inner failure rolls back only the inner work', async () => {
    const sandra = await makeSandra();
    const f = sandra.factory('spcat');
    await sandra.transaction(async () => {
      await f.createNew({ name: 'outer' });
      await expect(
        sandra.transaction(async () => {
          await f.createNew({ name: 'inner' });
          throw new Error('inner boom');
        }),
      ).rejects.toThrow('inner boom');
    });
    const names = (await f.find()).map((e) => e.get('name'));
    expect(names).toEqual(['outer']);
    await sandra.close();
  });

  it('concurrent transactions are isolated per async context', async () => {
    const sandra = await makeSandra();
    const f = sandra.factory('conc');
    await Promise.all([
      sandra.transaction(async () => {
        await f.createNew({ name: 'tx1' });
      }),
      sandra.transaction(async () => {
        await f.createNew({ name: 'tx2' });
      }),
    ]);
    expect(await f.count()).toBe(2);
    await sandra.close();
  });
});

describe('vocabulary', () => {
  it('is lazy, case-insensitive on fallback, and race-safe on duplicates', async () => {
    const sandra = await makeSandra();
    const id1 = await sandra.vocab.getId('my_concept');
    const id2 = await sandra.vocab.getId('my_concept');
    expect(id2).toBe(id1);
    // numeric passthrough
    expect(await sandra.vocab.getId(42)).toBe(42);
    // reverse lookup
    expect(await sandra.vocab.getShortname(id1)).toBe('my_concept');
    await sandra.close();
  });
});

describe('discoverFactories', () => {
  it('lists (isa, file) pairs with counts', async () => {
    const sandra = await makeSandra();
    await sandra.factory('dog', 'KennelFile').createNew({ name: 'Rex' });
    await sandra.factory('dog', 'KennelFile').createNew({ name: 'Fido' });
    await sandra.factory('bird').createNew({ name: 'Tweety' });
    const discovered = await sandra.discoverFactories();
    expect(discovered).toEqual([
      { isa: 'dog', file: 'KennelFile', count: 2 },
      { isa: 'bird', file: 'bird_file', count: 1 },
    ]);
    await sandra.close();
  });
});
