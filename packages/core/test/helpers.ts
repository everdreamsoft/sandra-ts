import { Sandra } from '../src/index.js';

let counter = 0;

/** Fresh in-memory sqlite Sandra per test suite. */
export async function makeSandra(opts?: Partial<Parameters<typeof Sandra.connect>[0]>): Promise<Sandra> {
  counter++;
  return Sandra.connect({
    driver: 'sqlite',
    env: `t${counter}`,
    connection: ':memory:',
    install: true,
    ...opts,
  });
}

export interface DialectTarget {
  name: string;
  connect: (env: string) => Promise<Sandra>;
}

/** All dialects available in this environment (sqlite always; mysql/pg via env). */
export function dialectTargets(): DialectTarget[] {
  const targets: DialectTarget[] = [
    {
      name: 'sqlite',
      connect: (env) => Sandra.connect({ driver: 'sqlite', env, connection: ':memory:', install: true }),
    },
  ];
  const mysqlUrl = process.env.SANDRA_TEST_MYSQL_URL;
  if (mysqlUrl) {
    targets.push({
      name: 'mysql',
      connect: (env) => Sandra.connect({ driver: 'mysql', env, connection: mysqlUrl, install: true }),
    });
  }
  const pgUrl = process.env.SANDRA_TEST_PG_URL;
  if (pgUrl) {
    targets.push({
      name: 'postgres',
      connect: (env) => Sandra.connect({ driver: 'postgres', env, connection: pgUrl, install: true }),
    });
  }
  return targets;
}
