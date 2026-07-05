/**
 * SandraQL lexer. Hand-written, dependency-free, ported 1:1 to PHP
 * (SandraCore\Ql\Lexer — same token kinds and keyword set).
 */
import { SandraQlSyntaxError } from './errors.js';

export type TokenKind =
  | 'KEYWORD'
  | 'IDENT'
  | 'NUMBER'
  | 'STRING'
  | 'OP' // = != > >= < <=
  | 'ARROW' // ->
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'STAR'
  | 'EOF';

export interface Token {
  kind: TokenKind;
  /** Keywords are normalized to UPPERCASE; idents keep their case. */
  value: string;
  line: number;
  column: number;
}

export const KEYWORDS = new Set([
  'MATCH', 'IN', 'WHERE', 'AND', 'OR', 'NOT', 'HAS',
  'ORDER', 'BY', 'ASC', 'DESC', 'NUMERIC',
  'LIMIT', 'OFFSET', 'SELECT', 'WITH', 'STORAGE',
  'LIKE', 'TRUE', 'FALSE', 'NULL',
  'TRAVERSE', // reserved for v2
]);

const IDENT_START = /[A-Za-z_]/;
const IDENT_PART = /[A-Za-z0-9_]/;
const DIGIT = /[0-9]/;

export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;

  const col = (at: number): number => at - lineStart + 1;
  const err = (message: string, at: number): never => {
    throw new SandraQlSyntaxError(message, line, col(at));
  };

  while (i < input.length) {
    const c = input[i]!;

    if (c === '\n') {
      line++;
      i++;
      lineStart = i;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }
    // comments: -- to end of line, # to end of line
    if ((c === '-' && input[i + 1] === '-') || c === '#') {
      while (i < input.length && input[i] !== '\n') i++;
      continue;
    }

    const start = i;

    if (c === '(') { tokens.push({ kind: 'LPAREN', value: '(', line, column: col(start) }); i++; continue; }
    if (c === ')') { tokens.push({ kind: 'RPAREN', value: ')', line, column: col(start) }); i++; continue; }
    if (c === ',') { tokens.push({ kind: 'COMMA', value: ',', line, column: col(start) }); i++; continue; }
    if (c === '*') { tokens.push({ kind: 'STAR', value: '*', line, column: col(start) }); i++; continue; }

    if (c === '-' && input[i + 1] === '>') {
      tokens.push({ kind: 'ARROW', value: '->', line, column: col(start) });
      i += 2;
      continue;
    }

    if (c === '=' ) { tokens.push({ kind: 'OP', value: '=', line, column: col(start) }); i++; continue; }
    if (c === '!') {
      if (input[i + 1] === '=') { tokens.push({ kind: 'OP', value: '!=', line, column: col(start) }); i += 2; continue; }
      err('Unexpected "!"', start);
    }
    if (c === '>' || c === '<') {
      if (input[i + 1] === '=') {
        tokens.push({ kind: 'OP', value: c + '=', line, column: col(start) });
        i += 2;
      } else if (c === '<' && input[i + 1] === '>') {
        tokens.push({ kind: 'OP', value: '!=', line, column: col(start) });
        i += 2;
      } else {
        tokens.push({ kind: 'OP', value: c, line, column: col(start) });
        i++;
      }
      continue;
    }

    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      let out = '';
      let closed = false;
      while (i < input.length) {
        const ch = input[i]!;
        if (ch === '\\') {
          const next = input[i + 1];
          if (next === undefined) err('Unterminated escape sequence', i);
          if (next === 'n') out += '\n';
          else if (next === 't') out += '\t';
          else if (next === 'r') out += '\r';
          else out += next; // \" \' \\ and any other char literally
          i += 2;
          continue;
        }
        if (ch === '\n') err('Unterminated string literal', start);
        if (ch === quote) { closed = true; i++; break; }
        out += ch;
        i++;
      }
      if (!closed) err('Unterminated string literal', start);
      tokens.push({ kind: 'STRING', value: out, line, column: col(start) });
      continue;
    }

    if (DIGIT.test(c) || (c === '-' && DIGIT.test(input[i + 1] ?? ''))) {
      let num = '';
      if (c === '-') { num += '-'; i++; }
      while (i < input.length && DIGIT.test(input[i]!)) { num += input[i]; i++; }
      if (input[i] === '.' && DIGIT.test(input[i + 1] ?? '')) {
        num += '.';
        i++;
        while (i < input.length && DIGIT.test(input[i]!)) { num += input[i]; i++; }
      }
      tokens.push({ kind: 'NUMBER', value: num, line, column: col(start) });
      continue;
    }

    if (IDENT_START.test(c)) {
      let word = '';
      while (i < input.length && IDENT_PART.test(input[i]!)) { word += input[i]; i++; }
      const upper = word.toUpperCase();
      if (KEYWORDS.has(upper)) {
        tokens.push({ kind: 'KEYWORD', value: upper, line, column: col(start) });
      } else {
        tokens.push({ kind: 'IDENT', value: word, line, column: col(start) });
      }
      continue;
    }

    err(`Unexpected character "${c}"`, start);
  }

  tokens.push({ kind: 'EOF', value: '', line, column: col(i) });
  return tokens;
}
