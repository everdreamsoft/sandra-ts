/**
 * Port of the PHP animal-shelter example (docs/code-samples/animal-shelter.php).
 * Same factory/file names — a Sandra MySQL DB written by the PHP lib reads
 * identically here (point SANDRA_* env vars at it).
 */
import { Sandra } from '@everdreamsoft/sandra';

const useMysql = Boolean(process.env.SANDRA_DB_HOST);
const sandra = await Sandra.connect(
  useMysql
    ? {
        driver: 'mysql',
        env: process.env.SANDRA_ENV ?? 'myapp',
        connection: {
          host: process.env.SANDRA_DB_HOST,
          user: process.env.SANDRA_DB_USER ?? 'sandra',
          password: process.env.SANDRA_DB_PASS ?? 'sandra',
          database: process.env.SANDRA_DB ?? 'sandra',
        },
        install: true,
      }
    : { driver: 'sqlite', env: 'shelter', connection: './shelter.sqlite', install: true },
);

const cats = sandra.factory('cat', 'AnimalFile');

await cats.createOrUpdateOnRef('name', 'Wesley', { color: 'grey' });
await cats.createOrUpdateOnRef('name', 'Alexander', { color: 'orange' });
await cats.createOrUpdateOnRef('name', 'Sasha', { color: 'black', handicap: 'blind' });

console.log(`The shelter hosts ${await cats.count()} cats:`);
for await (const cat of cats.stream()) {
  const handicap = cat.get('handicap') ? ` (${cat.get('handicap')})` : '';
  console.log(` - ${cat.get('name')}, ${cat.get('color')}${handicap}`);
}

const blind = await sandra.ql('MATCH cat IN AnimalFile WHERE handicap = "blind"');
console.log('Special care:', blind.entities.map((e) => e.get('name')).join(', '));

await sandra.close();
