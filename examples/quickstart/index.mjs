/**
 * Sandra quickstart — CRUD, links and SandraQL on a SQLite file.
 *   pnpm --filter example-quickstart start
 */
import { Sandra } from '@everdreamsoft/sandra';

const sandra = await Sandra.connect({
  driver: 'sqlite',
  env: 'demo',
  connection: process.env.SANDRA_DB ?? './quickstart.sqlite',
  install: true,
});

// 1. create entities
const people = sandra.factory('person');
const alice = await people.getOrCreateFromRef('name', 'Alice');
await people.update(alice, { age: '30', city: 'Geneva' });
await alice.setBrother('likes', 'coffee', { intensity: '9' });

const bob = await people.getOrCreateFromRef('name', 'Bob');
await people.update(bob, { age: '9', city: 'Lausanne' });
await bob.setBrother('likes', 'tea');
await alice.setJoined('works_with', bob, { since: '2024' });

// 2. query — three equivalent surfaces
const viaBuilder = await people.query().whereRef('age', '>', 18).whereHasBrother('likes', 'coffee').get();
console.log('builder →', viaBuilder.entities.map((e) => e.get('name')));

const viaQl = await sandra.ql('MATCH person WHERE age > 18 AND HAS likes -> coffee');
console.log('sandraql →', viaQl.entities.map((e) => e.get('name')));

const viaAst = await sandra.executeAst({
  sandraql: '1.0',
  type: 'query',
  match: { isa: 'person' },
  where: { and: [{ ref: 'age', op: '>', value: 18 }, { has: { verb: 'likes', target: 'coffee' } }] },
});
console.log('ast →', viaAst.entities.map((e) => e.get('name')));

// 3. graph
const joined = await alice.joined('works_with');
console.log('alice works with →', joined.map((e) => e.get('name')));

console.log('factories →', await sandra.discoverFactories());
await sandra.close();
console.log('OK — database written to', process.env.SANDRA_DB ?? './quickstart.sqlite');
