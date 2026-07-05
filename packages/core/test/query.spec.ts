import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Sandra } from '../src/index.js';
import { makeSandra } from './helpers.js';

describe('query engine (builder / ql / ast parity)', () => {
  let sandra: Sandra;

  beforeAll(async () => {
    sandra = await makeSandra();
    const people = sandra.factory('person');
    const alice = await people.createNew({ name: 'Alice', age: '30', city: 'Geneva' });
    await alice.setBrother('likes', 'coffee');
    const bob = await people.createNew({ name: 'Bob', age: '9', city: 'Lausanne' });
    await bob.setBrother('likes', 'tea');
    const carol = await people.createNew({ name: 'Carol', age: '41', city: 'Geneva' });
    await carol.setBrother('likes', 'coffee');
    await carol.setBrother('status', 'banned');
  });
  afterAll(async () => {
    await sandra.close();
  });

  it('builder, ql text and raw AST return identical results', async () => {
    const viaBuilder = await sandra
      .query('person')
      .whereRef('city', '=', 'Geneva')
      .whereHasBrother('likes', 'coffee')
      .whereNotHasBrother('status', 'banned')
      .orderBy('name')
      .get();

    const viaQl = await sandra.ql(
      'MATCH person WHERE city = "Geneva" AND HAS likes -> coffee AND NOT HAS status -> banned ORDER BY name',
    );

    const viaAst = await sandra.executeAst({
      sandraql: '1.0',
      type: 'query',
      match: { isa: 'person' },
      where: {
        and: [
          { ref: 'city', op: '=', value: 'Geneva' },
          { has: { verb: 'likes', target: 'coffee' } },
          { not: { has: { verb: 'status', target: 'banned' } } },
        ],
      },
      order: [{ ref: 'name' }],
    });

    const names = (r: typeof viaBuilder) => r.entities.map((e) => e.get('name'));
    expect(names(viaBuilder)).toEqual(['Alice']);
    expect(names(viaQl)).toEqual(['Alice']);
    expect(names(viaAst)).toEqual(['Alice']);
  });

  it('OR trees use the EXISTS path and work', async () => {
    const result = await sandra.ql('MATCH person WHERE city = "Lausanne" OR age > 40 ORDER BY name');
    expect(result.entities.map((e) => e.get('name'))).toEqual(['Bob', 'Carol']);
  });

  it('numeric ordering casts the varchar column', async () => {
    const result = await sandra.ql('MATCH person ORDER BY age ASC NUMERIC');
    expect(result.entities.map((e) => e.get('age'))).toEqual(['9', '30', '41']);
  });

  it('count ignores pagination', async () => {
    const builder = sandra.query('person').whereRef('city', '=', 'Geneva').limit(1);
    expect((await builder.get()).length).toBe(1);
    expect(await builder.count()).toBe(2);
  });

  it('first() and stream()', async () => {
    const first = await sandra.query('person').orderBy('name').first();
    expect(first?.get('name')).toBe('Alice');
    const streamed: string[] = [];
    for await (const e of sandra.query('person').orderBy('name').stream(2)) streamed.push(e.get('name')!);
    expect(streamed).toEqual(['Alice', 'Bob', 'Carol']);
  });

  it('explain returns the compiled SQL', async () => {
    const { sql, ast } = await sandra.explain('MATCH person WHERE age > 10 LIMIT 5');
    expect(sql).toContain('INNER JOIN');
    expect(sql).toContain('LIMIT 5');
    expect(ast.match.isa).toBe('person');
  });

  it('verb-only HAS deduplicates entities with multiple matches', async () => {
    const result = await sandra.ql('MATCH person WHERE HAS likes ORDER BY name');
    expect(result.entities.map((e) => e.get('name'))).toEqual(['Alice', 'Bob', 'Carol']);
  });
});
