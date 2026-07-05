/** Progressive SandraQL lessons — from first triplets to full graph queries. */

export interface Lesson {
  id: string;
  title: string;
  body: string; // markdown-ish (rendered by a tiny renderer)
  queries: Array<{ label: string; text: string }>;
}

export const LESSONS: Lesson[] = [
  {
    id: 'model',
    title: '1 · Concepts, triplets, entities',
    body: `Sandra stores everything as a **semantic graph** built from four primitives:

- **Concept** — a named node with a globally unique id (\`likes\`, \`person\`, \`coffee\`). Concepts are the *vocabulary* of the graph.
- **Triplet** — a link \`subject → verb → target\`. The atomic unit, like a sentence.
- **Entity** — a typed record: a concept plus two structural triplets (\`is_a\` its type, \`contained_in_file\` its collection) and key/value **references**.
- **Factory** — the type/collection an entity belongs to, like a table.

The tutorial dataset (seed it above) contains a \`tut_person\` factory. The simplest query matches everything in a factory:`,
    queries: [
      { label: 'Every person in the tutorial factory', text: 'MATCH tut_person' },
    ],
  },
  {
    id: 'refs',
    title: '2 · Entities & references',
    body: `Each entity carries **references** — short key/value fields (\`name\`, \`age\`, \`city\`…). They are stored per-entity and fully searchable.

Entities also have one **storage** slot: a single long text (markdown, JSON, notes…) that you can pull into results with \`WITH STORAGE\`.`,
    queries: [
      { label: 'Project two fields only', text: 'MATCH tut_person\nSELECT name, city' },
      { label: 'Include the long-text storage', text: 'MATCH tut_person\nWHERE name = "Ada"\nSELECT name WITH STORAGE' },
    ],
  },
  {
    id: 'where',
    title: '3 · Filtering with WHERE',
    body: `Reference filters compare a field with a value. Operators: \`=\` \`!=\` \`>\` \`>=\` \`<\` \`<=\` \`LIKE\` \`IN\`.

Numeric comparisons **cast the value column to a number** — reference values are stored as text, so \`age > 9\` compares 9 the number, not "9" the string.`,
    queries: [
      { label: 'Equality', text: 'MATCH tut_person WHERE city = "Geneva"' },
      { label: 'Numeric comparison', text: 'MATCH tut_person WHERE age > 30' },
      { label: 'Pattern with LIKE', text: 'MATCH tut_person WHERE name LIKE "A%"' },
      { label: 'Set membership with IN', text: 'MATCH tut_person WHERE city IN ("Geneva", "Zurich")' },
    ],
  },
  {
    id: 'has',
    title: '4 · Graph conditions with HAS',
    body: `This is where Sandra stops being a table. Entities are linked to concepts by triplets, and \`HAS\` filters on those links:

- \`HAS verb -> target\` — the entity has this exact link
- \`HAS verb\` — the entity has *any* link with this verb
- \`NOT HAS verb -> target\` — exclusion

In the tutorial data, people *like* things (\`likes -> coffee\`) and belong to teams.`,
    queries: [
      { label: 'Coffee lovers', text: 'MATCH tut_person WHERE HAS likes -> coffee' },
      { label: 'Anyone who likes anything', text: 'MATCH tut_person WHERE HAS likes' },
      { label: 'Exclusion', text: 'MATCH tut_person WHERE NOT HAS likes -> coffee' },
    ],
  },
  {
    id: 'logic',
    title: '5 · Boolean logic',
    body: `Combine any predicates with \`AND\`, \`OR\`, \`NOT\` and parentheses. \`AND\` binds tighter than \`OR\`.

Under the hood, pure-AND queries compile to a single SQL statement with one JOIN per condition; queries with \`OR\` switch to EXISTS subqueries — still **one** statement, never filtered in application memory.`,
    queries: [
      {
        label: 'Mixed ref + graph condition',
        text: 'MATCH tut_person\nWHERE city = "Geneva" AND HAS likes -> coffee',
      },
      {
        label: 'OR groups',
        text: 'MATCH tut_person\nWHERE (city = "Geneva" OR city = "Zurich")\n  AND age >= 30',
      },
      {
        label: 'The kitchen sink',
        text: 'MATCH tut_person\nWHERE (HAS likes -> coffee OR HAS likes -> tea)\n  AND NOT HAS status -> retired\n  AND age > 18',
      },
    ],
  },
  {
    id: 'sort',
    title: '6 · Sorting & pagination',
    body: `\`ORDER BY field [ASC|DESC] [NUMERIC]\` sorts on a reference. Add \`NUMERIC\` for number fields — without it "9" sorts after "41" (text order).

\`LIMIT\` and \`OFFSET\` paginate at the SQL level.`,
    queries: [
      { label: 'Oldest first (numeric!)', text: 'MATCH tut_person ORDER BY age DESC NUMERIC' },
      { label: 'Alphabetical, page 2 (2 per page)', text: 'MATCH tut_person ORDER BY name LIMIT 2 OFFSET 2' },
    ],
  },
  {
    id: 'advanced',
    title: '7 · Putting it all together',
    body: `A full query uses every clause. This is also exactly what the **Query Builder** page generates — build there, then paste here and refine.

Every SandraQL query compiles to a canonical **JSON AST** (see the AST tab in results). That AST is the interop contract: the PHP library executes the same JSON with identical semantics, so queries travel between stacks.`,
    queries: [
      {
        label: 'Full query',
        text: 'MATCH tut_person\nWHERE (city = "Geneva" OR city = "Lausanne")\n  AND HAS likes -> coffee\n  AND age >= 18\nORDER BY age DESC NUMERIC\nLIMIT 10\nSELECT name, age, city',
      },
    ],
  },
];

/** Dataset created by the "seed demo data" button (via the write API). */
export const TUTORIAL_SEED = [
  {
    refs: { name: 'Ada', age: '36', city: 'Geneva' },
    storage: 'Ada wrote the first algorithm. She drinks a lot of coffee.',
    links: { likes: ['coffee', 'mathematics'] },
  },
  { refs: { name: 'Alan', age: '41', city: 'Zurich' }, links: { likes: ['tea', 'puzzles'] } },
  { refs: { name: 'Grace', age: '35', city: 'Geneva' }, links: { likes: ['coffee'], status: ['retired'] } },
  { refs: { name: 'Linus', age: '9', city: 'Lausanne' }, links: { likes: ['tea'] } },
  { refs: { name: 'Barbara', age: '52', city: 'Lausanne' }, links: { likes: ['coffee', 'tea'] } },
];
