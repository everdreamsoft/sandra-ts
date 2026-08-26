/**
 * ACL conformance runner (JS side) — conformance/fixtures/acl.json layered
 * over seed.json. The PHP repo runs the same fixtures in SandraQlAclConformanceTest.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from '@everdreamsoft/sandraql';
import type { Entity, Sandra, SandraSession } from '../src/index.js';
import { makeSandra } from './helpers.js';
import seed from '../../../conformance/fixtures/seed.json';
import acl from '../../../conformance/fixtures/acl.json';

interface AclFixture {
  principals: Array<{ key: string; factory: string; file: string; refs: Record<string, string> }>;
  roles: Array<{ principal: string; role: string }>;
  grants: Array<{ subject: string; file: string; write?: boolean }>;
  facets?: Array<{ entity: string; isa: string; file: string; refs: Record<string, string> }>;
  scenarios: Array<{
    name: string;
    actor: string;
    sandraql: string;
    expect: { order: 'strict' | 'set'; rows: Array<Record<string, string>> };
  }>;
}

const fixture = acl as unknown as AclFixture;

describe('ACL conformance (shared fixtures)', () => {
  let sandra: Sandra;
  const sessions = new Map<string, SandraSession>();

  beforeAll(async () => {
    sandra = await makeSandra();

    // seed the base dataset (same as conformance.spec.ts)
    const byKey = new Map<string, Entity>();
    const fileByFactory = new Map(
      (seed.factories as Array<{ isa: string; file: string }>).map((f) => [f.isa, f.file]),
    );
    for (const spec of seed.entities as Array<{
      key: string;
      factory: string;
      refs: Record<string, string>;
      storage?: string;
      brothers?: Array<{ verb: string; target: string }>;
      deleted?: boolean;
    }>) {
      const factory = sandra.factory(spec.factory, fileByFactory.get(spec.factory));
      const entity = await factory.createNew(spec.refs);
      if (spec.storage) await entity.setStorage(spec.storage);
      for (const b of spec.brothers ?? []) await entity.setBrother(b.verb, b.target);
      if (spec.deleted) await entity.delete();
      byKey.set(spec.key, entity);
    }

    // Facets: file an ALREADY SEEDED concept under a second file, with its own
    // refs. Refs hang on the contained_in_file triplet, so each file carries a
    // disjoint set for the same concept.
    for (const facet of fixture.facets ?? []) {
      const target = byKey.get(facet.entity)!;
      await sandra.factory(facet.isa, facet.file).attachFacet(target.conceptId, facet.refs);
    }

    // principals, roles, grants
    const principalIds = new Map<string, number>();
    for (const p of fixture.principals) {
      const entity = await sandra.factory(p.factory, p.file).createNew(p.refs);
      principalIds.set(p.key, entity.conceptId);
    }
    for (const r of fixture.roles) {
      await sandra.grantRole(principalIds.get(r.principal)!, r.role);
    }
    for (const g of fixture.grants) {
      const subject = principalIds.get(g.subject) ?? g.subject;
      await sandra.grant(subject, g.file, { write: g.write });
    }
    for (const [key, id] of principalIds) {
      sessions.set(key, await sandra.as(id));
    }
  });
  afterAll(async () => {
    await sandra.close();
  });

  for (const scenario of fixture.scenarios) {
    it(scenario.name, async () => {
      const session = sessions.get(scenario.actor)!;
      const result = await session.executeAst(parse(scenario.sandraql));
      const keys = new Set(scenario.expect.rows.flatMap((r) => Object.keys(r)));
      const rows = result.entities.map((e) => {
        const row: Record<string, string> = {};
        for (const k of keys) {
          const v = e.get(k);
          if (v !== undefined) row[k] = v;
        }
        return row;
      });
      if (scenario.expect.order === 'strict') {
        expect(rows).toEqual(scenario.expect.rows);
      } else {
        expect(rows).toHaveLength(scenario.expect.rows.length);
        expect(rows).toEqual(expect.arrayContaining(scenario.expect.rows));
      }
    });
  }
});
