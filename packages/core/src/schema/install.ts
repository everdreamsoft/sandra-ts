/** Create the per-env tables (PHP: SandraDatabaseDefinition::createEnvTables). */
import type { Driver, TableKind } from '../driver/types.js';
import type { TableNames } from './tables.js';

const KINDS: Array<[TableKind, keyof TableNames]> = [
  ['concept', 'concept'],
  ['triplet', 'triplet'],
  ['reference', 'reference'],
  ['storage', 'storage'],
  ['config', 'config'],
  ['embedding', 'embedding'],
];

export async function installTables(driver: Driver, tables: TableNames): Promise<void> {
  for (const [kind, key] of KINDS) {
    const ddl = driver.sql.ddl(tables[key], kind);
    // some dialects emit multiple statements (table + indexes)
    for (const statement of ddl.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
      await driver.execute(statement);
    }
  }
}
