import { useEffect, useMemo, useState } from 'react';
import { api, type EntityJson, type FactoryInfo, type QueryResponse } from '../api';
import { CodePane, ResultsTable, Tabs } from '../components';

interface RefFilter {
  ref: string;
  op: string;
  value: string;
}

interface HasFilter {
  verb: string;
  target: string;
  exclude: boolean;
}

const OPS = ['=', '!=', '>', '>=', '<', '<=', 'LIKE', 'IN'];

function buildAst(
  factory: FactoryInfo | null,
  refFilters: RefFilter[],
  hasFilters: HasFilter[],
  sort: { ref: string; direction: 'ASC' | 'DESC'; numeric: boolean },
  limit: number,
): unknown {
  if (!factory) return null;
  const parts: unknown[] = [];
  for (const f of refFilters) {
    if (!f.ref || f.value === '') continue;
    let value: unknown = f.value;
    if (f.op === 'IN') value = f.value.split(',').map((v) => v.trim());
    else if (/^-?\d+(\.\d+)?$/.test(f.value) && ['>', '>=', '<', '<='].includes(f.op)) value = Number(f.value);
    parts.push({ ref: f.ref, op: f.op, value });
  }
  for (const h of hasFilters) {
    if (!h.verb && !h.target) continue;
    const has: Record<string, unknown> = {};
    if (h.verb) has.verb = h.verb;
    if (h.target) has.target = /^\d+$/.test(h.target) ? Number(h.target) : h.target;
    parts.push(h.exclude ? { not: { has } } : { has });
  }
  const ast: Record<string, unknown> = {
    sandraql: '1.0',
    type: 'query',
    match: { isa: factory.isa, file: factory.file },
  };
  if (parts.length === 1) ast.where = parts[0];
  else if (parts.length > 1) ast.where = { and: parts };
  if (sort.ref) ast.order = [{ ref: sort.ref, direction: sort.direction, ...(sort.numeric ? { numeric: true } : {}) }];
  ast.limit = limit;
  return ast;
}

export function Builder({ allowWrite }: { allowWrite: boolean }): JSX.Element {
  const [factories, setFactories] = useState<FactoryInfo[]>([]);
  const [factory, setFactory] = useState<FactoryInfo | null>(null);
  const [fields, setFields] = useState<string[]>([]);
  const [refFilters, setRefFilters] = useState<RefFilter[]>([{ ref: '', op: '=', value: '' }]);
  const [hasFilters, setHasFilters] = useState<HasFilter[]>([]);
  const [sort, setSort] = useState<{ ref: string; direction: 'ASC' | 'DESC'; numeric: boolean }>({
    ref: '',
    direction: 'ASC',
    numeric: false,
  });
  const [limit, setLimit] = useState(25);
  const [result, setResult] = useState<QueryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newEntity, setNewEntity] = useState<Array<{ key: string; value: string }>>([{ key: '', value: '' }]);

  useEffect(() => {
    api.factories().then(({ factories }) => {
      setFactories(factories);
      if (factories[0]) selectFactory(factories[0]);
    }).catch((e: Error) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function selectFactory(f: FactoryInfo): void {
    setFactory(f);
    setResult(null);
    api.factorySchema(f.isa, f.file).then((s) => setFields(s.fields)).catch(() => setFields([]));
  }

  const ast = useMemo(
    () => buildAst(factory, refFilters, hasFilters, sort, limit),
    [factory, refFilters, hasFilters, sort, limit],
  );

  async function run(): Promise<void> {
    if (!ast) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await api.query(ast));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function createEntity(): Promise<void> {
    if (!factory) return;
    const refs = Object.fromEntries(newEntity.filter((r) => r.key && r.value).map((r) => [r.key, r.value]));
    if (Object.keys(refs).length === 0) return;
    setError(null);
    try {
      await api.createEntity({ isa: factory.isa, file: factory.file, refs });
      setNewEntity([{ key: '', value: '' }]);
      await run();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function deleteRow(e: EntityJson): Promise<void> {
    if (!factory) return;
    if (!confirm(`Soft-delete entity #${e.id} (${Object.values(e.refs)[0] ?? ''})?`)) return;
    try {
      await api.deleteEntity(e.id, { isa: factory.isa, file: factory.file });
      await run();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const curl = ast
    ? `curl -s -X POST http://127.0.0.1:4820/api/query \\\n  -H 'content-type: application/json' \\\n  -d '${JSON.stringify({ ast }).replace(/'/g, "'\\''")}'`
    : '';

  return (
    <>
      <div className="card">
        <div className="card-head">
          1 · factory
          <span className="spacer" />
          {factory && <span className="count-badge">{factory.count.toLocaleString()} entities</span>}
        </div>
        <div className="card-body" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {factories.map((f) => (
            <button
              key={`${f.isa}/${f.file}`}
              className={factory?.isa === f.isa && factory?.file === f.file ? 'primary' : ''}
              onClick={() => selectFactory(f)}
            >
              {f.isa}
            </button>
          ))}
          {factories.length === 0 && <span className="hint">no factories discovered yet</span>}
        </div>
      </div>

      <div className="card">
        <div className="card-head">2 · reference filters <span className="hint" style={{ textTransform: 'none', letterSpacing: 0 }}>(WHERE ref op value)</span></div>
        <div className="card-body">
          {refFilters.map((f, i) => (
            <div className="filter-row" key={i}>
              <span className="tag">{i === 0 ? 'IF' : 'AND'}</span>
              <select value={f.ref} onChange={(e) => setRefFilters(refFilters.map((x, j) => (j === i ? { ...x, ref: e.target.value } : x)))}>
                <option value="">— field —</option>
                {fields.map((field) => (
                  <option key={field}>{field}</option>
                ))}
              </select>
              <select value={f.op} onChange={(e) => setRefFilters(refFilters.map((x, j) => (j === i ? { ...x, op: e.target.value } : x)))}>
                {OPS.map((op) => (
                  <option key={op}>{op}</option>
                ))}
              </select>
              <input
                placeholder={f.op === 'IN' ? 'a, b, c' : f.op === 'LIKE' ? 'Al%' : 'value'}
                value={f.value}
                onChange={(e) => setRefFilters(refFilters.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
              />
              <button className="ghost" onClick={() => setRefFilters(refFilters.filter((_, j) => j !== i))}>
                ×
              </button>
            </div>
          ))}
          <button className="ghost" onClick={() => setRefFilters([...refFilters, { ref: '', op: '=', value: '' }])}>
            + add filter
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-head">3 · graph links <span className="hint" style={{ textTransform: 'none', letterSpacing: 0 }}>(HAS verb → target)</span></div>
        <div className="card-body">
          {hasFilters.map((h, i) => (
            <div className="filter-row" key={i}>
              <span className="tag">{h.exclude ? 'NOT' : 'HAS'}</span>
              <input
                placeholder="verb (e.g. likes)"
                value={h.verb}
                onChange={(e) => setHasFilters(hasFilters.map((x, j) => (j === i ? { ...x, verb: e.target.value } : x)))}
              />
              <span style={{ textAlign: 'center', color: 'var(--faint)' }}>→</span>
              <input
                placeholder="target concept (e.g. coffee)"
                value={h.target}
                onChange={(e) => setHasFilters(hasFilters.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)))}
              />
              <div style={{ display: 'flex', gap: 4 }}>
                <button className="ghost" title="toggle NOT" onClick={() => setHasFilters(hasFilters.map((x, j) => (j === i ? { ...x, exclude: !x.exclude } : x)))}>
                  ¬
                </button>
                <button className="ghost" onClick={() => setHasFilters(hasFilters.filter((_, j) => j !== i))}>
                  ×
                </button>
              </div>
            </div>
          ))}
          <button className="ghost" onClick={() => setHasFilters([...hasFilters, { verb: '', target: '', exclude: false }])}>
            + add link condition
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-head">4 · sort & run</div>
        <div className="card-body" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <select value={sort.ref} onChange={(e) => setSort({ ...sort, ref: e.target.value })}>
            <option value="">— no sort —</option>
            {fields.map((field) => (
              <option key={field}>{field}</option>
            ))}
          </select>
          <select value={sort.direction} onChange={(e) => setSort({ ...sort, direction: e.target.value as 'ASC' | 'DESC' })}>
            <option>ASC</option>
            <option>DESC</option>
          </select>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', color: 'var(--muted)', fontSize: 12 }}>
            <input type="checkbox" checked={sort.numeric} onChange={(e) => setSort({ ...sort, numeric: e.target.checked })} />
            numeric
          </label>
          <span className="hint">limit</span>
          <input type="number" style={{ width: 80 }} value={limit} onChange={(e) => setLimit(Number(e.target.value) || 25)} />
          <span className="spacer" style={{ flex: 1 }} />
          <button className="primary" disabled={!factory || busy} onClick={() => void run()}>
            {busy ? 'running…' : '▶ run query'}
          </button>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {result && (
        <div className="card">
          <div className="card-head">
            results <span className="count-badge">{result.count}</span>
            <span className="spacer" />
            {allowWrite && <span className="chip green">click a row to delete</span>}
          </div>
          <div className="card-body tight">
            <Tabs
              tabs={[
                {
                  id: 'rows',
                  label: `rows (${result.count})`,
                  content: <ResultsTable entities={result.entities} onRowClick={allowWrite ? (e) => void deleteRow(e) : undefined} />,
                },
                {
                  id: 'ql',
                  label: 'as SandraQL',
                  content: <CodePane lang="sandraql" text={result.sandraql ?? ''} />,
                },
                { id: 'ast', label: 'as AST', content: <CodePane lang="json" text={JSON.stringify(ast, null, 2)} /> },
                { id: 'sql', label: 'compiled SQL', content: <CodePane lang="sql" text={result.sql} /> },
                { id: 'curl', label: 'as curl', content: <CodePane lang="json" text={curl} /> },
              ]}
            />
          </div>
        </div>
      )}

      {allowWrite && factory && (
        <div className="card">
          <div className="card-head">create a {factory.isa}</div>
          <div className="card-body">
            {newEntity.map((row, i) => (
              <div className="filter-row" key={i} style={{ gridTemplateColumns: '24px 1fr 1fr 30px' }}>
                <span className="tag">ref</span>
                <input
                  placeholder="field (e.g. name)"
                  value={row.key}
                  list="builder-fields"
                  onChange={(e) => setNewEntity(newEntity.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))}
                />
                <input
                  placeholder="value"
                  value={row.value}
                  onChange={(e) => setNewEntity(newEntity.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                />
                <button className="ghost" onClick={() => setNewEntity(newEntity.filter((_, j) => j !== i))}>
                  ×
                </button>
              </div>
            ))}
            <datalist id="builder-fields">
              {fields.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </datalist>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button className="ghost" onClick={() => setNewEntity([...newEntity, { key: '', value: '' }])}>
                + field
              </button>
              <button className="primary" onClick={() => void createEntity()}>
                create entity
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
