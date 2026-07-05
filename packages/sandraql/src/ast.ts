/**
 * SandraQL canonical AST — the interop contract between the JS and PHP libraries.
 * Version "1.0". Serializable as plain JSON, validated by schema.json / validate.ts.
 */

export const SANDRAQL_VERSION = '1.0' as const;

/** Scalar value allowed in ref comparisons. */
export type RefScalar = string | number | boolean | null;

/** Comparison operators — matches the MCP sandra_query_entities op enum plus IN. */
export type RefOp = '=' | '!=' | '>' | '>=' | '<' | '<=' | 'LIKE' | 'IN';

export const REF_OPS: readonly RefOp[] = ['=', '!=', '>', '>=', '<', '<=', 'LIKE', 'IN'];

/** Leaf: compare a reference field of the entity. */
export interface RefLeaf {
  ref: string;
  op: RefOp;
  /** Array only when op === 'IN'. */
  value: RefScalar | RefScalar[];
}

/**
 * Leaf: the entity has an outgoing (brother) triplet.
 * verb / target are concept shortnames (string) or concept ids (number).
 * At least one of the two must be present.
 */
export interface HasLeaf {
  has: {
    verb?: string | number;
    target?: string | number;
  };
}

export interface AndNode {
  and: WhereNode[];
}
export interface OrNode {
  or: WhereNode[];
}
export interface NotNode {
  not: WhereNode;
}

export type WhereNode = AndNode | OrNode | NotNode | RefLeaf | HasLeaf;

export interface OrderTerm {
  ref: string;
  direction?: 'ASC' | 'DESC';
  /** Sort casting the varchar value to a number (CAST AS DECIMAL/REAL/NUMERIC). */
  numeric?: boolean;
}

export interface SelectClause {
  /** Projection of reference fields; omitted or ['*'] = all refs. */
  fields?: string[];
  /** Include the entity data storage in results. */
  storage?: boolean;
}

/** The root query node. */
export interface SandraQuery {
  sandraql: typeof SANDRAQL_VERSION;
  type: 'query';
  match: {
    /** Factory `is_a` shortname. */
    isa: string;
    /** `contained_in_file` shortname; defaults to `${isa}_file` when omitted. */
    file?: string;
  };
  where?: WhereNode;
  order?: OrderTerm[];
  limit?: number;
  offset?: number;
  select?: SelectClause;
}

// ---- type guards -----------------------------------------------------------

export function isAndNode(n: WhereNode): n is AndNode {
  return typeof n === 'object' && n !== null && 'and' in n;
}
export function isOrNode(n: WhereNode): n is OrNode {
  return typeof n === 'object' && n !== null && 'or' in n;
}
export function isNotNode(n: WhereNode): n is NotNode {
  return typeof n === 'object' && n !== null && 'not' in n;
}
export function isRefLeaf(n: WhereNode): n is RefLeaf {
  return typeof n === 'object' && n !== null && 'ref' in n;
}
export function isHasLeaf(n: WhereNode): n is HasLeaf {
  return typeof n === 'object' && n !== null && 'has' in n;
}

/** True when the where tree is a pure conjunction of leaves (compiler fast path). */
export function isConjunctiveTree(node: WhereNode | undefined): boolean {
  if (!node) return true;
  if (isRefLeaf(node) || isHasLeaf(node)) return true;
  if (isNotNode(node)) return isHasLeaf(node.not); // NOT HAS is join-able
  if (isAndNode(node)) return node.and.every(isConjunctiveTree) && node.and.every((c) => !isAndNode(c) || isConjunctiveTree(c));
  return false;
}

/** Default file shortname for a factory isa (matches the MCP convention). */
export function defaultFile(isa: string): string {
  return `${isa}_file`;
}
