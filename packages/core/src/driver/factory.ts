import { SandraUsageError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { ConnectionInput, Dialect, Driver } from './types.js';

export async function createDriver(
  dialect: Dialect,
  connection: ConnectionInput,
  logger: Logger,
): Promise<Driver> {
  switch (dialect) {
    case 'sqlite': {
      const { SqliteDriver } = await import('./sqlite.js');
      const file =
        typeof connection === 'string'
          ? connection
          : 'file' in connection
            ? connection.file
            : null;
      if (!file) throw new SandraUsageError('sqlite connection must be a file path, ":memory:" or { file }');
      return SqliteDriver.create(file, logger);
    }
    case 'mysql': {
      const { MysqlDriver } = await import('./mysql.js');
      if (typeof connection !== 'string' && !('host' in connection)) {
        throw new SandraUsageError('mysql connection must be a URL or { host, user, database }');
      }
      return MysqlDriver.create(connection as never, logger);
    }
    case 'postgres': {
      const { PostgresDriver } = await import('./postgres.js');
      if (typeof connection !== 'string' && !('host' in connection)) {
        throw new SandraUsageError('postgres connection must be a URL or { host, user, database }');
      }
      return PostgresDriver.create(connection as never, logger);
    }
    default:
      throw new SandraUsageError(`Unknown driver "${dialect as string}"`);
  }
}
