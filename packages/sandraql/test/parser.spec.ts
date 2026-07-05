import { describe, expect, it } from 'vitest';
import { parse, print, validateAst, SandraQlSyntaxError, fromMcpArgs, toMcpArgs } from '../src/index.js';
import goldens from '../../../conformance/fixtures/parser.json';

describe('SandraQL parser', () => {
  it('parses a minimal query', () => {
    expect(parse('MATCH person')).toEqual({
      sandraql: '1.0',
      type: 'query',
      match: { isa: 'person' },
    });
  });

  it('parses the full clause set', () => {
    const ast = parse(`
      MATCH person IN people_file
      WHERE age >= 18 AND (city = "Geneva" OR city = "Lausanne")
        AND HAS friend -> alice AND NOT HAS status -> banned
      ORDER BY age DESC NUMERIC, name ASC
      LIMIT 10 OFFSET 20
      SELECT name, age WITH STORAGE
    `);
    expect(ast.match).toEqual({ isa: 'person', file: 'people_file' });
    expect(ast.order).toEqual([
      { ref: 'age', direction: 'DESC', numeric: true },
      { ref: 'name', direction: 'ASC' },
    ]);
    expect(ast.limit).toBe(10);
    expect(ast.offset).toBe(20);
    expect(ast.select).toEqual({ fields: ['name', 'age'], storage: true });
    expect(ast.where).toEqual({
      and: [
        { ref: 'age', op: '>=', value: 18 },
        {
          or: [
            { ref: 'city', op: '=', value: 'Geneva' },
            { ref: 'city', op: '=', value: 'Lausanne' },
          ],
        },
        { has: { verb: 'friend', target: 'alice' } },
        { not: { has: { verb: 'status', target: 'banned' } } },
      ],
    });
  });

  it('parses IN lists, LIKE, booleans, nulls, negative numbers', () => {
    const ast = parse(
      `MATCH p WHERE tier IN ("gold", "plat", 3) AND name LIKE "al%" AND active = TRUE AND note = NULL AND delta > -1.5`,
    );
    expect(ast.where).toEqual({
      and: [
        { ref: 'tier', op: 'IN', value: ['gold', 'plat', 3] },
        { ref: 'name', op: 'LIKE', value: 'al%' },
        { ref: 'active', op: '=', value: true },
        { ref: 'note', op: '=', value: null },
        { ref: 'delta', op: '>', value: -1.5 },
      ],
    });
  });

  it('parses HAS variants', () => {
    expect(parse('MATCH p WHERE HAS friend').where).toEqual({ has: { verb: 'friend' } });
    expect(parse('MATCH p WHERE HAS -> 42').where).toEqual({ has: { target: 42 } });
    expect(parse('MATCH p WHERE HAS likes -> coffee').where).toEqual({
      has: { verb: 'likes', target: 'coffee' },
    });
  });

  it('supports <> as alias for !=, comments, keyword case-insensitivity', () => {
    const ast = parse(`match p -- comment here\nwhere age <> 3 # other comment`);
    expect(ast.where).toEqual({ ref: 'age', op: '!=', value: 3 });
  });

  it('reports syntax errors with position', () => {
    try {
      parse('MATCH person WHERE age >');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(SandraQlSyntaxError);
      expect((err as SandraQlSyntaxError).line).toBe(1);
    }
  });

  it('rejects trailing garbage', () => {
    expect(() => parse('MATCH person LIMIT 5 nonsense')).toThrow(SandraQlSyntaxError);
  });
});

describe('printer round-trip', () => {
  const cases = [
    'MATCH person',
    'MATCH person IN people_file WHERE age >= 18 LIMIT 5',
    'MATCH p WHERE (a = 1 OR b = 2) AND NOT HAS x -> y ORDER BY n DESC NUMERIC OFFSET 3 SELECT a, b WITH STORAGE',
    'MATCH p WHERE tier IN ("a", "b") AND name LIKE "z%"',
  ];
  for (const text of cases) {
    it(`parse(print(parse(q))) is a fixpoint for: ${text}`, () => {
      const ast = parse(text);
      expect(parse(print(ast))).toEqual(ast);
    });
  }
});

describe('validator', () => {
  it('accepts every parser output', () => {
    const ast = parse('MATCH p WHERE a = 1 AND (b = 2 OR HAS v -> t) ORDER BY a LIMIT 1');
    expect(() => validateAst(ast)).not.toThrow();
  });

  it('rejects unknown properties and bad ops', () => {
    expect(() => validateAst({ sandraql: '1.0', type: 'query', match: { isa: 'p' }, bogus: 1 })).toThrow();
    expect(() =>
      validateAst({ sandraql: '1.0', type: 'query', match: { isa: 'p' }, where: { ref: 'a', op: '~~', value: 1 } }),
    ).toThrow();
    expect(() => validateAst({ sandraql: '2.0', type: 'query', match: { isa: 'p' } })).toThrow();
  });
});

describe('shared parser goldens (conformance/fixtures/parser.json)', () => {
  for (const golden of goldens as Array<{ name: string; sandraql: string; ast: unknown }>) {
    it(golden.name, () => {
      expect(parse(golden.sandraql)).toEqual(golden.ast);
      expect(() => validateAst(golden.ast)).not.toThrow();
    });
  }
});

describe('mcp-compat', () => {
  it('round-trips MCP args through the AST', () => {
    const args = {
      factory: 'person',
      filters: [{ ref: 'age', op: '>' as const, value: 30 }],
      brother_filters: [{ verb: 'on_card', target: 195, exclude: true }],
      sort: { ref: 'age', direction: 'DESC' as const, numeric: true },
      limit: 20,
      offset: 5,
      fields: ['name'],
      include_storage: true,
    };
    const ast = fromMcpArgs(args);
    expect(validateAst(ast)).toBeTruthy();
    expect(toMcpArgs(ast)).toEqual(args);
  });
});
