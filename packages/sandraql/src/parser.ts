/**
 * SandraQL recursive-descent parser. Ported 1:1 to PHP (SandraCore\Ql\Parser —
 * same method names, same normalization). Text → canonical AST (SandraQuery).
 *
 * Grammar:
 *   query        := MATCH ident [IN ident] [WHERE orExpr] [ORDER BY orderTerm {, orderTerm}]
 *                   [LIMIT number] [OFFSET number] [SELECT (* | ident {, ident}) [WITH STORAGE]]
 *   orExpr       := andExpr { OR andExpr }
 *   andExpr      := notExpr { AND notExpr }
 *   notExpr      := [NOT] primary
 *   primary      := "(" orExpr ")" | refPredicate | hasPredicate
 *   refPredicate := ident compareOp value | ident IN "(" value {, value} ")"
 *   hasPredicate := HAS ident ["->" conceptRef] | HAS "->" conceptRef
 *   conceptRef   := ident | number | string
 *   orderTerm    := ident [ASC|DESC] [NUMERIC]
 *   value        := string | number | TRUE | FALSE | NULL
 */
import type {
  OrderTerm,
  RefLeaf,
  RefOp,
  RefScalar,
  SandraQuery,
  SelectClause,
  WhereNode,
} from './ast.js';
import { SANDRAQL_VERSION } from './ast.js';
import { SandraQlSyntaxError, UnsupportedAstFeatureError } from './errors.js';
import { tokenize, type Token } from './lexer.js';

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }

  private next(): Token {
    const t = this.peek();
    if (t.kind !== 'EOF') this.pos++;
    return t;
  }

  private error(message: string, token: Token = this.peek()): never {
    throw new SandraQlSyntaxError(message, token.line, token.column);
  }

  private expectKeyword(word: string): Token {
    const t = this.peek();
    if (t.kind !== 'KEYWORD' || t.value !== word) {
      this.error(`Expected ${word}, got ${t.kind === 'EOF' ? 'end of input' : `"${t.value}"`}`);
    }
    return this.next();
  }

  private atKeyword(word: string): boolean {
    const t = this.peek();
    return t.kind === 'KEYWORD' && t.value === word;
  }

  private expectIdent(): string {
    const t = this.peek();
    if (t.kind !== 'IDENT') {
      this.error(`Expected an identifier, got ${t.kind === 'EOF' ? 'end of input' : `"${t.value}"`}`);
    }
    return this.next().value;
  }

  private expectNumber(): number {
    const t = this.peek();
    if (t.kind !== 'NUMBER') this.error(`Expected a number, got "${t.value}"`);
    this.next();
    return Number(t.value);
  }

  parseQuery(): SandraQuery {
    if (this.atKeyword('TRAVERSE')) {
      throw new UnsupportedAstFeatureError('traverse (reserved for a future version)');
    }
    this.expectKeyword('MATCH');
    const isa = this.expectIdent();
    const query: SandraQuery = {
      sandraql: SANDRAQL_VERSION,
      type: 'query',
      match: { isa },
    };
    if (this.atKeyword('IN')) {
      this.next();
      query.match.file = this.expectIdent();
    }
    if (this.atKeyword('WHERE')) {
      this.next();
      query.where = this.parseOrExpr();
    }
    if (this.atKeyword('ORDER')) {
      this.next();
      this.expectKeyword('BY');
      query.order = [this.parseOrderTerm()];
      while (this.peek().kind === 'COMMA') {
        this.next();
        query.order.push(this.parseOrderTerm());
      }
    }
    if (this.atKeyword('LIMIT')) {
      this.next();
      query.limit = this.expectNumber();
    }
    if (this.atKeyword('OFFSET')) {
      this.next();
      query.offset = this.expectNumber();
    }
    if (this.atKeyword('SELECT')) {
      this.next();
      query.select = this.parseSelect();
    }
    const t = this.peek();
    if (t.kind !== 'EOF') this.error(`Unexpected "${t.value}" after end of query`);
    return query;
  }

  private parseOrExpr(): WhereNode {
    const parts: WhereNode[] = [this.parseAndExpr()];
    while (this.atKeyword('OR')) {
      this.next();
      parts.push(this.parseAndExpr());
    }
    return parts.length === 1 ? parts[0]! : { or: parts };
  }

  private parseAndExpr(): WhereNode {
    const parts: WhereNode[] = [this.parseNotExpr()];
    while (this.atKeyword('AND')) {
      this.next();
      parts.push(this.parseNotExpr());
    }
    return parts.length === 1 ? parts[0]! : { and: parts };
  }

  private parseNotExpr(): WhereNode {
    if (this.atKeyword('NOT')) {
      this.next();
      return { not: this.parseNotExpr() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): WhereNode {
    if (this.peek().kind === 'LPAREN') {
      this.next();
      const inner = this.parseOrExpr();
      const t = this.peek();
      if (t.kind !== 'RPAREN') this.error('Expected ")"');
      this.next();
      return inner;
    }
    if (this.atKeyword('HAS')) {
      return this.parseHasPredicate();
    }
    return this.parseRefPredicate();
  }

  private parseHasPredicate(): WhereNode {
    this.expectKeyword('HAS');
    const has: { verb?: string | number; target?: string | number } = {};
    if (this.peek().kind === 'ARROW') {
      this.next();
      has.target = this.parseConceptRef();
    } else {
      has.verb = this.parseConceptRef();
      if (this.peek().kind === 'ARROW') {
        this.next();
        has.target = this.parseConceptRef();
      }
    }
    return { has };
  }

  private parseConceptRef(): string | number {
    const t = this.peek();
    if (t.kind === 'IDENT' || t.kind === 'STRING') {
      this.next();
      return t.value;
    }
    if (t.kind === 'NUMBER') {
      this.next();
      return Number(t.value);
    }
    this.error(`Expected a concept shortname or id, got "${t.value}"`);
  }

  private parseRefPredicate(): RefLeaf {
    const ref = this.expectIdent();
    const t = this.peek();
    if (t.kind === 'KEYWORD' && t.value === 'LIKE') {
      this.next();
      return { ref, op: 'LIKE', value: this.parseValue() };
    }
    if (t.kind === 'KEYWORD' && t.value === 'IN') {
      this.next();
      if (this.peek().kind !== 'LPAREN') this.error('Expected "(" after IN');
      this.next();
      const values: RefScalar[] = [this.parseValue()];
      while (this.peek().kind === 'COMMA') {
        this.next();
        values.push(this.parseValue());
      }
      if (this.peek().kind !== 'RPAREN') this.error('Expected ")" to close IN list');
      this.next();
      return { ref, op: 'IN', value: values };
    }
    if (t.kind === 'OP') {
      this.next();
      return { ref, op: t.value as RefOp, value: this.parseValue() };
    }
    this.error(`Expected a comparison operator after "${ref}", got "${t.value}"`);
  }

  private parseValue(): RefScalar {
    const t = this.peek();
    if (t.kind === 'STRING') { this.next(); return t.value; }
    if (t.kind === 'NUMBER') { this.next(); return Number(t.value); }
    if (t.kind === 'KEYWORD' && t.value === 'TRUE') { this.next(); return true; }
    if (t.kind === 'KEYWORD' && t.value === 'FALSE') { this.next(); return false; }
    if (t.kind === 'KEYWORD' && t.value === 'NULL') { this.next(); return null; }
    this.error(`Expected a value, got "${t.value}"`);
  }

  private parseOrderTerm(): OrderTerm {
    const term: OrderTerm = { ref: this.expectIdent() };
    if (this.atKeyword('ASC')) { this.next(); term.direction = 'ASC'; }
    else if (this.atKeyword('DESC')) { this.next(); term.direction = 'DESC'; }
    if (this.atKeyword('NUMERIC')) { this.next(); term.numeric = true; }
    return term;
  }

  private parseSelect(): SelectClause {
    const select: SelectClause = {};
    if (this.peek().kind === 'STAR') {
      this.next();
    } else {
      select.fields = [this.expectIdent()];
      while (this.peek().kind === 'COMMA') {
        this.next();
        select.fields.push(this.expectIdent());
      }
    }
    if (this.atKeyword('WITH')) {
      this.next();
      this.expectKeyword('STORAGE');
      select.storage = true;
    }
    return select;
  }
}

/** Parse SandraQL text into the canonical AST. Throws SandraQlSyntaxError. */
export function parse(input: string): SandraQuery {
  return new Parser(tokenize(input)).parseQuery();
}
