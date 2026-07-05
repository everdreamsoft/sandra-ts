/** AST → SandraQL text (canonical formatting). parse(print(ast)) === ast. */
import {
  isAndNode,
  isHasLeaf,
  isNotNode,
  isOrNode,
  isRefLeaf,
  type RefScalar,
  type SandraQuery,
  type WhereNode,
} from './ast.js';

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KEYWORD_RE = /^(match|in|where|and|or|not|has|order|by|asc|desc|numeric|limit|offset|select|with|storage|like|true|false|null|traverse)$/i;

function printValue(v: RefScalar): string {
  if (v === null) return 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return String(v);
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

function printConceptRef(v: string | number): string {
  if (typeof v === 'number') return String(v);
  if (IDENT_RE.test(v) && !KEYWORD_RE.test(v)) return v;
  return printValue(v);
}

/** precedence: or < and < not/leaf */
function printWhere(node: WhereNode, parentPrec: number): string {
  if (isOrNode(node)) {
    const s = node.or.map((c) => printWhere(c, 1)).join(' OR ');
    return parentPrec > 1 ? `(${s})` : s;
  }
  if (isAndNode(node)) {
    const s = node.and.map((c) => printWhere(c, 2)).join(' AND ');
    return parentPrec > 2 ? `(${s})` : s;
  }
  if (isNotNode(node)) {
    return `NOT ${printWhere(node.not, 3)}`;
  }
  if (isRefLeaf(node)) {
    if (node.op === 'IN') {
      const values = (node.value as RefScalar[]).map(printValue).join(', ');
      return `${node.ref} IN (${values})`;
    }
    return `${node.ref} ${node.op} ${printValue(node.value as RefScalar)}`;
  }
  if (isHasLeaf(node)) {
    const { verb, target } = node.has;
    if (verb !== undefined && target !== undefined) return `HAS ${printConceptRef(verb)} -> ${printConceptRef(target)}`;
    if (verb !== undefined) return `HAS ${printConceptRef(verb)}`;
    return `HAS -> ${printConceptRef(target!)}`;
  }
  throw new Error('Unknown where node');
}

/** Render an AST back to canonical SandraQL text. */
export function print(query: SandraQuery): string {
  const lines: string[] = [];
  let match = `MATCH ${query.match.isa}`;
  if (query.match.file !== undefined) match += ` IN ${query.match.file}`;
  lines.push(match);
  if (query.where) lines.push(`WHERE ${printWhere(query.where, 0)}`);
  if (query.order && query.order.length > 0) {
    const terms = query.order.map((t) => {
      let s = t.ref;
      if (t.direction) s += ` ${t.direction}`;
      if (t.numeric) s += ' NUMERIC';
      return s;
    });
    lines.push(`ORDER BY ${terms.join(', ')}`);
  }
  if (query.limit !== undefined) lines.push(`LIMIT ${query.limit}`);
  if (query.offset !== undefined) lines.push(`OFFSET ${query.offset}`);
  if (query.select) {
    const fields = query.select.fields && query.select.fields.length > 0 ? query.select.fields.join(', ') : '*';
    let s = `SELECT ${fields}`;
    if (query.select.storage) s += ' WITH STORAGE';
    lines.push(s);
  }
  return lines.join('\n');
}
