/**
 * Bridges between the SandraQL AST and the legacy MCP `sandra_query_entities`
 * argument shape (which the AST is a superset of).
 */
import type { AndNode, HasLeaf, RefLeaf, RefOp, RefScalar, SandraQuery, WhereNode } from './ast.js';
import { isAndNode, isHasLeaf, isNotNode, isRefLeaf, SANDRAQL_VERSION } from './ast.js';
import { UnsupportedAstFeatureError } from './errors.js';

export interface McpQueryArgs {
  factory: string;
  file?: string;
  filters?: Array<{ ref: string; op: RefOp; value: RefScalar | RefScalar[] }>;
  brother_filters?: Array<{ verb?: string | number; target?: string | number; exclude?: boolean }>;
  sort?: { ref: string; direction?: 'ASC' | 'DESC'; numeric?: boolean };
  limit?: number;
  offset?: number;
  fields?: string[];
  include_storage?: boolean;
}

/** Convert legacy MCP sandra_query_entities args into a SandraQL AST. */
export function fromMcpArgs(args: McpQueryArgs): SandraQuery {
  const parts: WhereNode[] = [];
  for (const f of args.filters ?? []) {
    parts.push({ ref: f.ref, op: f.op, value: f.value } as RefLeaf);
  }
  for (const b of args.brother_filters ?? []) {
    const has: HasLeaf = { has: {} };
    if (b.verb !== undefined && b.verb !== 0) has.has.verb = b.verb;
    if (b.target !== undefined && b.target !== 0) has.has.target = b.target;
    parts.push(b.exclude ? { not: has } : has);
  }
  const query: SandraQuery = {
    sandraql: SANDRAQL_VERSION,
    type: 'query',
    match: { isa: args.factory },
  };
  if (args.file) query.match.file = args.file;
  if (parts.length === 1) query.where = parts[0]!;
  else if (parts.length > 1) query.where = { and: parts };
  if (args.sort) {
    query.order = [{ ref: args.sort.ref, ...(args.sort.direction ? { direction: args.sort.direction } : {}), ...(args.sort.numeric ? { numeric: true } : {}) }];
  }
  if (args.limit !== undefined) query.limit = args.limit;
  if (args.offset !== undefined) query.offset = args.offset;
  if (args.fields || args.include_storage) {
    query.select = {};
    if (args.fields) query.select.fields = args.fields;
    if (args.include_storage) query.select.storage = true;
  }
  return query;
}

/**
 * Convert an AST back to MCP args. Only possible for conjunctive queries
 * (AND of ref/has/not-has leaves); throws UnsupportedAstFeatureError otherwise.
 */
export function toMcpArgs(query: SandraQuery): McpQueryArgs {
  const args: McpQueryArgs = { factory: query.match.isa };
  if (query.match.file) args.file = query.match.file;

  const leaves: WhereNode[] = [];
  if (query.where) {
    if (isAndNode(query.where)) leaves.push(...(query.where as AndNode).and);
    else leaves.push(query.where);
  }
  for (const leaf of leaves) {
    if (isRefLeaf(leaf)) {
      (args.filters ??= []).push({ ref: leaf.ref, op: leaf.op, value: leaf.value });
    } else if (isHasLeaf(leaf)) {
      (args.brother_filters ??= []).push({ ...leaf.has });
    } else if (isNotNode(leaf) && isHasLeaf(leaf.not)) {
      (args.brother_filters ??= []).push({ ...leaf.not.has, exclude: true });
    } else {
      throw new UnsupportedAstFeatureError('or/nested where trees cannot be expressed as MCP args');
    }
  }
  if (query.order && query.order.length > 0) {
    const t = query.order[0]!;
    args.sort = { ref: t.ref, ...(t.direction ? { direction: t.direction } : {}), ...(t.numeric ? { numeric: true } : {}) };
  }
  if (query.limit !== undefined) args.limit = query.limit;
  if (query.offset !== undefined) args.offset = query.offset;
  if (query.select?.fields) args.fields = query.select.fields;
  if (query.select?.storage) args.include_storage = true;
  return args;
}
