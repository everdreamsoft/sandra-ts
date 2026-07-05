import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportCsv, importCsv, type Sandra } from '../src/index.js';
import { makeSandra } from './helpers.js';

describe('graph traversal', () => {
  let sandra: Sandra;
  let aliceId: number;
  let daveId: number;

  beforeAll(async () => {
    sandra = await makeSandra();
    const people = sandra.factory('gperson');
    const alice = await people.createNew({ name: 'Alice' });
    const bob = await people.createNew({ name: 'Bob' });
    const carol = await people.createNew({ name: 'Carol' });
    const dave = await people.createNew({ name: 'Dave' });
    await alice.setJoined('knows', bob);
    await bob.setJoined('knows', carol);
    await carol.setJoined('knows', dave);
    await carol.setJoined('knows', alice); // cycle
    aliceId = alice.conceptId;
    daveId = dave.conceptId;
  });
  afterAll(async () => {
    await sandra.close();
  });

  it('bfs reaches all descendants and detects the cycle', async () => {
    const result = await sandra.graph.traverse(aliceId, { verb: 'knows', maxDepth: 10 });
    expect(result.visitedCount).toBe(4);
    expect(result.hasCycle).toBe(true);
    expect(result.maxDepthReached).toBe(3);
  });

  it('ancestors walks backward', async () => {
    const result = await sandra.graph.ancestors(daveId, 'knows');
    expect(result.visitedCount).toBe(4);
  });

  it('findPaths / shortestPath', async () => {
    const path = await sandra.graph.shortestPath(aliceId, daveId, { verb: 'knows' });
    expect(path?.length).toBe(3);
    expect(path?.conceptIds[0]).toBe(aliceId);
    expect(path?.conceptIds.at(-1)).toBe(daveId);
  });

  it('dfs option works', async () => {
    const result = await sandra.graph.traverse(aliceId, { verb: 'knows', algorithm: 'dfs' });
    expect(result.visitedCount).toBe(4);
  });
});

describe('LIKE search', () => {
  it('finds entities by ref value substring, scoped by factory', async () => {
    const sandra = await makeSandra();
    await sandra.factory('sdog').createNew({ name: 'Rex the Great' });
    await sandra.factory('sdog').createNew({ name: 'Bella' });
    await sandra.factory('scat').createNew({ name: 'Great Whiskers' });

    const all = await sandra.search.entities('great');
    expect(all).toHaveLength(2);

    const dogsOnly = await sandra.search.entities('great', { isa: 'sdog' });
    expect(dogsOnly).toHaveLength(1);
    expect(dogsOnly[0]!.matchedValue).toBe('Rex the Great');
    await sandra.close();
  });
});

describe('CSV import/export', () => {
  it('round-trips a factory', async () => {
    const sandra = await makeSandra();
    const f = sandra.factory('csvcat');
    await f.createNew({ name: 'A', color: 'black' });
    await f.createNew({ name: 'B, with "comma"', color: 'white' });

    const csv = await exportCsv(f, { fields: ['name', 'color'] });
    expect(csv.split('\n')).toHaveLength(3);

    const g = sandra.factory('csvcat2');
    const result = await importCsv(g, csv);
    expect(result.created).toBe(2);
    const back = await g.find({ order: { ref: 'color' } });
    expect(back.map((e) => e.get('name'))).toEqual(['A', 'B, with "comma"']);

    // upsert on uniqueRef
    const again = await importCsv(g, csv, { uniqueRef: 'name' });
    expect(again.updated).toBe(2);
    expect(await g.count()).toBe(2);
    await sandra.close();
  });
});
