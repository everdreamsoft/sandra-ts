import { useEffect, useState } from 'react';
import { api, type FactoryInfo, type FactorySchema } from '../api';
import { Spinner } from '../components';

export function Schema(): JSX.Element {
  const [factories, setFactories] = useState<FactoryInfo[] | null>(null);
  const [schemas, setSchemas] = useState<Record<string, FactorySchema>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .factories()
      .then(async ({ factories }) => {
        setFactories(factories);
        const out: Record<string, FactorySchema> = {};
        await Promise.all(
          factories.slice(0, 12).map(async (f) => {
            out[`${f.isa}/${f.file}`] = await api.factorySchema(f.isa, f.file);
          }),
        );
        setSchemas(out);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <div className="error-banner">{error}</div>;
  if (!factories) return <Spinner label="discovering factories" />;

  const totalEntities = factories.reduce((sum, f) => sum + f.count, 0);

  return (
    <>
      <div className="stat-row">
        <div className="stat">
          <div className="v">{factories.length}</div>
          <div className="l">factories</div>
        </div>
        <div className="stat">
          <div className="v">{totalEntities.toLocaleString()}</div>
          <div className="l">entities</div>
        </div>
      </div>

      {factories.length === 0 && (
        <div className="card">
          <div className="card-body">
            <p>
              This datagraph is empty. Head to the <a href="#/tutorials" style={{ color: 'var(--amber)' }}>Tutorials</a>{' '}
              to create your first entities, or use the Query Builder with <code>--allow-write</code>.
            </p>
          </div>
        </div>
      )}

      {factories.map((f) => {
        const schema = schemas[`${f.isa}/${f.file}`];
        return (
          <div className="card" key={`${f.isa}/${f.file}`}>
            <div className="card-head">
              <span style={{ color: 'var(--amber)' }}>{f.isa}</span>
              <span className="hint">in {f.file}</span>
              <span className="spacer" />
              <span className="count-badge">{f.count.toLocaleString()} entities</span>
              <a href={`#/builder`} className="chip cyan" style={{ textDecoration: 'none' }}>
                query →
              </a>
            </div>
            <div className="card-body">
              {schema ? (
                schema.fields.length > 0 ? (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {schema.fields.map((field) => (
                      <span key={field} className="chip">
                        {field}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="hint">no reference fields found in the sample</span>
                )
              ) : (
                <span className="hint">sampling fields…</span>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}
