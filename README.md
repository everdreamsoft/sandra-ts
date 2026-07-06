# Sandra JS — Ontologic Datagraph for Node.js

TypeScript monorepo for **Sandra**, the semantic graph database (concepts, triplets, entities, factories). Wire-compatible with the [PHP library](https://github.com/everdreamsoft/sandra): both read and write the same `{env}_Sandra*` tables, and both execute the same **SandraQL** unified query language.

| Package | What it is |
| --- | --- |
| [`@everdreamsoft/sandra`](packages/core) | The core library — CRUD, factories, graph traversal, query engine over **MySQL, SQLite or Postgres** |
| [`@everdreamsoft/sandraql`](packages/sandraql) | SandraQL parser, canonical JSON AST, validator, printer — zero dependencies |
| [`@everdreamsoft/sandra-ui`](packages/ui) | Optional web UI: graph explorer, guided query builder, SandraQL playground, tutorials |
| [`@everdreamsoft/sandra-graph-view`](packages/graph-view) | Embeddable `<sandra-graph>` custom element — drop the graph browser into any web page (framework-agnostic, Shadow DOM, dark/light) |

## Quickstart

```bash
npm install @everdreamsoft/sandra better-sqlite3   # or mysql2 / pg
```

```ts
import { Sandra } from '@everdreamsoft/sandra';

const sandra = await Sandra.connect({
  driver: 'sqlite',            // 'mysql' | 'postgres' | 'sqlite'
  env: 'myapp',                // table prefix → myapp_SandraConcept, ...
  connection: './myapp.sqlite',
  install: true,
});

// entities
const people = sandra.factory('person');
const alice = await people.createNew({ name: 'Alice', age: '30' });
await alice.setBrother('likes', 'coffee', { intensity: '9' });
await alice.setJoined('works_with', bob, { since: '2024' });

// three equivalent query surfaces — identical semantics guaranteed
await people.query().whereRef('age', '>', 18).whereHasBrother('likes', 'coffee').get();
await sandra.ql('MATCH person WHERE age > 18 AND HAS likes -> coffee');
await sandra.executeAst({ sandraql: '1.0', type: 'query', match: { isa: 'person' }, /* … */ });

// graph
await sandra.graph.shortestPath(alice.conceptId, bob.conceptId);
for await (const e of people.stream()) { /* chunked, memory-safe */ }
```

Point it at an **existing Sandra MySQL database created by the PHP library** and it just works — same schema, same soft-delete semantics, same entity model.

## SandraQL — one query language, two runtimes

```sql
MATCH person
WHERE age >= 18 AND (city = "Geneva" OR city = "Lausanne")
  AND HAS likes -> coffee AND NOT HAS status -> banned
ORDER BY age DESC NUMERIC
LIMIT 10 OFFSET 20
SELECT name, age, city WITH STORAGE
```

Text compiles to a versioned **JSON AST** ([schema](packages/sandraql/schema.json)) — the interop contract. The JS library compiles the AST to a single SQL statement (JOIN fast path for AND trees, EXISTS for OR); the PHP library ships the same parser (`SandraCore\Ql\Parser`) and executor (`AstExecutor`, MCP tool `sandra_ql`). A shared conformance suite (`conformance/fixtures/`) runs in both test suites and pins identical results. PHP currently skips `OR` trees (typed `UnsupportedAstFeature` error, `requires: ["or"]` tags in fixtures).

## Graph-native ACL

Access control lives **in the graph itself** — no extra tables. Any conceptId can act as a principal (a user entity, an API key, a service):

```
principal --has_role--> role                       (role chains, depth ≤ 3)
principal|role --sandra_allow_access--> a_file     (read grant)
principal|role --sandra_allow_write--> a_file      (write grant)
sandra_all_files    = wildcard target (admin)
sandra_everyone     = implicit role — grant it to make a file public
```

**Default-deny**: a session only sees the files it was granted.

```ts
await sandra.grantRole(aliceKey.conceptId, 'hr');
await sandra.grant('hr', 'employee_file', { write: true });
await sandra.grant('sandra_everyone', 'public_file');

const session = await sandra.as(aliceKey.conceptId);   // impersonate
await session.ql('MATCH employee IN employee_file');    // ✓ granted through hr
await session.ql('MATCH secret IN secret_file');        // → 0 rows (default-deny)
```

Because every entity query is anchored on its file's concept id, single-factory enforcement is **one in-memory set check — zero SQL overhead**, whatever the graph size. Cross-file surfaces (search, traversal, discovery) filter on the indexed containment column (`IN` list, or an `EXISTS` semi-join past 500 grants). Sessions get a curated API (no raw store access), ACL verbs are admin-only writes (no self-granting), hidden entities behave as *not found*. The PHP library ships the same conventions (`SandraCore\Acl\AclResolver`, `AstExecutor->asPrincipal(...)`), pinned by shared ACL conformance fixtures. UI: `sandra-ui --actor <conceptId>` serves an ACL-scoped instance.

## Web UI

```bash
npx @everdreamsoft/sandra-ui --driver sqlite --db ./myapp.sqlite --env myapp --allow-write
```

Read-only by default, binds `127.0.0.1`, optional `--token`. Pages: **Explorer** (cytoscape graph, expand-on-click), **Query Builder** (guided filters with "view as SandraQL / AST / SQL / curl"), **Playground** (CodeMirror editor), **Tutorials** (7 progressive lessons with seedable demo data), **Schema**.

## What this rewrite hardens vs the PHP library

- No global/static state — per-instance connections, `AsyncLocalStorage` transactions, `SAVEPOINT` nesting
- Combined ref + graph filters compile to **one SQL statement** (PHP intersected in memory)
- Reference values >255 chars **throw** by default (PHP truncated silently) — or opt into `truncate` / `storage` overflow
- Hard delete implemented (refs + storage + triplets + concept)
- Lazy vocabulary (get-or-create per shortname) instead of full boot-time load
- Validation on create **and** update; typed error classes; parameterized SQL everywhere
- Streaming reads by default — no full-factory loads

## Development

```bash
pnpm install
pnpm build                # all packages
pnpm test                 # vitest on sqlite :memory:
docker compose up -d && pnpm test:mysql && pnpm test:pg
pnpm sync:conformance     # push fixtures + schema.json to the PHP repo
```

MIT © EverdreamSoft
