#!/usr/bin/env node
/**
 * sandra-ui — serve the Sandra web UI against a database.
 *
 *   npx @everdreamsoft/sandra-ui --driver sqlite --db ./my.db --env main
 *   npx @everdreamsoft/sandra-ui --driver mysql --db mysql://user:pass@host/dbname --env myapp --allow-write
 */
import { Sandra, type Dialect } from '@everdreamsoft/sandra';
import { serveUI } from './index.js';

interface Args {
  driver: Dialect;
  db: string;
  env: string;
  port: number;
  host: string;
  allowWrite: boolean;
  token?: string;
  install: boolean;
  cors?: string[];
  actor?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    driver: 'sqlite',
    db: ':memory:',
    env: 'main',
    port: 4820,
    host: '127.0.0.1',
    allowWrite: false,
    install: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => argv[++i] ?? '';
    if (a === '--driver') args.driver = next() as Dialect;
    else if (a === '--db') args.db = next();
    else if (a === '--env') args.env = next();
    else if (a === '--port') args.port = Number(next());
    else if (a === '--host') args.host = next();
    else if (a === '--token') args.token = next();
    else if (a === '--allow-write') args.allowWrite = true;
    else if (a === '--install') args.install = true;
    else if (a === '--cors') (args.cors ??= []).push(next());
    else if (a === '--actor') args.actor = next();
    else if (a === '--help' || a === '-h') {
      console.log(`sandra-ui — Sandra datagraph explorer

Options:
  --driver <sqlite|mysql|postgres>  database driver (default sqlite)
  --db <path|url>                   sqlite file, or mysql://... / postgres://... URL
  --env <prefix>                    table prefix env (default "main")
  --port <n>                        HTTP port (default 4820)
  --host <addr>                     bind address (default 127.0.0.1)
  --allow-write                     enable CRUD endpoints (off by default)
  --token <secret>                  require a Bearer token on /api
  --install                         create the Sandra tables if missing
  --cors <origin>                   allow this origin to call /api (repeatable; '*' = all)
                                    for embedding @everdreamsoft/sandra-graph-view elsewhere
  --actor <shortname|conceptId>     impersonate a principal: the UI becomes ACL-scoped
                                    (only files granted via sandra_allow_access are visible)
`);
      process.exit(0);
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const sandra = await Sandra.connect({
    driver: args.driver,
    env: args.env,
    connection: args.db,
    install: args.install,
  });
  const { url } = await serveUI(sandra, {
    port: args.port,
    host: args.host,
    allowWrite: args.allowWrite,
    token: args.token,
    cors: args.cors,
    actor: args.actor !== undefined && /^\d+$/.test(args.actor) ? Number(args.actor) : args.actor,
  });
  console.log(`Sandra UI  →  ${url}`);
  console.log(
    `  env: ${args.env} · driver: ${args.driver} · writes: ${args.allowWrite ? 'ENABLED' : 'read-only'}` +
      (args.actor ? ` · actor: ${args.actor} (ACL-scoped)` : ''),
  );
}

main().catch((err) => {
  console.error(`sandra-ui: ${(err as Error).message}`);
  process.exit(1);
});
