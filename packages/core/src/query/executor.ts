/** Executes a SandraQL AST: resolve concepts → selection SQL → batch hydration. */
import { validateAst, type SandraQuery } from '@everdreamsoft/sandraql';
import type { SandraContext } from '../context.js';
import { hydrateEntities, type SelectionRow } from '../entity/hydrate.js';
import type { Services } from '../services.js';
import { collectConceptRefs, compileCount, compileSelection, type CompileEnv } from './compile.js';
import { QueryResult } from './result.js';

interface RawSelectionRow {
  conceptId: number;
  entityId: number;
}

export class QueryExecutor {
  constructor(
    private readonly services: Services,
    private readonly ctx: () => SandraContext,
  ) {}

  private async buildEnv(ast: SandraQuery): Promise<CompileEnv> {
    const ctx = this.ctx();
    const refs = collectConceptRefs(ast);
    // create:false — an unknown shortname means "matches nothing", not "create it"
    const resolved = await ctx.vocab.getIds(refs, { create: false });
    return {
      tables: ctx.tables,
      sql: ctx.driver.sql,
      activeFlag: ctx.activeFlag,
      conceptId: (ref) => resolved.get(ref) ?? -1,
    };
  }

  /**
   * ACL pre-flight: the whole query is anchored on one file, so enforcement
   * is a single set-membership check — zero SQL overhead. Unreadable file
   * (or a file that doesn't exist for this principal) → empty result.
   */
  private async fileReadable(ast: SandraQuery): Promise<boolean> {
    const access = this.ctx().access;
    if (!access) return true;
    const file = ast.match.file ?? `${ast.match.isa}_file`;
    const fileId = await this.ctx().vocab.findId(file);
    return fileId !== null && access.canRead(fileId);
  }

  /** Run a (validated) AST and return hydrated entities. */
  async execute(ast: SandraQuery, opts?: { validate?: boolean }): Promise<QueryResult> {
    if (opts?.validate) validateAst(ast);
    if (!(await this.fileReadable(ast))) {
      return new QueryResult([], { ast, sql: '-- access denied: file not readable by principal' });
    }
    const env = await this.buildEnv(ast);
    const compiled = compileSelection(ast, env);
    const rows = await this.ctx().q().query<RawSelectionRow>(compiled.sql, compiled.params);

    // client-side dedupe preserving order (multi-row joins on verb-only HAS)
    const seen = new Set<number>();
    const selection: SelectionRow[] = [];
    for (const row of rows) {
      const conceptId = Number(row.conceptId);
      if (seen.has(conceptId)) continue;
      seen.add(conceptId);
      selection.push({ conceptId, entityId: Number(row.entityId) });
    }

    const entities = await hydrateEntities(this.services, selection, {
      isa: ast.match.isa,
      file: ast.match.file ?? `${ast.match.isa}_file`,
      fields: ast.select?.fields?.includes('*') ? undefined : ast.select?.fields,
      withStorage: ast.select?.storage,
    });

    return new QueryResult(entities, { ast, sql: compiled.sql });
  }

  /** Count matches for an AST (ignores limit/offset/order). */
  async count(ast: SandraQuery): Promise<number> {
    if (!(await this.fileReadable(ast))) return 0;
    const env = await this.buildEnv(ast);
    const compiled = compileCount(ast, env);
    const rows = await this.ctx().q().query<{ total: number }>(compiled.sql, compiled.params);
    return Number(rows[0]?.total ?? 0);
  }

  /** Compiled SQL for debugging / the UI playground. */
  async explain(ast: SandraQuery): Promise<{ sql: string; params: unknown[] }> {
    const env = await this.buildEnv(ast);
    const compiled = compileSelection(ast, env);
    return { sql: compiled.sql, params: compiled.params };
  }
}
