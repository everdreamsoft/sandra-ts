/**
 * Fluent query builder (PHP: Query\QueryBuilder) — a thin AST constructor.
 * get()/first()/count() delegate to the shared executor, so builder queries,
 * sandra.ql(text) and raw executeAst(json) have identical semantics.
 */
import type {
  RefOp,
  RefScalar,
  SandraQuery,
  WhereNode,
} from '@everdreamsoft/sandraql';
import type { Entity } from '../entity/entity.js';
import type { QueryExecutor } from './executor.js';
import type { QueryResult } from './result.js';

export class WhereGroup {
  readonly nodes: WhereNode[] = [];

  whereRef(ref: string, op: RefOp, value: RefScalar | RefScalar[]): this {
    this.nodes.push({ ref, op, value });
    return this;
  }

  where(ref: string, op: RefOp, value: RefScalar | RefScalar[]): this {
    return this.whereRef(ref, op, value);
  }

  whereIn(ref: string, values: RefScalar[]): this {
    return this.whereRef(ref, 'IN', values);
  }

  whereHasBrother(verb: string | number, target?: string | number): this {
    const has: { verb?: string | number; target?: string | number } = { verb };
    if (target !== undefined) has.target = target;
    this.nodes.push({ has });
    return this;
  }

  whereHasTarget(target: string | number): this {
    this.nodes.push({ has: { target } });
    return this;
  }

  whereNotHasBrother(verb: string | number, target?: string | number): this {
    const has: { verb?: string | number; target?: string | number } = { verb };
    if (target !== undefined) has.target = target;
    this.nodes.push({ not: { has } });
    return this;
  }

  /** Nested group: whereGroup('or', g => g.where(...).where(...)) → OR node. */
  whereGroup(kind: 'and' | 'or', build: (group: WhereGroup) => void): this {
    const group = new WhereGroup();
    build(group);
    const node = group.toNode(kind);
    if (node) this.nodes.push(node);
    return this;
  }

  /** @internal */
  toNode(kind: 'and' | 'or' = 'and'): WhereNode | undefined {
    if (this.nodes.length === 0) return undefined;
    if (this.nodes.length === 1) return this.nodes[0];
    return kind === 'or' ? { or: this.nodes } : { and: this.nodes };
  }
}

export class QueryBuilder extends WhereGroup {
  private orderTerms: NonNullable<SandraQuery['order']> = [];
  private limitValue?: number;
  private offsetValue?: number;
  private selectFields?: string[];
  private storage = false;

  constructor(
    private readonly executor: QueryExecutor,
    private readonly isa: string,
    private readonly file: string,
  ) {
    super();
  }

  orderBy(ref: string, direction: 'ASC' | 'DESC' = 'ASC', opts?: { numeric?: boolean }): this {
    this.orderTerms.push({ ref, direction, ...(opts?.numeric ? { numeric: true } : {}) });
    return this;
  }

  limit(n: number): this {
    this.limitValue = n;
    return this;
  }

  offset(n: number): this {
    this.offsetValue = n;
    return this;
  }

  select(fields: string[]): this {
    this.selectFields = fields;
    return this;
  }

  withStorage(): this {
    this.storage = true;
    return this;
  }

  toAst(): SandraQuery {
    const ast: SandraQuery = {
      sandraql: '1.0',
      type: 'query',
      match: { isa: this.isa, file: this.file },
    };
    const where = this.toNode();
    if (where) ast.where = where;
    if (this.orderTerms.length > 0) ast.order = [...this.orderTerms];
    if (this.limitValue !== undefined) ast.limit = this.limitValue;
    if (this.offsetValue !== undefined) ast.offset = this.offsetValue;
    if (this.selectFields || this.storage) {
      ast.select = {};
      if (this.selectFields) ast.select.fields = this.selectFields;
      if (this.storage) ast.select.storage = true;
    }
    return ast;
  }

  async toSql(): Promise<{ sql: string; params: unknown[] }> {
    return this.executor.explain(this.toAst());
  }

  async get(): Promise<QueryResult> {
    return this.executor.execute(this.toAst());
  }

  async first(): Promise<Entity | null> {
    const ast = this.toAst();
    ast.limit = 1;
    return (await this.executor.execute(ast)).first();
  }

  async count(): Promise<number> {
    return this.executor.count(this.toAst());
  }

  async *stream(chunkSize = 500): AsyncIterableIterator<Entity> {
    let offset = this.offsetValue ?? 0;
    const hardLimit = this.limitValue;
    let yielded = 0;
    for (;;) {
      const ast = this.toAst();
      ast.offset = offset;
      ast.limit = hardLimit !== undefined ? Math.min(chunkSize, hardLimit - yielded) : chunkSize;
      if (ast.limit <= 0) return;
      const result = await this.executor.execute(ast);
      for (const entity of result.entities) {
        yield entity;
        yielded++;
      }
      if (result.entities.length < ast.limit) return;
      offset += result.entities.length;
    }
  }
}
