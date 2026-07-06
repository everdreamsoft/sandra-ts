#!/usr/bin/env node
/**
 * Sync the canonical conformance fixtures + SandraQL JSON schema into the
 * PHP repo, with a hash manifest so drift fails loudly in PHPUnit.
 *
 *   pnpm sync:conformance [path-to-php-repo]   (default ../sandra)
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const phpRepo = resolve(process.argv[2] ?? join(root, '..', 'sandra'));

if (!existsSync(join(phpRepo, 'composer.json'))) {
  console.error(`Not a PHP Sandra repo: ${phpRepo}`);
  process.exit(1);
}

const files = [
  { from: join(root, 'conformance/fixtures/parser.json'), to: join(phpRepo, 'tests/conformance/parser.json') },
  { from: join(root, 'conformance/fixtures/seed.json'), to: join(phpRepo, 'tests/conformance/seed.json') },
  { from: join(root, 'conformance/fixtures/queries.json'), to: join(phpRepo, 'tests/conformance/queries.json') },
  { from: join(root, 'conformance/fixtures/acl.json'), to: join(phpRepo, 'tests/conformance/acl.json') },
  { from: join(root, 'packages/sandraql/schema.json'), to: join(phpRepo, 'resources/sandraql.schema.json') },
];

const manifest = {};
for (const { from, to } of files) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  const rel = to.replace(`${phpRepo}/`, '');
  manifest[rel] = createHash('sha256').update(readFileSync(from)).digest('hex');
  console.log(`✓ ${rel}`);
}
writeFileSync(join(phpRepo, 'tests/conformance/manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log('✓ tests/conformance/manifest.json');
