/**
 * SandraQL AST → one SQL selection statement.
 *
 * Two paths:
 * - fast path (pure AND tree): each ref leaf is an INNER JOIN on References,
 *   each HAS an INNER JOIN on Triplets, each NOT HAS a LEFT JOIN ... IS NULL —
 *   the exact shapes proven by the PHP lib (searchConceptByRefQuery +
 *   buildFilterSQL), but combined in a SINGLE statement (the PHP lib
 *   intersected ref and brother results in memory).
 * - general path (OR / nested NOT): every leaf becomes a correlated
 *   EXISTS / NOT EXISTS subquery and the boolean tree compiles literally.
 *
 * Concept shortnames are pre-resolved to ids by the executor; unknown
 * shortnames resolve to the sentinel -1, which matches nothing (ids are
 * unsigned) — INNER JOIN/EXISTS legs yield empty, NOT legs pass.
 */
import {
  isAndNode,
  isConjunctiveTree,
  isHasLeaf,
  isNotNode,
  isOrNode,
  isRefLeaf,
  type RefLeaf,
  type RefScalar,
  type SandraQuery,
  type WhereNode,
} from '@everdreamsoft/sandraql';
import { UnsupportedAstFeatureError } from '@everdreamsoft/sandraql';
import type { DialectSql, SqlParam } from '../driver/types.js';
import type { TableNames } from '../schema/tables.js';

export interface CompileEnv {
  tables: TableNames;
  sql: DialectSql;
  /** predicate builder for active triplets, e.g. (a) => `${a}.flag != 42` */
  activeFlag(alias: string): string;
  /** shortname/number → concept id; unknown shortnames map to -1 */
  conceptId(ref: string | number): number;
}

export interface CompiledQuery {
  sql: string;
  params: SqlParam[];
}

function stringifyScalar(v: RefScalar): string {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return String(v);
}

/**
 * Value comparison fragment for a ref leaf against a value column expr.
 * Numeric comparisons (number operand with an ordering operator) cast the
 * varchar column via the dialect's castNumeric.
 */
function refComparison(leaf: RefLeaf, valueExpr: string, env: CompileEnv, params: SqlParam[]): string {
  const { op, value } = leaf;
  if (op === 'IN') {
    const values = value as RefScalar[];
    const numeric = values.every((v) => typeof v === 'number');
    const col = numeric ? env.sql.castNumeric(valueExpr) : valueExpr;
    const placeholders = values
      .map((v) => {
        params.push(numeric ? (v as number) : stringifyScalar(v));
        return '?';
      })
      .join(', ');
    return `${col} IN (${placeholders})`;
  }
  const ordering = ['>', '>=', '<', '<='].includes(op);
  const numeric = typeof value === 'number' && ordering;
  const col = numeric ? env.sql.castNumeric(valueExpr) : valueExpr;
  params.push(numeric ? (value as number) : stringifyScalar(value as RefScalar));
  return `${col} ${op} ?`;
}

interface FastLeg {
  join: string;
  joinParams: SqlParam[];
  where?: string;
  whereParams: SqlParam[];
}

function compileFastLeaf(node: WhereNode, index: number, env: CompileEnv): FastLeg {
  const t = env.tables;
  if (isRefLeaf(node)) {
    const alias = `R${index}`;
    const whereParams: SqlParam[] = [];
    const comparison = refComparison(node, `${alias}.value`, env, whereParams);
    return {
      join: `INNER JOIN ${t.reference} ${alias} ON ${alias}.linkReferenced = l.id AND ${alias}.idConcept = ?`,
      joinParams: [env.conceptId(node.ref)],
      where: comparison,
      whereParams,
    };
  }
  if (isHasLeaf(node)) {
    const alias = `B${index}`;
    const conditions = [`${alias}.idConceptStart = l.idConceptStart`];
    const joinParams: SqlParam[] = [];
    if (node.has.verb !== undefined) {
      conditions.push(`${alias}.idConceptLink = ?`);
      joinParams.push(env.conceptId(node.has.verb));
    }
    if (node.has.target !== undefined) {
      conditions.push(`${alias}.idConceptTarget = ?`);
      joinParams.push(env.conceptId(node.has.target));
    }
    conditions.push(env.activeFlag(alias));
    return {
      join: `INNER JOIN ${t.triplet} ${alias} ON ${conditions.join(' AND ')}`,
      joinParams,
      whereParams: [],
    };
  }
  if (isNotNode(node) && isHasLeaf(node.not)) {
    const alias = `N${index}`;
    const has = node.not.has;
    const conditions = [`${alias}.idConceptStart = l.idConceptStart`];
    const joinParams: SqlParam[] = [];
    if (has.verb !== undefined) {
      conditions.push(`${alias}.idConceptLink = ?`);
      joinParams.push(env.conceptId(has.verb));
    }
    if (has.target !== undefined) {
      conditions.push(`${alias}.idConceptTarget = ?`);
      joinParams.push(env.conceptId(has.target));
    }
    conditions.push(env.activeFlag(alias));
    return {
      join: `LEFT JOIN ${t.triplet} ${alias} ON ${conditions.join(' AND ')}`,
      joinParams,
      where: `${alias}.id IS NULL`,
      whereParams: [],
    };
  }
  throw new UnsupportedAstFeatureError('non-conjunctive node on the fast path');
}

/** General path: any where node → a boolean SQL expression over EXISTS terms. */
function compileExistsNode(node: WhereNode, env: CompileEnv, params: SqlParam[]): string {
  const t = env.tables;
  if (isAndNode(node)) {
    return `(${node.and.map((c) => compileExistsNode(c, env, params)).join(' AND ')})`;
  }
  if (isOrNode(node)) {
    return `(${node.or.map((c) => compileExistsNode(c, env, params)).join(' OR ')})`;
  }
  if (isNotNode(node)) {
    return `NOT ${compileExistsNode(node.not, env, params)}`;
  }
  if (isRefLeaf(node)) {
    params.push(env.conceptId(node.ref));
    const comparison = refComparison(node, 'RX.value', env, params);
    return `EXISTS (SELECT 1 FROM ${t.reference} RX WHERE RX.linkReferenced = l.id AND RX.idConcept = ? AND ${comparison})`;
  }
  if (isHasLeaf(node)) {
    const conditions = ['BX.idConceptStart = l.idConceptStart'];
    if (node.has.verb !== undefined) {
      conditions.push('BX.idConceptLink = ?');
      params.push(env.conceptId(node.has.verb));
    }
    if (node.has.target !== undefined) {
      conditions.push('BX.idConceptTarget = ?');
      params.push(env.conceptId(node.has.target));
    }
    conditions.push(env.activeFlag('BX'));
    return `EXISTS (SELECT 1 FROM ${t.triplet} BX WHERE ${conditions.join(' AND ')})`;
  }
  throw new UnsupportedAstFeatureError('unknown where node');
}

interface WhereCompilation {
  joins: string[];
  joinParams: SqlParam[];
  wheres: string[];
  whereParams: SqlParam[];
}

function compileWhere(ast: SandraQuery, env: CompileEnv): WhereCompilation {
  const out: WhereCompilation = { joins: [], joinParams: [], wheres: [], whereParams: [] };
  if (!ast.where) return out;
  if (isConjunctiveTree(ast.where)) {
    const leaves = isAndNode(ast.where) ? ast.where.and : [ast.where];
    leaves.forEach((leaf, i) => {
      const leg = compileFastLeaf(leaf, i, env);
      out.joins.push(leg.join);
      out.joinParams.push(...leg.joinParams);
      if (leg.where) out.wheres.push(leg.where);
      out.whereParams.push(...leg.whereParams);
    });
  } else {
    out.wheres.push(compileExistsNode(ast.where, env, out.whereParams));
  }
  return out;
}

export interface CompiledSelection extends CompiledQuery {
  /** number of __sort_n expressions appended to the SELECT list */
  sortColumns: number;
}

/**
 * Compile the selection statement:
 * SELECT DISTINCT conceptId, entityId [, __sort_n] FROM triplets l ... LIMIT/OFFSET.
 *
 * Placeholder order follows SQL text: sort joins, filter joins, anchor WHERE,
 * filter WHERE conditions.
 */
export function compileSelection(ast: SandraQuery, env: CompileEnv): CompiledSelection {
  const t = env.tables;

  // sort legs
  const order = ast.order ?? [];
  const sortJoins: string[] = [];
  const sortParams: SqlParam[] = [];
  const selectExtra: string[] = [];
  const orderBy: string[] = [];
  order.forEach((term, i) => {
    const alias = `RS${i}`;
    sortJoins.push(`LEFT JOIN ${t.reference} ${alias} ON ${alias}.linkReferenced = l.id AND ${alias}.idConcept = ?`);
    sortParams.push(env.conceptId(term.ref));
    const expr = term.numeric ? env.sql.castNumeric(`${alias}.value`) : `${alias}.value`;
    selectExtra.push(`${expr} AS __sort_${i}`);
    orderBy.push(`__sort_${i} ${term.direction ?? 'ASC'}`);
  });

  const filters = compileWhere(ast, env);

  const select = ['l.idConceptStart AS conceptId', 'l.id AS entityId', ...selectExtra];
  const joins = [...sortJoins, ...filters.joins];

  let sql = `SELECT DISTINCT ${select.join(', ')}\nFROM ${t.triplet} l`;
  if (joins.length > 0) sql += `\n${joins.join('\n')}`;
  sql += `\nWHERE l.idConceptLink = ? AND l.idConceptTarget = ? AND ${env.activeFlag('l')}`;
  if (filters.wheres.length > 0) sql += `\nAND ${filters.wheres.join('\nAND ')}`;
  sql += `\nORDER BY ${orderBy.length > 0 ? `${orderBy.join(', ')}, l.idConceptStart ASC` : 'l.idConceptStart ASC'}`;

  if (ast.limit !== undefined) sql += `\nLIMIT ${Math.max(0, Math.floor(ast.limit))}`;
  if (ast.offset !== undefined) {
    if (ast.limit === undefined) sql += `\nLIMIT 9223372036854775807`; // MySQL/SQLite need LIMIT before OFFSET; fits PG bigint
    sql += ` OFFSET ${Math.max(0, Math.floor(ast.offset))}`;
  }

  const params: SqlParam[] = [
    ...sortParams,
    ...filters.joinParams,
    env.conceptId('contained_in_file'),
    env.conceptId(ast.match.file ?? `${ast.match.isa}_file`),
    ...filters.whereParams,
  ];

  return { sql, params, sortColumns: order.length };
}

/** Compile the COUNT statement (same FROM/WHERE, no order/limit). */
export function compileCount(ast: SandraQuery, env: CompileEnv): CompiledQuery {
  const t = env.tables;
  const filters = compileWhere(ast, env);

  let sql = `SELECT COUNT(DISTINCT l.idConceptStart) AS total\nFROM ${t.triplet} l`;
  if (filters.joins.length > 0) sql += `\n${filters.joins.join('\n')}`;
  sql += `\nWHERE l.idConceptLink = ? AND l.idConceptTarget = ? AND ${env.activeFlag('l')}`;
  if (filters.wheres.length > 0) sql += `\nAND ${filters.wheres.join('\nAND ')}`;

  const params: SqlParam[] = [
    ...filters.joinParams,
    env.conceptId('contained_in_file'),
    env.conceptId(ast.match.file ?? `${ast.match.isa}_file`),
    ...filters.whereParams,
  ];

  return { sql, params };
}

/** Collect every concept shortname/id the compiler will need to resolve. */
export function collectConceptRefs(ast: SandraQuery): Array<string | number> {
  const out = new Set<string | number>();
  out.add('contained_in_file');
  out.add(ast.match.file ?? `${ast.match.isa}_file`);
  for (const term of ast.order ?? []) out.add(term.ref);

  const walk = (node: WhereNode): void => {
    if (isAndNode(node)) node.and.forEach(walk);
    else if (isOrNode(node)) node.or.forEach(walk);
    else if (isNotNode(node)) walk(node.not);
    else if (isRefLeaf(node)) out.add(node.ref);
    else if (isHasLeaf(node)) {
      if (node.has.verb !== undefined) out.add(node.has.verb);
      if (node.has.target !== undefined) out.add(node.has.target);
    }
  };
  if (ast.where) walk(ast.where);
  return [...out];
}
