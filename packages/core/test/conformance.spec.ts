/**
 * Cross-library conformance runner — the JS side of the "unified" guarantee.
 * Seeds conformance/fixtures/seed.json, runs every query in queries.json
 * (both the AST form and the SandraQL text form) and compares ref-value rows.
 * The PHP repo runs the same fixtures in SandraQlConformanceTest.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { Entity, Sandra } from '../src/index.js';
import { dialectTargets } from './helpers.js';
import seed from '../../../conformance/fixtures/seed.json';
import queries from '../../../conformance/fixtures/queries.json';

interface SeedEntity {
  key: string;
  factory: string;
  refs: Record<string, string>;
  storage?: string;
  brothers?: Array<{ verb: string; target: string }>;
  deleted?: boolean;
}

interface ConformanceQuery {
  name: string;
  requires?: string[];
  sandraql: string;
  ast: unknown;
  expect: { order: 'strict' | 'set'; rows: Array<Record<string, string>>; exactFields?: boolean };
}

async function seedDatagraph(sandra: Sandra): Promise<void> {
  const byKey = new Map<string, Entity>();
  const fileByFactory = new Map<string, string>(
    (seed.factories as Array<{ isa: string; file: string }>).map((f) => [f.isa, f.file]),
  );
  for (const spec of seed.entities as SeedEntity[]) {
    const factory = sandra.factory(spec.factory, fileByFactory.get(spec.factory));
    const entity = await factory.createNew(spec.refs);
    if (spec.storage) await entity.setStorage(spec.storage);
    for (const brother of spec.brothers ?? []) {
      await entity.setBrother(brother.verb, brother.target);
    }
    if (spec.deleted) await entity.delete();
    byKey.set(spec.key, entity);
  }
  for (const join of (seed as { joined?: Array<{ from: string; verb: string; to: string; refs?: Record<string, string> }> }).joined ?? []) {
    await byKey.get(join.from)!.setJoined(join.verb, byKey.get(join.to)!, join.refs);
  }
}

function projectRows(entities: Entity[], expected: Array<Record<string, string>>): Array<Record<string, string>> {
  return entities.map((entity) => {
    const row: Record<string, string> = {};
    const keys = new Set(expected.flatMap((r) => Object.keys(r)));
    for (const key of keys) {
      const value = entity.get(key);
      if (value !== undefined) row[key] = value;
    }
    return row;
  });
}

for (const target of dialectTargets()) {
  describe(`conformance [${target.name}]`, () => {
    let sandra: Sandra;
    const ready = (async () => {
      sandra = await target.connect(`conf_${target.name}${Date.now() % 100000}`);
      await seedDatagraph(sandra);
    })();

    afterAll(async () => {
      await sandra?.close();
    });

    for (const q of queries as ConformanceQuery[]) {
      it(`${q.name} (ast)`, async () => {
        await ready;
        const result = await sandra.executeAst(q.ast);
        const rows = projectRows(result.entities, q.expect.rows);
        if (q.expect.order === 'strict') expect(rows).toEqual(q.expect.rows);
        else expect(rows).toEqual(expect.arrayContaining(q.expect.rows)) && expect(rows).toHaveLength(q.expect.rows.length);
      });

      it(`${q.name} (sandraql text)`, async () => {
        await ready;
        const result = await sandra.ql(q.sandraql);
        const rows = projectRows(result.entities, q.expect.rows);
        if (q.expect.order === 'strict') expect(rows).toEqual(q.expect.rows);
        else {
          expect(rows).toHaveLength(q.expect.rows.length);
          expect(rows).toEqual(expect.arrayContaining(q.expect.rows));
        }
      });

      if (q.expect.exactFields) {
        it(`${q.name} (projection strips other fields)`, async () => {
          await ready;
          const result = await sandra.ql(q.sandraql);
          for (const entity of result.entities) {
            const keys = Object.keys(entity.refs());
            const allowed = new Set(q.expect.rows.flatMap((r) => Object.keys(r)));
            expect(keys.every((k) => allowed.has(k))).toBe(true);
          }
        });
      }
    }
  });
}
