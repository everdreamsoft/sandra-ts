/** CodeMirror 6 language support for SandraQL (stream parser, keyword set from @everdreamsoft/sandraql). */
import { StreamLanguage, type StringStream } from '@codemirror/language';

const KEYWORDS = new Set([
  'MATCH', 'IN', 'WHERE', 'AND', 'OR', 'NOT', 'HAS', 'ORDER', 'BY', 'ASC', 'DESC',
  'NUMERIC', 'LIMIT', 'OFFSET', 'SELECT', 'WITH', 'STORAGE', 'LIKE', 'TRUE', 'FALSE', 'NULL', 'TRAVERSE',
]);

export const sandraqlLanguage = StreamLanguage.define({
  name: 'sandraql',
  token(stream: StringStream): string | null {
    if (stream.eatSpace()) return null;
    if (stream.match('--') || stream.match('#')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match(/"(?:[^"\\]|\\.)*"?/) || stream.match(/'(?:[^'\\]|\\.)*'?/)) return 'string';
    if (stream.match(/-?\d+(\.\d+)?/)) return 'number';
    if (stream.match('->') || stream.match(/[=!<>]=?|[(),*]/)) return 'operator';
    if (stream.match(/[A-Za-z_][A-Za-z0-9_]*/)) {
      const word = stream.current().toUpperCase();
      return KEYWORDS.has(word) ? 'keyword' : 'variableName';
    }
    stream.next();
    return null;
  },
});
