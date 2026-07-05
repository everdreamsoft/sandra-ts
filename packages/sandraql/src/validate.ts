/**
 * Hand-written structural validator, semantically equivalent to schema.json.
 * Kept dependency-free (no ajv) and ported 1:1 to PHP (SandraCore\Ql\AstValidator).
 * A test pins its behavior against the JSON Schema on all parser goldens.
 */
import { REF_OPS, type SandraQuery } from './ast.js';
import { SandraQlValidationError } from './errors.js';

function fail(message: string, path: string): never {
  throw new SandraQlValidationError(message, path);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function assertKeys(obj: Record<string, unknown>, allowed: string[], path: string): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) fail(`Unknown property "${k}"`, path);
  }
}

function isScalar(v: unknown): boolean {
  return v === null || ['string', 'number', 'boolean'].includes(typeof v);
}

function validateIdent(v: unknown, path: string): void {
  if (typeof v !== 'string' || v.length < 1 || v.length > 64) {
    fail('Expected an identifier string (1-64 chars)', path);
  }
}

function validateConceptRef(v: unknown, path: string): void {
  if (typeof v !== 'string' && typeof v !== 'number') {
    fail('Expected a concept shortname (string) or id (number)', path);
  }
}

function validateWhereNode(node: unknown, path: string): void {
  if (!isPlainObject(node)) fail('Expected a where node object', path);
  const keys = Object.keys(node);

  if ('and' in node || 'or' in node) {
    const kind = 'and' in node ? 'and' : 'or';
    assertKeys(node, [kind], path);
    const arr = node[kind];
    if (!Array.isArray(arr) || arr.length < 1) fail(`"${kind}" must be a non-empty array`, path);
    arr.forEach((child, i) => validateWhereNode(child, `${path}.${kind}[${i}]`));
    return;
  }
  if ('not' in node) {
    assertKeys(node, ['not'], path);
    validateWhereNode(node.not, `${path}.not`);
    return;
  }
  if ('ref' in node) {
    assertKeys(node, ['ref', 'op', 'value'], path);
    validateIdent(node.ref, `${path}.ref`);
    if (typeof node.op !== 'string' || !(REF_OPS as readonly string[]).includes(node.op)) {
      fail(`Invalid operator "${String(node.op)}" (allowed: ${REF_OPS.join(' ')})`, `${path}.op`);
    }
    if (!('value' in node)) fail('Missing "value"', path);
    const value = node.value;
    if (node.op === 'IN') {
      if (!Array.isArray(value) || value.length < 1) fail('IN requires a non-empty array value', `${path}.value`);
      value.forEach((v, i) => {
        if (!isScalar(v)) fail('IN values must be scalars', `${path}.value[${i}]`);
      });
    } else if (Array.isArray(value)) {
      fail(`Operator "${node.op}" requires a scalar value, not an array`, `${path}.value`);
    } else if (!isScalar(value)) {
      fail('Value must be a scalar (string, number, boolean, null)', `${path}.value`);
    }
    return;
  }
  if ('has' in node) {
    assertKeys(node, ['has'], path);
    const has = node.has;
    if (!isPlainObject(has)) fail('"has" must be an object', `${path}.has`);
    assertKeys(has, ['verb', 'target'], `${path}.has`);
    if (!('verb' in has) && !('target' in has)) fail('"has" requires verb and/or target', `${path}.has`);
    if ('verb' in has) validateConceptRef(has.verb, `${path}.has.verb`);
    if ('target' in has) validateConceptRef(has.target, `${path}.has.target`);
    return;
  }
  fail(`Unrecognized where node (keys: ${keys.join(', ') || 'none'})`, path);
}

/**
 * Validate an arbitrary JSON value as a SandraQL v1.0 query AST.
 * Throws SandraQlValidationError; returns the value typed as SandraQuery.
 */
export function validateAst(ast: unknown): SandraQuery {
  if (!isPlainObject(ast)) fail('AST must be an object', '$');
  assertKeys(ast, ['sandraql', 'type', 'match', 'where', 'order', 'limit', 'offset', 'select'], '$');
  if (ast.sandraql !== '1.0') fail(`Unsupported sandraql version "${String(ast.sandraql)}"`, '$.sandraql');
  if (ast.type !== 'query') fail(`Unsupported type "${String(ast.type)}" (only "query" in v1)`, '$.type');

  if (!isPlainObject(ast.match)) fail('"match" must be an object', '$.match');
  assertKeys(ast.match, ['isa', 'file'], '$.match');
  validateIdent(ast.match.isa, '$.match.isa');
  if ('file' in ast.match && ast.match.file !== undefined) validateIdent(ast.match.file, '$.match.file');

  if ('where' in ast && ast.where !== undefined) validateWhereNode(ast.where, '$.where');

  if ('order' in ast && ast.order !== undefined) {
    if (!Array.isArray(ast.order) || ast.order.length < 1) fail('"order" must be a non-empty array', '$.order');
    ast.order.forEach((term, i) => {
      const p = `$.order[${i}]`;
      if (!isPlainObject(term)) fail('Order term must be an object', p);
      assertKeys(term, ['ref', 'direction', 'numeric'], p);
      validateIdent(term.ref, `${p}.ref`);
      if ('direction' in term && term.direction !== undefined && term.direction !== 'ASC' && term.direction !== 'DESC') {
        fail('direction must be "ASC" or "DESC"', `${p}.direction`);
      }
      if ('numeric' in term && term.numeric !== undefined && typeof term.numeric !== 'boolean') {
        fail('numeric must be a boolean', `${p}.numeric`);
      }
    });
  }

  for (const k of ['limit', 'offset'] as const) {
    if (k in ast && ast[k] !== undefined) {
      const v = ast[k];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) fail(`"${k}" must be a non-negative integer`, `$.${k}`);
    }
  }

  if ('select' in ast && ast.select !== undefined) {
    if (!isPlainObject(ast.select)) fail('"select" must be an object', '$.select');
    assertKeys(ast.select, ['fields', 'storage'], '$.select');
    if ('fields' in ast.select && ast.select.fields !== undefined) {
      if (!Array.isArray(ast.select.fields)) fail('"select.fields" must be an array', '$.select.fields');
      ast.select.fields.forEach((f, i) => {
        if (typeof f !== 'string') fail('Field names must be strings', `$.select.fields[${i}]`);
      });
    }
    if ('storage' in ast.select && ast.select.storage !== undefined && typeof ast.select.storage !== 'boolean') {
      fail('"select.storage" must be a boolean', '$.select.storage');
    }
  }

  return ast as unknown as SandraQuery;
}
