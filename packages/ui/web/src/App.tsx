import { useEffect, useMemo, useState } from 'react';
import { api, type Meta } from './api';
import { Explorer } from './pages/Explorer';
import { Builder } from './pages/Builder';
import { Playground } from './pages/Playground';
import { Tutorials } from './pages/Tutorials';
import { Schema } from './pages/Schema';

type Route = 'schema' | 'explorer' | 'builder' | 'playground' | 'tutorials';

const PAGES: Array<{ id: Route; label: string; glyph: string }> = [
  { id: 'schema', label: 'Schema', glyph: '▦' },
  { id: 'explorer', label: 'Explorer', glyph: '✦' },
  { id: 'builder', label: 'Query Builder', glyph: '⌥' },
  { id: 'playground', label: 'Playground', glyph: '»' },
  { id: 'tutorials', label: 'Tutorials', glyph: '¶' },
];

function useHashRoute(): [Route, string] {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  const clean = hash.replace(/^#\/?/, '');
  const [route, ...rest] = clean.split('/');
  const known = PAGES.find((p) => p.id === route)?.id ?? 'schema';
  return [known, rest.join('/')];
}

export function App(): JSX.Element {
  const [route, param] = useHashRoute();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .meta()
      .then(setMeta)
      .catch((e: Error) => setError(e.message));
  }, []);

  const page = useMemo(() => {
    switch (route) {
      case 'explorer':
        return <Explorer focusParam={param} />;
      case 'builder':
        return <Builder allowWrite={meta?.allowWrite ?? false} />;
      case 'playground':
        return <Playground initial={param ? decodeURIComponent(param) : undefined} />;
      case 'tutorials':
        return <Tutorials />;
      default:
        return <Schema />;
    }
  }, [route, param, meta?.allowWrite]);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="wordmark">
          <h1>
            San<em>dra</em>
          </h1>
          <div className="sub">datagraph observatory</div>
        </div>
        <nav className="nav">
          {PAGES.map((p) => (
            <a key={p.id} href={`#/${p.id}`} className={route === p.id ? 'active' : ''}>
              <span className="glyph">{p.glyph}</span>
              {p.label}
            </a>
          ))}
        </nav>
        <div className="foot">
          {meta ? (
            <>
              <div>
                env <span className="env">{meta.env}</span>
              </div>
              <div>
                mode{' '}
                {meta.allowWrite ? <span className="rw">read · write</span> : <span className="ro">read-only</span>}
              </div>
              {meta.actor && (
                <div title={`principal #${meta.actor.principalId} — only granted files are visible`}>
                  actor <span style={{ color: 'var(--amber)' }}>{meta.actor.label}</span>
                  <span style={{ color: 'var(--faint)' }}> ⛨</span>
                </div>
              )}
              <div>sandraql v{meta.sandraql}</div>
            </>
          ) : error ? (
            <div style={{ color: 'var(--red)' }}>bridge offline</div>
          ) : (
            'connecting…'
          )}
        </div>
      </aside>
      <main className="main">
        <div className="topbar">
          <h2>
            {PAGES.find((p) => p.id === route)?.label}
            {meta && (
              <span className="hint">
                <span className="slash">/</span>
                {meta.env}
              </span>
            )}
          </h2>
        </div>
        <div className="page">
          {error && <div className="error-banner">Cannot reach the Sandra bridge: {error}</div>}
          {page}
        </div>
      </main>
    </div>
  );
}
